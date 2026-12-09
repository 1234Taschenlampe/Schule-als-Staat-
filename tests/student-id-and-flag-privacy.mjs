import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
const read=p=>readFileSync(new URL("../"+p,import.meta.url),"utf8");

test("student ID and gallery prefer the citizen account label rather than requesting decrypted names",()=>{
 const app=read("app.js"),features=read("features.js");
 assert.doesNotMatch(app,/my_secure_school_name/);
 assert.match(app,/state\.profile\.display_name=identity\.identifier/);
 assert.match(app,/var identity=await rpc\("my_sas_identity",\{\}\)/);
 assert.match(features,/identity\.scheme==="number"\?num:legacyCode/);
 assert.match(features,/identity\.data\.scheme==="number"\?\{data:identity\.data\.identifier\}/);
 assert.match(features,/name=cardAccountLabel\(\)/);
 assert.match(features,/escapeHtml\(cardAccountLabel\(\)\)/);
 assert.match(features,/api\.from\('student_cards'\)\.select\('design'\)\.eq\('user_id',u\)\.limit\(1\)/);
 assert.doesNotMatch(features,/student_cards'\)\.select\('\*'\)|input\("Name auf der Karte"|input\("Klasse","class_label"/);
 assert.match(features,/api\.from\('student_cards'\)\.update\(values\)\.eq\('user_id',userId\)/);
});

test("voting gallery does not fetch author identity, even using untrusted client options",()=>{
 const voting=read("flag-voting.js");
 const sql=read("supabase/migrations/20261103_flag_identity_column_access.sql");
 assert.match(voting,/school_competition_entries"\)\.select\("id,title,image_path,meaning,option_id,created_at"\)/);
 assert.doesNotMatch(voting,/\.select\([^\n]*submitted_by/);
 assert.match(sql,/REVOKE SELECT ON TABLE public\.school_competition_entries FROM authenticated/);
 assert.match(sql,/GRANT SELECT \(id, competition_slug, title, image_path, approved, created_at, meaning, option_id\)/);
 assert.doesNotMatch(sql,/GRANT SELECT \([^)]*submitted_by/);
});

test("student card is a project-internal identity document during the official school-state week",()=>{
 const features=read("features.js"),terms=read("nutzungsregeln.html");
 assert.match(features,/GÜLTIG IM SCHULSTAAT 12.–16\.07\.2027/);
 assert.match(features,/dient er im Schulstaat als projektinterner Identitätsnachweis/);
 assert.match(features,/Er ersetzt außerhalb des Projekts keinen amtlichen Ausweis/);
 assert.match(features,/DESIGNVORSCHAU · PROJEKT 2027/);
 assert.doesNotMatch(features,/NICHT ALS IDENTITÄTSNACHWEIS GÜLTIG|VORSCHAU · KEIN IDENTITÄTSNACHWEIS/);
 assert.match(terms,/innerhalb des Schulstaats als projektinterner Identitätsnachweis/);
});
