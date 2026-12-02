// ViSA checkout must stay isolated from the official website and school database.
// Live mode requires a separate, reviewed change. Do not copy production data into a sandbox.
const PRODUCTION_BACKEND = "https://wdebwgcferieedkpqbvk.supabase.co";
const PRODUCTION_PORTAL = "https://schule-als-staat.schule-als-staat-jfe.workers.dev";

function httpsOrigin(value: string | undefined) {
 if(!value)return null;
 try{
  const url=new URL(value);
  return url.protocol==="https:"&&url.pathname==="/"&&!url.username&&!url.password&&!url.port&&!url.search&&!url.hash?url.origin:null;
 }catch{return null;}
}

export function visaStripeSandbox(get: (name: string) => string | undefined){
 if(get("VISA_STRIPE_SANDBOX_ENABLED")!=="true")return null;
 const stripeKey=get("STRIPE_SECRET_KEY");
 if(!stripeKey||!/^sk_test_[A-Za-z0-9]+$/.test(stripeKey))return null;
 const backend=httpsOrigin(get("SUPABASE_URL"));
 const stagingBackend=httpsOrigin(get("VISA_STRIPE_SANDBOX_SUPABASE_URL"));
 const portal=httpsOrigin(get("VISA_STRIPE_SANDBOX_PORTAL_URL"));
 if(!backend||backend!==stagingBackend||backend===PRODUCTION_BACKEND||!portal||portal===PRODUCTION_PORTAL)return null;
 const methods=get("VISA_STRIPE_SANDBOX_METHODS")||"card";
 if(methods!=="card"&&methods!=="card,alipay")return null;
 return {stripeKey,portal,methods:methods.split(",")};
}
