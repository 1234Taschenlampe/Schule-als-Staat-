import {checkAssetScope} from './check-reviewed-asset-scope.mjs';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
const sha=s=>createHash('sha256').update(s,'utf8').digest('hex');
const render=a=>'// synthetic\nconst ASSETS='+JSON.stringify(a)+';\nconst TYPES={};\nfunction serve(){}';
const p='/index.html',q='/a.css',a={[p]:'old',[q]:'style','/config.js':'locked','/visa.js':'sample'},b={...a,[p]:'new'};
const x=render(a),y=render(b), e=[p,sha('old'),sha('new')];
const manifest=(u,v,list=[e])=>JSON.stringify([sha(u),sha(v),list]);
let n=0;
function test(u,v,pass=false,m=manifest(u,v)){
  const go=()=>checkAssetScope(u,v,m);
  if(pass)assert.equal(go(),true);else assert.throws(go);
  n++;
}
test(x,y,true);test(y,x,true,manifest(y,x,[[p,e[2],e[1]]]));
const z=render({...b,[q]:'changed'});test(x,z,true,manifest(x,z,[e,[q,sha('style'),sha('changed')]]));
for(const v of [z,render({...b,'/added.js':'new'}),render({[p]:'new'}),y+' ',y.replace('synthetic','drift'),y.replace('TYPES={}','TYPES={"x":"css"}'),y.replace('serve()','serve2()'),y.replace('{"','{"a":1,"a":2,"'),y.replace('{"','{ "'),y+'const ASSETS=',y+';\nconst TYPES=',y.replace('new','diff'),x]) test(x,v);
for(const list of [[],[e,e],[e,[q,sha('style'),sha('style')]],[e.slice(0,2)],[[p,'wrong',e[2]]],[[p,e[1],'wrong']],[[p,e[1],e[2],1]],[[123,e[1],e[2]]],null])test(x,y,false,manifest(x,y,list));
for(const m of [manifest(x,z),manifest(z,y),manifest(x,y)+'\n','bad','{}'])test(x,y,false,m);
for(const k of ['/config.js','/visa.js','/../x.js','/A.js','/t.js\n','/t%2f.js','/t.js?x','/nested/x.js']){
 const u=render({[k]:'old'}),v=render({[k]:'new'});test(u,v,false,manifest(u,v,[[k,e[1],e[2]]]));
}
test(x,y+'\ud800');test(x,render({...b,[p]:'\ud800'}));test(x,render({...b,[p]:42}));
console.log(n,'cases passed; synthetic offline only');

