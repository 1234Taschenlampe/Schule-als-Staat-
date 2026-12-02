// Visitor ViSA: an explicitly configured, isolated Stripe test sandbox only.
import {visaStripeSandbox} from "../_shared/visa-stripe-sandbox.ts";

async function rpc(name,data){
 const url=Deno.env.get("SUPABASE_URL"),secret=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
 if(!url||!secret)throw Error("Backend not configured");
 const r=await fetch(url+"/rest/v1/rpc/"+name,{method:"POST",headers:{"apikey":secret,"authorization":"Bearer "+secret,"content-type":"application/json"},body:JSON.stringify(data)});
 const val=await r.json().catch(()=>null);
 if(!r.ok)throw Error("Backend denied checkout");
 return val;
}
Deno.serve(async req=>{
 const sandbox=visaStripeSandbox(name=>Deno.env.get(name));
 if(!sandbox)return new Response(JSON.stringify({error:"Zahlungen sind nicht freigeschaltet."}),{status:503,headers:{"content-type":"application/json","cache-control":"no-store"}});
 const origin=sandbox.portal;
 const headers={"content-type":"application/json","access-control-allow-origin":origin,"vary":"Origin","cache-control":"no-store"};
 const respond=(status,body)=>new Response(JSON.stringify(body),{status,headers});
 if(req.headers.get("origin")!==origin)return respond(403,{error:"Origin denied"});
 if(req.method==="OPTIONS")return new Response(null,{status:204,headers:{...headers,"access-control-allow-headers":"apikey, authorization, content-type","access-control-allow-methods":"POST, OPTIONS"}});
 if(req.method!=="POST")return respond(405,{error:"Method not allowed"});
 try{
  const raw=await req.text();
  if(raw.length>2048)return respond(413,{error:"Request too large"});
  const {token}=JSON.parse(raw);
  if(typeof token!=="string"||!/^[0-9a-f]{64}$/.test(token))return respond(400,{error:"Ungültiger Verifizierungslink."});
  const context=await rpc("visa_checkout_context",{p_token:token});
  if(context.session_id)return respond(409,{error:"Für diesen Antrag wurde bereits ein Bezahlvorgang angelegt. Bitte die Schulverwaltung kontaktieren."});
  const amount=Number(context.amount_cents);
  if(!Number.isInteger(amount)||amount<=0||context.currency!=="eur")return respond(503,{error:"Preis noch nicht festgelegt."});
  const params=new URLSearchParams({
   "mode":"payment",
   "client_reference_id":context.id,
   "customer_email":context.email,
   "line_items[0][price_data][currency]":"eur",
   "line_items[0][price_data][unit_amount]":String(amount),
   "line_items[0][price_data][product_data][name]":"Roth Vegas – ViSA (Test)",
   "line_items[0][quantity]":"1",
   "metadata[visa_id]":context.id,
   "success_url":origin+"/#visa-payment-success",
   "cancel_url":origin+"/#visa-onboarding"
  });
  sandbox.methods.forEach((method,index)=>params.set("payment_method_types["+index+"]",method));
  const created=await fetch("https://api.stripe.com/v1/checkout/sessions",{
   method:"POST",
   headers:{"authorization":"Bearer "+sandbox.stripeKey,"content-type":"application/x-www-form-urlencoded","Idempotency-Key":"sas-visa-"+context.id},
   body:params.toString()
  });
  const session=await created.json();
  if(!created.ok||session?.livemode!==false||typeof session.id!=="string"||!/^cs_test_[A-Za-z0-9]+$/.test(session.id)||typeof session.url!=="string")return respond(502,{error:"Bezahlvorgang konnte nicht erstellt werden."});
  const u=new URL(session.url);
  if(u.origin!=="https://checkout.stripe.com"||u.username||u.password)return respond(502,{error:"Unerwartetes Zahlungsziel."});
  await rpc("visa_store_checkout",{p_token:token,p_session:session.id,p_amount_cents:amount});
  return respond(200,{url:session.url});
 }catch{
  console.error("ViSA sandbox checkout refused");
  return respond(503,{error:"Test-Checkout zurzeit nicht verfügbar."});
 }
});
