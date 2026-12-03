import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import test from "node:test";
import {chromium} from "playwright";

const moduleSource = readFileSync(new URL("../staging/bug-reports/client/bug-reports.js", import.meta.url), "utf8");

function browserFixture() {
  const expect = (condition, label) => { if (!condition) throw Error(label); };
  const id = "e91d4f42-4f0e-4e27-b6e4-a86c629eb5e8";
  const host = document.querySelector("#host");
  const calls = [];
  const read = () => Promise.resolve({error: null, data: id});
  const rpc = (name, args) => { calls.push([name, args]); return read(); };
  const delay = () => new Promise(resolve => setTimeout(resolve, 2));
  const open = node => { node.open = true; node.dispatchEvent(new Event("toggle")); };
  const submit = form => form.dispatchEvent(new Event("submit", {bubbles: true, cancelable: true}));
  const htmlText = "<b data-untrusted>Nur Daten</b> https://example.invalid/";
  function result(value) { document.querySelector("#result").textContent = value; }
  async function check() {
    window.SAS_BUG_REPORTS.mount({host, api: {rpc}, isAdmin: false, page: "/unknown",
      appVersion: "release-abcdef", locationPath: "/?invoice=private", errorId: "not-an-id"});
    expect(host.querySelectorAll("details").length === 1, "member must not have admin UI");
    open(host.querySelector("details"));
    const form = host.querySelector("form");
    submit(form);
    expect(calls.length === 0, "empty text must not be sent");
    form.querySelector('[name="title"]').value = "  QR fehlt  ";
    form.querySelector('[name="description"]').value = "Der Ausweis wird nicht geladen.";
    const order = calls.length;
    submit(form);
    submit(form);
    await delay();
    expect(calls.length === order + 1, "double activation must send one RPC");
    const [name, args] = calls[0];
    expect(name === "submit_bug_report", "expected member RPC");
    expect(args.p_title === "QR fehlt" && args.p_page_path === "/", "trim and minimize report metadata");
    expect(args.p_app_version === "release-abcdef" && args.p_error_id === null, "validate metadata");
    expect(!JSON.stringify(args).includes("private"), "URL query must not leak");
    expect(host.textContent.includes("Meldung eingegangen.") && host.textContent.includes(id), "receipt required");

    const source = document.createElement("canvas");
    source.width = source.height = 1;
    const context = source.getContext("2d");
    context.fillStyle = "red";
    context.fillRect(0,0,1,1);
    const blob = await new Promise(resolve => source.toBlob(resolve,"image/png"));
    const uploader = form.querySelector('[name="screenshot"]');
    function pick(name, type, contents) {
      const transfer = new DataTransfer();
      transfer.items.add(new File(contents,name,{type}));
      uploader.files = transfer.files;
      uploader.dispatchEvent(new Event("change"));
    }
    const original = window.createImageBitmap.bind(window);
    const decodedInputs = [];
    window.createImageBitmap = async file => {
      decodedInputs.push(new Uint8Array(await file.arrayBuffer()));
      return original(file);
    };
    const waitFor = async predicate => {
      for (let i=0; i<100 && !predicate(); i++) await new Promise(resolve => setTimeout(resolve,25));
      return predicate();
    };
    const rejected = () => form.textContent.includes("konnte nicht verwendet werden");
    pick("renamed.png","image/png",["not an image"]);
    expect(await waitFor(rejected) && !decodedInputs.length,"a MIME label is not sufficient");
    pick("trailing.png","image/png",[blob,new Uint8Array([0,1,2])]);
    expect(await waitFor(rejected) && !decodedInputs.length,"reject trailing data before the decoder");
    const sourceBytes = new Uint8Array(await blob.arrayBuffer());
    const corrupt = sourceBytes.slice();
    corrupt[29] ^= 1;
    pick("invalid-crc.png","image/png",[corrupt]);
    expect(await waitFor(rejected) && !decodedInputs.length,"reject corrupted critical chunk");
    const textData = new TextEncoder().encode("Comment\0synthetic-metadata-only");
    const textChunk = new Uint8Array(textData.length + 12);
    const chunkView = new DataView(textChunk.buffer);
    chunkView.setUint32(0,textData.length);
    textChunk.set(new TextEncoder().encode("tEXt"),4);
    textChunk.set(textData,8);
    let crc = 0xffffffff;
    for (const byte of textChunk.subarray(4,textChunk.length-4)) {
      crc ^= byte;
      for (let bit=0; bit<8; bit++) crc = (crc>>>1) ^ ((crc&1)?0xedb88320:0);
    }
    chunkView.setUint32(textChunk.length-4,(crc^0xffffffff)>>>0);
    pick("do-not-send.png","image/png",[sourceBytes.subarray(0,33),textChunk,sourceBytes.subarray(33)]);
    expect(await waitFor(() => !form.querySelector("canvas").hidden),"image preview loads");
    expect(decodedInputs.length===1 && !new TextDecoder().decode(decodedInputs[0]).includes("synthetic-metadata-only"),
      "optional text is removed before decoding");
    window.createImageBitmap = original;
    form.querySelector('[name="title"]').value = "Screenshot-Probe";
    form.querySelector('[name="description"]').value = "Dies ist eine Testbeschreibung.";
    submit(form);
    await delay();
    expect(calls.length === 1,"no screenshot without explicit review");
    form.querySelector('[type="checkbox"]').checked = true;
    submit(form);
    await delay();
    expect(calls[1][0] === "submit_bug_report_with_pixels" && calls[1][1].p_width === 1 &&
      calls[1][1].p_rgb === "/wAA" && !JSON.stringify(calls[1]).includes("do-not-send"),"pixels only");

    const failingRpc = async () => ({error: {code: "PT429", message: "do not render backend errors"}, data: null});
    window.SAS_BUG_REPORTS.mount({host, api: {rpc: failingRpc}, page: "idcard", appVersion: "release-abcdef", errorId: id});
    const failed = host.querySelector("form");
    failed.querySelector('[name="title"]').value = "  QR fehlt  ";
    failed.querySelector('[name="description"]').value = "Der Ausweis wird nicht geladen.";
    submit(failed);
    await delay();
    expect(host.textContent.includes("Zu viele Meldungen") && !host.textContent.includes("backend errors"), "generic rate-limit feedback");
    expect(failed.querySelector('[name="title"]').value.trim() === "QR fehlt", "failure must keep draft");

    const rows = Array.from({length: 12}, (_, number) => ({
      id: id.slice(0, -2) + String(number).padStart(2, "0"), title: htmlText, description: htmlText, steps: htmlText,
      area: "payment", page_path: "/#pay", app_version: "release-abcdef", error_id: id,
      status: "new", github_issue: 2, created_at: "2026-12-03T08:00:00+00:00"
    }));
    const adminCalls = [];
    const dispose = window.SAS_BUG_REPORTS.mount({host, isAdmin: true, page: "admin", appVersion: "release-abcdef",
      api: {rpc: async (method, payload) => {
        adminCalls.push([method, payload]);
        return {error: null, data: method === "admin_list_bug_reports" ? (payload.p_before ? [] : rows) :
          method === "admin_get_bug_report_pixels" ? [{width:1,height:1,rgb:"/wAA"}] : null};
      }}
    });
    expect(adminCalls.length === 0, "admin query should only run on demand");
    const admin = host.querySelectorAll("details")[1];
    open(admin);
    await delay();
    expect(admin.querySelectorAll("article").length === 12, "first admin page");
    expect(admin.textContent.includes(htmlText) && !admin.querySelector("[data-untrusted]"), "report remains plain text");
    const knownLinks = Array.from(admin.querySelectorAll("a"));
    expect(knownLinks.length === 12 && knownLinks.every(a => a.href.endsWith("/Schule-als-Staat-/issues/2")),
      "only fixed-repository numbered issue links are permitted");
    const update = admin.querySelector("form");
    expect(update.querySelectorAll("option").length === 6, "all requested statuses");
    update.querySelector("select").value = "confirmed";
    update.querySelector("input").value = "66";
    submit(update);
    await delay();
    expect(adminCalls[1][0] === "admin_update_bug_report_status" &&
      adminCalls[1][1].p_status === "confirmed" && adminCalls[1][1].p_github_issue === 66, "confirmed update payload");
    expect(update.textContent.includes("gespeichert"), "state update feedback");
    update.querySelector("select").value = "rejected";
    submit(update);
    await delay();
    expect(adminCalls[2][1].p_status === "rejected" && adminCalls[2][1].p_github_issue === null,
      "closing a report must not resent the existing issue as a new association");
    expect(admin.querySelector("article a").href.endsWith("/issues/66"), "existing link remains");
    Array.from(admin.querySelectorAll("button")).find(el => el.textContent === "Weitere Meldungen").click();
    await delay();
    expect(adminCalls[3][1].p_before_id === rows.at(-1).id && adminCalls[3][1].p_before === rows.at(-1).created_at, "stable cursor");
    const imageButton = [...admin.querySelectorAll("button")].find(el => el.textContent === "Screenshot prüfen");
    expect(!admin.querySelector("canvas"),"no admin image fetched before action");
    imageButton.click();
    await delay();
    const image = admin.querySelector("canvas");
    expect(adminCalls[4][0] === "admin_get_bug_report_pixels" && image &&
      image.getContext("2d").getImageData(0,0,1,1).data[0] === 255,"explicit private canvas render");
    admin.open = false;
    admin.dispatchEvent(new Event("toggle"));
    expect(!admin.querySelector("canvas"),"closing the administration removes displayed pixels");
    dispose();
    expect(host.children.length === 0, "logout/route change detaches admin report data");

    window.SAS_BUG_REPORTS.mount({host, isAdmin: true, appVersion: "release-abcdef", api: {
      rpc: async () => ({data: null, error: {code: "42501", message: "do not display detail"}})
    }});
    const denied = host.querySelectorAll("details")[1];
    open(denied);
    await delay();
    expect(denied.querySelectorAll("article").length === 0 && !denied.textContent.includes("do not display detail"),
      "database authorization failure exposes no report data");
    expect(denied.textContent.includes("konnten nicht geladen werden"), "access failure displayed");
  }
  check().then(() => result("BUG_REPORT_UI_PASS")).catch(error => result("BUG_REPORT_UI_FAIL: " + error.stack));
}

test("Roth Vegas bug-report interface in Chromium", async () => {
  // File decoding runs asynchronously; virtual-time dump-dom can exit before it completes.
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM || undefined,
    headless: true,
    args: ["--no-sandbox"]
  });
  try {
    const page = await browser.newPage();
    await page.route("**/*", route => route.abort());
    await page.setContent('<!doctype html><meta charset="utf-8"><div id="host"></div><pre id="result">pending</pre>');
    await page.addScriptTag({content: moduleSource});
    await page.addScriptTag({content: "(" + browserFixture.toString() + ")();"});
    await page.waitForFunction(() => document.querySelector("#result").textContent !== "pending", null, {timeout: 10000});
    assert.equal(await page.locator("#result").textContent(), "BUG_REPORT_UI_PASS");
  } finally { await browser.close(); }
});
