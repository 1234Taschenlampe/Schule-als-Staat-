import {test} from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
const read=name=>readFileSync(new URL('../'+name,import.meta.url),'utf8');
class Element {
 constructor(tag){Object.assign(this,{tag,children:[],style:{},dataset:{},events:{},ownerDocument:doc,isConnected:true,value:'',textContent:'',classList:{remove(){}}})}
 append(...nodes){this.children.push(...nodes)}
 replaceChildren(...nodes){this.children=nodes}
 setAttribute(k,v){this[k]=v}
 removeAttribute(k){delete this[k]}
 addEventListener(k,v){this.events[k]=v}
 contains(node){return this===node||this.children.some(c=>c.contains(node))}
 all(tag){return [...(this.tag===tag?[this]:[]),...this.children.flatMap(c=>c.all(tag))]}
 remove(){this.isConnected=false}
 reset(){this.resetDone=true}
 querySelector(){return null}
 getContext(){return {measureText:()=>({width:1}),fillText(){},arc(){},beginPath(){},stroke(){},getImageData(){return {data:[]}}}}
}
const doc={createElement:tag=>new Element(tag)};
doc.body=new Element('body');
const ev={preventDefault(){},stopPropagation(){}};
const tick=()=>new Promise(resolve=>setImmediate(resolve));
const id='00000000-0000-4000-8000-000000000001',date='2026-12-01T10:00:00Z';
function moduleFor(name){
 const window={QRCode:class {static CorrectLevel={M:0};constructor(el,o){el.title=o.text;this._oQRCode={modules:[[true]]}}}};
 vm.runInNewContext(read(name),{window,document:doc,QRCode:window.QRCode,FormData:class{constructor(f){this.get=()=>f.login}},setTimeout:()=>0});
 return window;
}
test('report roles, failed submission retains text, reference, history and refresh',async()=>{
 const api=moduleFor('bug-reports.js').SAS_BUG_REPORTS;
 const calls=[],host=new Element('main');
 const mount=isAdmin=>api.mount({host,isAdmin,page:'pay',appVersion:'fixture',api:{rpc:async name=>{
   calls.push(name);
   if(calls.length===1)return {error:{code:'PT429'}};
   const results={submit_bug_report:id,admin_list_bug_reports:[{id,created_at:date,status:'new',title:'<b>fixture</b>',description:'Testmeldung'}],admin_bug_report_history:[{new_status:'new',changed_at:date}],admin_update_bug_report_status:null};
   return {data:results[name],error:null};
 }}});
 mount(false);
 assert.equal(host.all('details').length,1);
 const form=host.all('form')[0];
 form.all('input')[0].value='Testmeldung';
 form.all('textarea')[0].value='Testbeschreibung';
 await form.events.submit(ev);
 assert.equal(form.resetDone,undefined);
 assert.ok(form.all('p').some(x=>x.textContent.includes('Zu viele')));
 await form.events.submit(ev);
 assert.ok(form.resetDone);
 assert.ok(form.all('p').some(x=>x.textContent.includes(id)));
 mount(true);
 const admin=host.all('details')[1];admin.open=true;admin.events.toggle();await tick();
 const article=host.all('article')[0];
 assert.equal(article.all('h3')[0].textContent,'<b>fixture</b>');
 const history=article.all('details')[0];history.open=true;
 await history.events.toggle();
 assert.match(history.all('li')[0].textContent,/Neu/);
 const status=article.all('select')[0];
 assert.equal(status.children.length,6);
 status.value='reviewing';
 await article.all('form')[0].events.submit(ev);await tick();
 assert.deepEqual(calls,['submit_bug_report','submit_bug_report','admin_list_bug_reports','admin_bug_report_history','admin_update_bug_report_status','admin_bug_report_history']);
});
test('stale or mismatched card records cannot become printable',async()=>{
 const shop=moduleFor('physical-card-shop.js').SAS_CARD_SHOP;
 const target=new Element('main'),note=new Element('p'),pending={};
 target.querySelector=s=>s==='#cardshop-message'?note:null;
 const show=()=>shop.show({target,page:'cardorders',profile:{role:'admin'},api:{rpc:async(name,args)=>name==='admin_printed_card_orders_ids'?{data:[]}:new Promise(resolve=>pending[args.p_login_id]=resolve)}});
 await show();
 const find=login=>target.events.submit({...ev,currentTarget:target,target:{closest:()=>({login,querySelector:()=>new Element('button')})}});
 const resolve=(key,value)=>pending[key]({data:{sas_number:value,login_id:value}});
 let a=find('01234');resolve('01234','01234');await a;
 assert.match(target.innerHTML,/cardshop-export/);
 a=find('12345');assert.doesNotMatch(target.innerHTML,/cardshop-export/);
 const b=find('23456');resolve('23456','23456');await b;resolve('12345','12345');await a;
 assert.match(target.innerHTML,/23456/);assert.doesNotMatch(target.innerHTML,/12345/);
 a=find('33333');resolve('33333','44444');await a;
 assert.doesNotMatch(target.innerHTML,/cardshop-export/);assert.match(note.textContent,/Keine passenden/);
 a=find('01234');await show();resolve('01234','01234');await a;
 assert.doesNotMatch(target.innerHTML,/cardshop-export/);
});
test('QR labels and no token in title',async()=>{
 const app=moduleFor('features.js').SAS_FEATURES;
 const target=new Element('main'),area=new Element('div'),permanent=new Element('div');
 target.querySelector=s=>({'#student-id-qr-code':area,'#sas-permanent-card-qr':permanent}[s]);
 const q={select:()=>q,eq:()=>q,limit:()=>({data:[]})};
 await app.show({target,user:{id},profile:{role:'member',sas_number:'01234',identity_scheme:'number'},page:'idcard',api:{from:()=>q,rpc:async method=>({data:method==='my_sas_identity'?{scheme:'number',identifier:'01234'}:'fixture'})}});
 assert.equal(permanent.title,undefined);
 for(const [action,label] of [['id-attendance-qr','Anwesenheit'],['id-credit-qr','Guthabenausgabe'],['id-local-qr','lokale Admin-App']]){
  await target.events.click({...ev,target:{closest:()=>({dataset:{featureAction:action}})}});
  assert.equal(area.children[0]['aria-label'],'QR-Code für '+label);
  assert.equal(area.children[0].title,undefined);
 }
});
