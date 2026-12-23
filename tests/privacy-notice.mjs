import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const read = path => readFileSync(new URL("../" + path, import.meta.url), "utf8");

test("privacy notice is comprehensive and accessible without login", () => {
  const html = read("datenschutz.html");
  assert.match(html, /<title>Datenschutzhinweise/);
  assert.ok((html.match(/<section id="/g) || []).length >= 15);
  for (const section of ["verantwortung", "daten", "zwecke", "abstimmungen", "hosting", "minderjaehrige", "rechte", "speicherung", "ausland"]) {
    assert.ok(html.includes('id="' + section + '"'), "missing section: " + section);
  }
  assert.match(html, /nicht vollständig anonym/i);
  assert.match(html, /sas-privacy-promise/);
  assert.match(html, /Nach dem Projekt werden alle nicht mehr benötigten personenbezogenen Projektdaten gelöscht/);
  assert.match(html, /Geplanter Löschabschluss: 31. Juli 2027/);
  assert.match(html, /unmittelbar nach ihrer Verwendung zu löschen/);
  assert.match(html, /technische Löschung einschließlich der Prüfung von Backups ist noch nicht automatisiert/);
  assert.match(html, /Was bleibt für die Auswertung übrig/);
  assert.match(html, /Verantwortlichkeit.*?Rechtsgrundlagen.*?Löschfristen/s);
  assert.match(html, /diese eigenständige Projektwebseite/i);
  assert.match(html, /Verantwortlichkeit der Projektwebseite: in Prüfung/);
  assert.match(html, /Projektteam „Schule als Staat“/);
  assert.doesNotMatch(html, /Schulischer Datenschutzkontakt:/);
});
test("privacy link stays visible across login and app pages", () => {
  const index = read("index.html");
  assert.match(index, /<footer class="sas-site-footer"/);
  assert.match(index, /href="\/datenschutz\.html"/);
  assert.match(index, /href="\/nutzungsregeln\.html"/);
  assert.match(index, /position:relative;z-index:1;background:#111820/);
  assert.doesNotMatch(index, /sas-legal-link/);
  assert.match(index, /@media\(max-width:780px\).*?sas-site-footer/s);
  assert.match(read("public-visa.js"), /<a href="\/datenschutz\.html"/);
});
test("generated worker publishes legal documents with conservative headers", async () => {
  const build = read("scripts/build-worker.mjs");
  assert.match(build, /"datenschutz\.html"/);
  execFileSync(process.execPath, [fileURLToPath(new URL("../scripts/build-worker.mjs",import.meta.url))]);
  let handler;
  vm.runInNewContext(read("dist/schule-als-staat-worker.js"),{
    URL,Request,Response,Headers,Uint8Array,atob,btoa,TextEncoder,TextDecoder,crypto,
    addEventListener:(type,fn)=>{if(type==="fetch")handler=fn;},
    fetch:()=>assert.fail("legal documents must not use upstream fetch")
  });
  assert.equal(typeof handler,"function");
  for (const name of ["datenschutz.html","nutzungsregeln.html"]) for (const method of ["GET","HEAD"]) {
    let output;
    handler({request:new Request("https://fixture.invalid/"+name,{method}),respondWith:p=>{output=p;}});
    const response=await output;
    assert.equal(response.status,200);
    assert.match(response.headers.get("content-type"),/^text\/html\b/i);
    assert.equal(response.headers.get("cache-control"),"no-store");
    assert.equal(response.headers.get("referrer-policy"),"no-referrer");
    assert.equal(response.headers.get("x-content-type-options"),"nosniff");
    assert.equal(response.headers.get("x-frame-options"),"DENY");
    assert.match(response.headers.get("content-security-policy"),/frame-ancestors 'none'/);
    assert.equal(await response.text(),method==="HEAD"?"":read(name));
  }
});
test("browser card requests only design, not name or class", () => {
  assert.doesNotMatch(read("app.js"), /my_secure_school_name/);
  assert.match(read("features.js"), /student_cards'\)\.select\('design'\)/);
});
