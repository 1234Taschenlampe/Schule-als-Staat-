import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";

// Fictional data and deferred RPC promises only. No network or provider.
async function run(src){let count=0;const ck=(b,m)=>{if(!b)throw Error(m);count++};  class Node {
    constructor(tag,doc){this.tagName=tag;this.ownerDocument=doc;this.children=[];this.handlers={};this.style={};this.parent=null;this._text="";this.open=false;this.hidden=false;this.disabled=false;}
    set textContent(t){this._text=String(t);this.replaceChildren()} get textContent(){return this._text+this.children.map(n=>n.textContent).join("")}
    append(...ns){for(const n of ns){n.parent=this;this.children.push(n)}}
    replaceChildren(...ns){for(const n of this.children)n.parent=null;this.children=[];this.append(...ns)}
    remove(){if(this.parent){const p=this.parent;p.children=p.children.filter(n=>n!==this);this.parent=null}}
    contains(n){return this===n||this.children.some(c=>c.contains(n))}
    get isConnected(){return this.connected===true||!!this.parent?.isConnected}
    addEventListener(type,fn){(this.handlers[type]??=[]).push(fn)}
    setAttribute(){}
    fire(type){for(const fn of this.handlers[type]??[])fn({preventDefault(){},stopPropagation(){}})}
  }
  const doc={createElement(tag){return new Node(tag,this)},defaultView:{}};
  const host=new Node("host",doc);host.connected=true;
  const window={};new Function("window",src)(window);

const requests=[];const api={rpc(name,payload){return new Promise((resolve,reject)=>requests.push({name,payload,resolve,reject}))}};
const dispose=window.SAS_BUG_REPORTS.mount({host,api,isAdmin:true,page:"home",locationPath:"/",appVersion:"rv159"});
const admin=host.children[0].children[1];const [summary,hint,loadBtn,feedback,list,more]=admin.children;
const tick=async()=>{for(let i=0;i<6;i++)await Promise.resolve()};
const row=i=>({id:"00000000-0000-4000-8000-"+String(i).padStart(12,"0"),created_at:"2026-12-22T22:00:00Z",status:"new",title:"Testbericht "+i,description:"synthetische Meldung"});
const toggle=b=>{admin.open=b;admin.fire("toggle")};
ck(requests.length===0,"no list before opening");
toggle(true);ck(requests.length===1&&requests[0].name==="admin_list_bug_reports","load on open");ck(JSON.stringify(requests[0].payload)===JSON.stringify({p_limit:12,p_before:null,p_before_id:null}),"same RPC payload");
toggle(false);toggle(true);ck(requests.length===2,"second epoch");requests[1].resolve({data:[row(2)],error:null});await tick();ck(list.children.length===1,"current row");const feedback2=feedback.textContent;ck(feedback2.includes("1 Meldungen"),"current feedback");requests[0].reject(Error("late"));await tick();ck(feedback.textContent===feedback2,"stale error not shown");ck(list.children.length===1,"stale failure no row effect");
loadBtn.fire("click");ck(requests.length===3,"reload");toggle(false);const closed=feedback.textContent;requests[2].reject(Error("late"));await tick();ck(feedback.textContent===closed&&list.children.length===0,"closed error suppressed"); loadBtn.fire("click");ck(requests.length===3,"closed reload denied");
toggle(true);ck(requests.length===4,"reopen");toggle(false);toggle(true);ck(requests.length===5,"new epoch");requests[4].resolve({data:[row(5)],error:null});await tick();const feedback5=feedback.textContent;requests[3].resolve({data:[row(4)],error:null});await tick();ck(list.children.length===1&&list.textContent.includes("Testbericht 5")&&!list.textContent.includes("Testbericht 4"),"stale success ignored");ck(feedback.textContent===feedback5,"stale success no feedback");
loadBtn.fire("click");ck(requests.length===6,"active reload");requests[5].reject(Error("current failure"));await tick();ck(feedback.textContent.includes("nicht geladen"),"current error shown");ck(!loadBtn.disabled,"retry available");
loadBtn.fire("click");ck(requests.length===7,"retry");dispose();requests[6].reject(Error("disposed"));await tick();ck(host.children.length===0,"disposed stale result omitted");return count;
}


test("admin report feedback belongs only to the current open queue", async()=>{
  const source=readFileSync(new URL("../bug-reports.js",import.meta.url),"utf8");
  assert.equal(await run(source),20);
});
