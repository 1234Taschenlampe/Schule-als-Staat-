import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
const src=readFileSync(new URL('../attendance.js',import.meta.url),'utf8');
const session='00000000-0000-4000-8000-000000000001';
const token='SAS-ATTEND:'+'a'.repeat(64),legacy='SAS-ID:'+'b'.repeat(16);
async function setup({active=true,deny=false,fallback=false,allowed=true}={}){
 const nodes={},events={},calls=[],starts=[];
 let callback,stops=0;
 const host={innerHTML:'',textContent:'',isConnected:true,dataset:{},querySelector:k=>nodes[k]??null,addEventListener:(k,v)=>events[k]=v};
 for(const k of ['#attendance-camera','#attendance-feedback','#attendance-result','#attendance-accept','#attendance-physical-confirm','#attendance-file'])nodes[k]={id:k.slice(1),isConnected:true,textContent:'',innerHTML:'',hidden:true,checked:false,click(){}};
 class Scanner {
  async start(choice,config,cb){starts.push(choice);if(deny)throw Error('NotAllowedError: permission denied');if(fallback&&starts.length===1)throw Error('NotFoundError');this.isScanning=true;callback=cb;}
  async stop(){this.isScanning=false;stops++;}
  clear(){}
  async scanFile(){return '01234';}
 }
 const api={rpc:async(name,args)=>{calls.push({name,args});return {data:name==='list_attendance_sessions'?(active?[{id:session,is_open:true,ends_at:'2099-01-01T00:00:00Z',title:'Test',scans:0}]:[]):{already_present:false,login_id:'01234'},error:null};}};
 const window={Html5Qrcode:Scanner,isSecureContext:true};
 vm.runInNewContext(src,{window,navigator:{mediaDevices:{getUserMedia(){}}},Date,console});
 await window.SAS_ATTENDANCE.show({api,profile:{role:allowed?'admin':'member'},schoolRoles:{can_check_attendance:false},target:host});
 const click=async action=>{const b={dataset:{attAction:action},disabled:false};await events.click({target:{closest:()=>b},preventDefault(){},stopPropagation(){}});assert.equal(b.disabled,false);};
 const decode=async code=>callback(code);
 return {host,nodes,events,calls,starts,click,decode,stops:()=>stops,writes:()=>calls.filter(c=>c.name.startsWith('scan_'))};
}
test('camera starts without an open session; test scans never write',async()=>{
 const x=await setup({active:false});await x.click('scan');assert.equal(x.starts.length,1);await x.decode('01234');assert.equal(x.stops(),1);assert.match(x.nodes['#attendance-feedback'].textContent,/Kameratest erfolgreich/);assert.equal(x.writes().length,0);
});
test('camera falls back when rear camera is unavailable; static pupil and legacy staff codes require confirmation after scan',async()=>{
 const x=await setup({fallback:true});await x.click('scan');assert.equal(x.starts.length,2);
 for(const code of ['01234',legacy]){
  await x.decode(code);assert.equal(x.nodes['#attendance-accept'].hidden,false);const before=x.writes().length;
  await x.click('accept');assert.equal(x.writes().length,before);
  x.nodes['#attendance-physical-confirm'].checked=true;await x.click('accept');
  assert.equal(x.writes().length,before+1);
  const write=x.writes().at(-1);assert.equal(write.name,'scan_printed_card_attendance_ids');assert.equal(write.args.p_code,code);assert.equal(write.args.p_identity_checked,true);
  assert.equal(x.nodes['#attendance-physical-confirm'].checked,false);await x.click('scan');
 }
});
test('dynamic attendance token retains original RPC and permission errors release controls',async()=>{
 const x=await setup();await x.click('scan');await x.decode(token);assert.equal(x.writes()[0].name,'scan_attendance_pass_ids');assert.equal(x.writes()[0].args.p_code,token);
 const denied=await setup({deny:true});await denied.click('scan');assert.equal(denied.starts.length,1);assert.match(denied.nodes['#attendance-feedback'].textContent,/verweigert/);
});
test('image fallback uses identical static confirmation flow',async()=>{
 const x=await setup();await x.events.change({target:{id:'attendance-file',files:[{size:1024}],value:'sample'}});assert.equal(x.writes().length,0);assert.equal(x.nodes['#attendance-accept'].hidden,false);
 x.nodes['#attendance-physical-confirm'].checked=true;await x.click('accept');assert.equal(x.writes()[0].args.p_code,'01234');
});
test('unauthorized account never gets scan controls or data',async()=>{const x=await setup({allowed:false});assert.match(x.host.innerHTML,/Kein Zugriff/);assert.equal(x.calls.length,0);assert.equal(x.events.click,undefined);});
