import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const source = readFileSync(new URL("../nfc-payment.js", import.meta.url), "utf8");
const id = "23ce9bae-8892-4c79-9f35-5dbac6cf10f6";
const address = "https://portal.example.test/";
const link = address + "?pay=" + id;

function harness() {
  const calls = { scan: [], write: [], readers: [] };
  class Reader extends EventTarget {
    constructor() {
      super();
      calls.readers.push(this);
    }
    scan(options) {
      calls.scan.push(options);
      return Promise.resolve();
    }
    write(data, options) {
      return new Promise(resolve => calls.write.push({ data, options, resolve }));
    }
    receive(...records) {
      const reading = new Event("reading");
      reading.message = { records };
      this.dispatchEvent(reading);
    }
  }
  const doc = Object.assign(new EventTarget(), { visibilityState: "visible" });
  const activation = { isActive: true };
  const page = Object.assign(new EventTarget(), { isSecureContext: true, location: new URL(address), NDEFReader: Reader });
  page.top = page;
  const timers = new Map();
  vm.runInNewContext(source, {
    window: page, document: doc, navigator: { userActivation: activation },
    TextDecoder, URL, DOMException, AbortController,
    setTimeout(fn, duration) {
      const id = Symbol();
      timers.set(id, { fn, duration });
      return id;
    },
    clearTimeout(id) { timers.delete(id); }
  });
  return { nfc: page.SAS_NFC, page, doc, activation, calls, timers };
}

const urlRecord = value => ({ recordType: "url", data: new DataView(new TextEncoder().encode(value).buffer) });
const until = seconds => new Date(Date.now() + seconds * 1000).toISOString();

test("secure top-level, visible, explicitly activated context and capability", async () => {
  const h = harness();
  assert.equal(h.nfc.supported(), true);
  h.page.top = {};
  assert.equal(h.nfc.supported(), false);
  await assert.rejects(h.nfc.readPaymentLink(), { name: "NotSupportedError" });
  h.page.top = h.page;
  h.page.isSecureContext = false;
  assert.equal(h.nfc.supported(), false);
  h.page.isSecureContext = true;
  h.activation.isActive = false;
  await assert.rejects(h.nfc.readPaymentLink(), { name: "NotAllowedError" });
  h.activation.isActive = true;
  h.doc.visibilityState = "hidden";
  await assert.rejects(h.nfc.readPaymentLink(), { name: "NotAllowedError" });
  h.doc.visibilityState = "visible";
  h.page.NDEFReader = undefined;
  assert.equal(h.nfc.supported(), false);
  assert.equal(h.calls.readers.length, 0);
});

test("scans only a Roth Vegas URL, normalizes it and stops after one tag", async () => {
  const h = harness();
  const reading = h.nfc.readPaymentLink();
  const scan = h.calls.scan[0];
  const reader = h.calls.readers[0];
  assert.ok(scan && !scan.signal.aborted);
  reader.receive(urlRecord(address + "?pay=" + id.toUpperCase()));
  assert.equal(await reading, link);
  assert.equal(scan.signal.aborted, true);
  assert.equal(h.timers.size, 0);
  assert.equal(h.calls.write.length, 0);
});

test("declines unrelated content, non-payment URLs, and ambiguous or oversized records", async () => {
  const h = harness();
  for (const bad of [
    "https://different.example.test/?pay=" + id,
    "http://portal.example.test/?pay=" + id,
    address + "ausweis?pay=" + id,
    address + "?pay=" + id + "#home",
    address + "?pay=" + id + "&nachricht=Hallo",
    address + "?ausweis=" + id,
    address + "?pay=" + id + "&pay=" + id,
    address + "?pay=" + "a".repeat(513),
    "mailto:test@example.test",
    "/?pay=" + id
  ]) {
    const reading = h.nfc.readPaymentLink();
    h.calls.readers.at(-1).receive(urlRecord(bad));
    await assert.rejects(reading, { name: "DataError" });
    assert.equal(h.calls.scan.at(-1).signal.aborted, true);
  }
  for (const records of [[{ ...urlRecord(link), recordType: "text" }], [urlRecord(link), urlRecord(link)], []]) {
    const reading = h.nfc.readPaymentLink();
    h.calls.readers.at(-1).receive(...records);
    await assert.rejects(reading, { name: "DataError" });
  }
});

test("cancels overlapping, expired, hidden or explicitly aborted operations and releases the reader", async () => {
  const h = harness();
  let reading = h.nfc.readPaymentLink();
  await assert.rejects(h.nfc.readPaymentLink(), { name: "InvalidStateError" });
  h.nfc.cancel();
  await assert.rejects(reading, { name: "AbortError" });
  reading = h.nfc.readPaymentLink();
  h.doc.visibilityState = "hidden";
  h.doc.dispatchEvent(new Event("visibilitychange"));
  await assert.rejects(reading, { name: "AbortError" });
  h.doc.visibilityState = "visible";
  const controller = new AbortController();
  reading = h.nfc.readPaymentLink({ signal: controller.signal });
  controller.abort();
  await assert.rejects(reading, { name: "AbortError" });
  await assert.rejects(h.nfc.readPaymentLink({ signal: controller.signal }), { name: "AbortError" });
  reading = h.nfc.readPaymentLink();
  h.page.dispatchEvent(new Event("pagehide"));
  await assert.rejects(reading, { name: "AbortError" });
  reading = h.nfc.readPaymentLink();
  const timer = [...h.timers.values()][0];
  assert.equal(timer.duration, 20000);
  timer.fn();
  await assert.rejects(reading, { name: "TimeoutError" });
  assert.equal(h.timers.size, 0);
  assert.ok(h.calls.scan.every(entry => entry.signal.aborted));
});

test("writes one URL record only to a blank tag, and only for a link with a verified expiry", async () => {
  const h = harness();
  await assert.rejects(h.nfc.writePaymentLink(link), { name: "InvalidStateError" });
  await assert.rejects(h.nfc.writePaymentLink(link, { expiresAt: until(-5) }), { name: "InvalidStateError" });
  await assert.rejects(h.nfc.writePaymentLink(address, { expiresAt: until(5) }), { name: "DataError" });
  assert.equal(h.calls.readers.length, 0);
  const write = h.nfc.writePaymentLink(link, { expiresAt: until(5) });
  const message = h.calls.write[0];
  assert.equal(message.options.overwrite, false);
  assert.deepEqual(JSON.parse(JSON.stringify(message.data)), { records: [{ recordType: "url", data: link }] });
  assert.ok([...h.timers.values()][0].duration <= 5000);
  message.resolve();
  await write;
  assert.equal(message.options.signal.aborted, true);
  assert.equal(h.calls.scan.length, 0);
});
