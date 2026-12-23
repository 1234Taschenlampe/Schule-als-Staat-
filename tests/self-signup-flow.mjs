import assert from "node:assert/strict";
import vm from "node:vm";
import {readFileSync} from "node:fs";

const src=readFileSync(new URL("../app.js",import.meta.url),"utf8");
async function scenario(loginInput, kind){
  const handlers={};
  const root={innerHTML:"",querySelector:()=>null,addEventListener:(name,fn)=>handlers[name]=fn};
  const errorTexts=[];
  const toasts={appendChild(el){errorTexts.push(el.textContent);},querySelectorAll(){return []}};
  const calls=[];
  const api={
    auth:{
      getSession:async()=>({data:{session:null},error:null}),
      onAuthStateChange(){},
      signUp:async()=>{calls.push("auth.signUp");throw Error("PUBLIC SIGNUP MUST NOT RUN");},
      signInWithPassword:async payload=>{calls.push({kind:"admin",payload});return {data:{session:null},error:null};},
      setSession:async payload=>{calls.push({kind:"session",payload});return {data:{session:null},error:null};}
    },
    rpc:async()=>({data:[],error:null})
  };
  const document={
    getElementById(id){return id==="app"?root:id==="toast-root"?toasts:null;},
    createElement(){return {className:"",textContent:"",isConnected:true,remove(){}};},
    querySelector(){return null;},
    addEventListener(){}
  };
  class MockFormData{constructor(form){this.fields=form.fields;}get(k){return this.fields[k];}}
  const sandbox={
    window:{NV_CONFIG:{supabaseUrl:"https://test.invalid",supabaseAnonKey:"public-test"},
      supabase:{createClient:()=>api},addEventListener(){},scrollTo(){}},
    fetch:async(url,options)=>{
      assert.equal(url,"https://test.invalid/functions/v1/sas-login-short");
      assert.equal(options.method,"POST");
      assert.equal(options.cache,"no-store");
      calls.push({kind:"edge",payload:JSON.parse(options.body)});
      return {ok:true,status:200,json:async()=>({access_token:"synthetic-access",refresh_token:"synthetic-refresh"})};
    },
    document,history:{replaceState(){}},location:{hash:"",search:"",pathname:"/",origin:"https://test.invalid"},
    URLSearchParams,URL,Date,Intl,String,Array,Map,Set,Math,Number,FormData:MockFormData,
    setTimeout(){},setInterval(){},clearInterval(){},console
  };
  vm.runInNewContext(src,sandbox);
  for(let i=0;i<20;i++)await Promise.resolve();
  assert.match(root.innerHTML,/Verwaltungskonten können hier ihre E-Mail-Adresse eingeben/);
  assert.doesNotMatch(root.innerHTML,/<form id="signup-form"/);
  const button={disabled:false,isConnected:true};
  handlers.submit({preventDefault(){},target:{
    id:"signup-form",fields:{},querySelector:()=>button
  }});
  for(let i=0;i<30;i++)await Promise.resolve();
  assert.equal(calls.length,0,"Cannot sign up via discarded hidden HTML form");
  const error={textContent:""};
  const field={setAttribute(){},removeAttribute(){},focus(){}};
  const form={
    id:"password-login-form",isConnected:true,
    fields:{email:loginInput,password:"1234567"},
    querySelector:selector=>selector==="#sas-login-error"?error:selector==="#account-email"?field:button
  };
  handlers.submit({preventDefault(){},target:form});
  for(let i=0;i<60;i++)await Promise.resolve();
  if(kind==="citizen"){
    assert.equal(calls.length,2,"SAS5 login performs one Edge call then one session establishment");
    assert.equal(calls[0].kind,"edge");
    assert.equal(calls[0].payload.login_id,loginInput);
    assert.equal(calls[0].payload.password,"1234567");
    assert.equal(calls[1].kind,"session");
    assert.equal(calls[1].payload.access_token,"synthetic-access");
    assert.equal(calls[1].payload.refresh_token,"synthetic-refresh");
    assert.equal(error.textContent,"");
  }else if(kind==="admin"){
    assert.equal(calls.length,1,"Admin email login uses the direct password API only");
    assert.equal(calls[0].kind,"admin");
    assert.equal(calls[0].payload.email,loginInput);
    assert.equal(calls[0].payload.password,"1234567");
    assert.equal(error.textContent,"");
  }else{
    assert.equal(calls.length,0,"Legacy citizen identifiers must not request authentication");
    assert.match(error.textContent,/fünfstellige SAS-Nummer/);
  }
}
await scenario("01234","citizen");
await scenario("12345","citizen");
await scenario("admin@example.test","admin");
for(const invalid of ["123456","1234567890","SAS-ABCDEFGHJK","SAS-01234","12345@accounts.schule-als-staat.invalid"]){
  await scenario(invalid,"invalid");
}
console.log("SAS5 and leading-zero citizen login, admin login, legacy rejection and blocked self-signup passed (mocked).");
