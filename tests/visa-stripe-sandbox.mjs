import test from "node:test";
import assert from "node:assert/strict";
import {createHmac} from "node:crypto";
import {visaStripeSandbox} from "../staging/visa-stripe/functions/_shared/visa-stripe-sandbox.ts";

const backend="https://sandbox.example.test";
const portal="https://preview.example.test";
const known={
 VISA_STRIPE_SANDBOX_ENABLED:"true",
 VISA_STRIPE_SANDBOX_SUPABASE_URL:backend,
 VISA_STRIPE_SANDBOX_PORTAL_URL:portal,
 SUPABASE_URL:backend,
 SUPABASE_SERVICE_ROLE_KEY:"test-local-only",
 STRIPE_SECRET_KEY:"sk_test_fixture",
 STRIPE_WEBHOOK_SECRET:"whsec_fixture"
};

test("sandbox is explicit, isolated, card by default, and has a narrow Alipay opt-in",()=>{
 const config=(extra={})=>visaStripeSandbox(key=>({...known,...extra})[key]);
 assert.deepEqual(config().methods,["card"]);
 assert.deepEqual(config({VISA_STRIPE_SANDBOX_METHODS:"card,alipay"}).methods,["card","alipay"]);
 assert.equal(config({VISA_STRIPE_SANDBOX_METHODS:"bank_transfer"}),null);
 assert.equal(config({VISA_STRIPE_SANDBOX_ENABLED:"false"}),null);
 assert.equal(config({STRIPE_SECRET_KEY:"sk_live_fixture"}),null);
 assert.equal(config({SUPABASE_URL:"https://another.example.test"}),null);
 const production="https://wdebwgcferieedkpqbvk.supabase.co";
 assert.equal(config({SUPABASE_URL:production,VISA_STRIPE_SANDBOX_SUPABASE_URL:production}),null);
 assert.equal(config({VISA_STRIPE_SANDBOX_PORTAL_URL:"https://schule-als-staat.schule-als-staat-jfe.workers.dev"}),null);
});

test("test checkout and signed settlement are exercised entirely offline",async()=>{
 let handler;let settings={...known,VISA_STRIPE_SANDBOX_METHODS:"card,alipay"};
 const savedFetch=globalThis.fetch;
 globalThis.Deno={env:{get:k=>settings[k]},serve:load=>{handler=load;}};
 const calls=[];
 globalThis.fetch=async (url,options)=>{
  calls.push({url,options});
  if(url.endsWith("/visa_checkout_context"))return Response.json({id:"order-1",email:"example@example.test",amount_cents:500,currency:"eur"});
  if(url==="https://api.stripe.com/v1/checkout/sessions")return Response.json({id:"cs_test_session",url:"https://checkout.stripe.com/example",livemode:false});
  if(url.endsWith("/visa_store_checkout")||url.endsWith("/visa_confirm_checkout"))return Response.json(true);
  throw Error("Unexpected request");
 };
 try{
  await import("../staging/visa-stripe/functions/visa-create-checkout/index.ts");
  const checkout=()=>handler(new Request(backend,{method:"POST",headers:{origin:portal},body:JSON.stringify({token:"a".repeat(64)})}));
  settings.VISA_STRIPE_SANDBOX_ENABLED="false";
  assert.equal((await checkout()).status,503);
  assert.equal(calls.length,0);
  settings.VISA_STRIPE_SANDBOX_ENABLED="true";
  assert.equal((await checkout()).status,200);
  assert.equal(calls.length,3);
  const params=new URLSearchParams(calls[1].options.body);
  assert.equal(params.get("payment_method_types[0]"),"card");
  assert.equal(params.get("payment_method_types[1]"),"alipay");
  assert.equal(params.get("line_items[0][price_data][unit_amount]"),"500");
  assert.equal(params.get("success_url"),portal+"/#visa-payment-success");
  assert.equal(calls[1].options.headers["Idempotency-Key"],"sas-visa-order-1");

  await import("../staging/visa-stripe/functions/visa-stripe-webhook/index.ts");
  const event={id:"evt_fixture",type:"checkout.session.async_payment_succeeded",livemode:false,data:{object:{id:"cs_test_session",object:"checkout.session",mode:"payment",payment_status:"paid",livemode:false,payment_intent:"pi_fixture",amount_total:500,currency:"eur"}}};
  const webhook=async (selected,signed=true)=>{
   const body=JSON.stringify(selected);
   const ts=String(Math.floor(Date.now()/1000));
   const signature=createHmac("sha256",known.STRIPE_WEBHOOK_SECRET).update(ts+"."+body).digest("hex");
   return handler(new Request(backend,{method:"POST",headers:signed?{"stripe-signature":"t="+ts+",v1="+signature}:{},body}));
  };
  assert.equal((await webhook(event,false)).status,400);
  const unpaid=structuredClone(event);unpaid.data.object.payment_status="unpaid";
  assert.equal((await webhook(unpaid)).status,200);
  assert.equal(calls.length,3);
  assert.equal((await webhook(event)).status,200);
  assert.equal(calls.length,4);
  assert.equal(JSON.parse(calls.at(-1).options.body).p_session,"cs_test_session");
 }finally{
  globalThis.fetch=savedFetch;
  delete globalThis.Deno;
 }
});
