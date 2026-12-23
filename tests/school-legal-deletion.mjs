import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const read=p=>readFileSync(new URL('../'+p,import.meta.url),'utf8');
const app=read('app.js'),sql=read('supabase/migrations/20261103_school_legal_and_deletion.sql');

test('first login requires two distinct, unchecked acknowledgements, not a blanket GDPR consent',()=>{
 assert.match(app,/id="roster-first-password-form"/);
 assert.match(app,/function legalReceiptFields/);
 assert.match(app,/name="notice_read" required/);
 assert.match(app,/name="rules_accepted" required/);
 assert.doesNotMatch(app,/name="notice_read" checked/);
 assert.doesNotMatch(app,/name="rules_accepted" checked/);
 const current=read("docs/legal-version-2026-12-04.sql");
 for(const form of ["school-legal-form","roster-first-password-form"]){
  const block=app.slice(app.indexOf('if(form.id==="'+form+'")'),app.indexOf('await rpc("acknowledge_school_legal_v2"',app.indexOf('if(form.id==="'+form+'")'))+155);
  assert.match(block,/data\.get\("notice_read"\)!=="on"\|\|data\.get\("rules_accepted"\)!=="on"/);
  assert.match(block,/rpc\("acknowledge_school_legal_v2",\{p_notice_read:true,p_rules_accepted:true,p_notice_version:"2026-11-03",p_rules_version:"2026-12-04"\}\)/);
 }
 assert.match(current,/p_notice_read is distinct from true or p_rules_accepted is distinct from true/);
 assert.match(current,/p_notice_version is distinct from '2026-11-03' or p_rules_version is distinct from '2026-12-04'/);
 assert.match(current,/REVOKE ALL ON FUNCTION public\.acknowledge_school_legal_v2\(boolean,boolean,text,text\) FROM PUBLIC,anon/);
 assert.doesNotMatch(app,/rpc\("acknowledge_school_legal"/);
 assert.match(current,/CREATE OR REPLACE FUNCTION public\.acknowledge_school_legal\(p_notice_read boolean,p_rules_accepted boolean\) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS \$function\$ BEGIN RAISE EXCEPTION 'Bitte lade die Seite neu; Dokumentversion veraltet' USING ERRCODE='22023'; END \$function\$;/);
 assert.match(sql,/acknowledged_at timestamptz/);
 assert.match(sql,/notice_version='2026-11-03'/);
});

test('users can request deletion without legal acknowledgement or a required reason',()=>{
 assert.match(app,/data-action="open-deletion"/);
 assert.match(app,/function dataDeletionRequestView/);
 assert.match(app,/if\(state.user&&state.showDeletionForm\)/);
 assert.match(app,/if\(state.user\?\.app_metadata\?\.sas_initial_password/);
 assert.ok(app.indexOf('if(state.user&&state.showDeletionForm)')<app.indexOf('if(state.user?.app_metadata?.sas_initial_password'), 'deletion option before first login gate');
 assert.match(app,/function deletionConsequences\(\)/);
 assert.match(app,/function dataDeletionReasonsForm\(\)/);
 assert.match(app,/id="data-deletion-explanation"/);
 assert.match(app,/data-action="deletion-proceed" disabled/);
 assert.match(app,/state\.deletionReadToEnd/);
 assert.match(app,/state\.deletionStage===2/);
 assert.match(app,/type="radio" name="reason" value="keine_angabe"/);
 assert.match(app,/Will ich nicht angeben/);
 assert.match(app,/request_my_school_data_deletion/);
 assert.match(sql,/update public.profiles set vote_eligible=false/);
 assert.match(sql,/sas_private.school_deletion_voting_guard/);
});

test('sensitive tables are private and admin review has a role check',()=>{
 for(const table of ['school_deletion_requests','school_legal_acknowledgements']){
  assert.match(sql,new RegExp('alter table sas_private\\.'+table+' enable row level security'));
  assert.match(sql,new RegExp('revoke all on sas_private\\.'+table+' from public,anon,authenticated'));
 }
 assert.match(sql,/role='admin'/);
 assert.match(sql,/admin_list_school_deletion_requests/);
 assert.match(app,/review-data-deletion/);
});

test('privacy and rules are directly reachable, and closure does not overpromise',()=>{
 const privacy=read('datenschutz.html'),terms=read('nutzungsregeln.html'),index=read('index.html');
 assert.match(index,/href="\/nutzungsregeln.html"/);
 assert.match(privacy,/31\. Juli 2027/);
 assert.match(privacy,/Verantwortlichkeit der Projektwebseite: in Prüfung/);
 assert.match(privacy,/Projektteam „Schule als Staat“/);
 assert.doesNotMatch(privacy,/Schulischer Datenschutzkontakt:/);
 assert.match(privacy,/Eine automatische Löschung ist aktuell noch nicht eingerichtet/);
 assert.match(terms,/keine kommerziellen Allgemeinen Geschäftsbedingungen/);
 assert.match(read('scripts/build-worker.mjs'),/"nutzungsregeln\.html"/);
});

test('student polling cutoff is consistent with source migration',()=>{
 assert.match(app,/2026-11-25T23:00:00Z/);
 const src=read('supabase/migrations/20261103_student_preview_write_guard.sql');
 assert.match(src,/2026-11-26 00:00:00/);
});
