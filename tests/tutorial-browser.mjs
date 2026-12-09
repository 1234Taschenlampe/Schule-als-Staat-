import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { chromium } from "playwright";

const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH || undefined,
  headless: true,
  args: ["--no-sandbox"]
});
const source = await readFile(new URL("../tutorial.js", import.meta.url), "utf8");
const styles = await readFile(new URL("../tutorial.css", import.meta.url), "utf8");

async function setup({ width, allowed, previewOnly = false, auto = true, record = null }) {
  const page = await browser.newPage({ viewport: { width, height: 710 } });
  await page.setContent('<button id="restart">Einführung neu starten</button><main id="main-content" tabindex="-1"><button id="outside">Portal</button></main>');
  await page.addStyleTag({ content: styles });
  await page.addScriptTag({ content: source });
  await page.evaluate(({ allowed, previewOnly, auto, record }) => {
    const fakeId = "test-account";
    const calls = window.calls = { nav: [], writes: [], reads: [], media: 0 };
    Object.defineProperty(navigator, "mediaDevices", { value: {
      getUserMedia() { calls.media++; throw Error("The tour must not start a camera"); }
    } });
    window.SAS_TUTORIAL_NAV = target => calls.nav.push(target);
    const api = {
      from(table) {
        if (table !== "student_onboarding") throw Error("Unexpected table " + table);
        return {
          select() {
            return { eq: (field, user) => ({ maybeSingle: async () => {
              calls.reads.push([table, field, user]);
              return { data: record };
            } }) };
          },
          async upsert(data) {
            calls.writes.push(data);
            return { data };
          }
        };
      },
      rpc() { throw Error("Tour may not perform RPCs"); }
    };
    const options = { canOpen: key => allowed.includes(key), previewOnly, auto, pollsOpen: false };
    document.querySelector("#restart").onclick = () => window.SAS_TUTORIAL.reopen(api, fakeId, options);
    return window.SAS_TUTORIAL.start(api, fakeId, options);
  }, { allowed, previewOnly, auto, record });
  return page;
}

try {
  const preview = await setup({ width: 360, allowed: ["home", "idcard", "apps", "votes"], previewOnly: true });
  const dialog = preview.getByRole("dialog");
  assert.match(await dialog.innerText(), /1 von 3/);
  assert.match(await dialog.getByRole("heading", { level: 2 }).innerText(), /Willkommen/);
  await dialog.getByRole("button", { name: "Weiter" }).click();
  assert.match(await dialog.innerText(), /kein Zahlungs-QR/);
  await dialog.getByRole("button", { name: "Weiter" }).click();
  assert.equal(await dialog.getByRole("button", { name: "Bereiche öffnen" }).count(), 1);
  assert.equal(await dialog.getByRole("button", { name: /Bezahlen|Kasse|Abstimmungen/ }).count(), 0);
  assert.equal(await dialog.getByRole("heading", { level: 2 }).innerText(), "Was ist in der Vorschau offen?");
  const bounds = await dialog.boundingBox();
  assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= 360 && bounds.y + bounds.height <= 710);
  await dialog.getByRole("button", { name: "Abschließen" }).click();
  await preview.waitForFunction(() => window.calls.writes.at(-1)?.completed_at);
  assert.deepEqual(await preview.evaluate(() => window.calls.writes.map(x => x.current_step)), [1, 2, 3]);
  assert.deepEqual(await preview.evaluate(() => window.calls.nav), []);
  await dialog.getByRole("button", { name: "Zum Portal" }).click();
  assert.equal(await preview.locator("#sas-guided-tour").count(), 0);
  await preview.close();

  const cashier = await setup({ width: 390, allowed: ["home", "idcard", "pay", "wallet", "register", "shopmanage", "votes"] });
  const lesson = cashier.getByRole("dialog");
  await lesson.getByRole("button", { name: "Weiter" }).click();
  await lesson.getByRole("button", { name: "Weiter" }).click();
  assert.match(await lesson.innerText(), /Betrag und Empfänger/);
  await lesson.getByRole("button", { name: "Weiter" }).click();
  assert.match(await lesson.innerText(), /Zahlungs-QR und Link erstellen/);
  assert.match(await lesson.innerText(), /Link kopieren/);
  assert.deepEqual(await cashier.evaluate(() => window.calls.nav), []);
  assert.equal(await cashier.evaluate(() => window.calls.media), 0);
  await lesson.getByRole("button", { name: "Kasse öffnen" }).click();
  assert.equal(await lesson.count(), 0);
  assert.deepEqual(await cashier.evaluate(() => window.calls.nav), ["register"]);

  await cashier.getByRole("button", { name: "Einführung neu starten" }).click();
  assert.match(await lesson.innerText(), /1 von 6/);
  await cashier.keyboard.press("Tab");
  assert.ok(await cashier.evaluate(() => document.querySelector("dialog").contains(document.activeElement)));
  await cashier.keyboard.press("Escape");
  assert.equal(await lesson.count(), 0);
  assert.equal(await cashier.evaluate(() => document.activeElement.id), "restart");
  await cashier.close();

  const operator = await setup({ width: 1040, allowed: ["home", "idcard", "pay", "wallet", "shopmanage", "votes"], record: { current_step: 2 } });
  const operatorLesson = operator.getByRole("dialog");
  assert.match(await operatorLesson.innerText(), /3 von 6/);
  await operatorLesson.getByRole("button", { name: "Weiter" }).click();
  assert.match(await operatorLesson.innerText(), /Zahlung für einen Shop anfordern/);
  assert.match(await operatorLesson.innerText(), /Ohne zugewiesenes Geschäft/);
  assert.equal(await operatorLesson.getByRole("button", { name: "Kasse öffnen" }).count(), 0);
  await operator.close();

  const deepLink = await setup({ width: 390, allowed: ["home", "idcard", "pay", "wallet"], auto: false });
  assert.equal(await deepLink.getByRole("dialog").count(), 0);
  assert.deepEqual(await deepLink.evaluate(() => window.calls.reads), []);
  await deepLink.close();

  const finished = await setup({ width: 390, allowed: ["home", "idcard", "pay", "wallet"], record: { current_step: 4, completed_at: "2026-12-01T10:00:00Z" } });
  assert.equal(await finished.getByRole("dialog").count(), 0);
  await finished.getByRole("button", { name: "Einführung neu starten" }).click();
  await finished.getByRole("button", { name: "Weiter" }).click();
  await finished.waitForFunction(() => window.calls.reads.length === 2);
  assert.deepEqual(await finished.evaluate(() => window.calls.writes), []);
  await finished.close();

  console.log("PASS browser: preview locks, cashier/operator help, no side effects, opt-in navigation, focus/escape, restart and payment link");
} finally {
  await browser.close();
}
