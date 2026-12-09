import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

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
test("official worker publishes notice with conservative headers", () => {
  const build = read("scripts/build-worker.mjs");
  assert.match(build, /"datenschutz\.html"/);
  assert.match(build, /'Referrer-Policy':'no-referrer'/);
  assert.match(build, /path==='\/datenschutz\.html'/);
});
test("the browser uses the project account label without requesting a private school name", () => {
  const app = read("app.js"), features = read("features.js");
  assert.doesNotMatch(app + features, /my_secure_school_name/);
  assert.match(app, /from\("profiles"\)\.select\("id,role,vote_eligible,school_verified_at"\)\.eq\("id",id\)/);
  assert.match(app, /state\.profile\.display_name\s*=\s*alias\.value/);
  assert.match(features, /function cardAccountLabel\(\)\s*\{return ctx\.profile\.display_name\|\|"Projektkonto";\}/);
  assert.match(features, /name=cardAccountLabel\(\)/);
  assert.match(features, /from\('student_cards'\)\.select\('design'\)\.eq\('user_id',u\)/);
  assert.doesNotMatch(features, /from\('student_cards'\)\.select\([^)]*(?:\*|display_name|class_label)/);
});
