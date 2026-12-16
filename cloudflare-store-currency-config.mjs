import { isSupportedComptivaEnvironment } from "./cloudflare-environment.mjs";
import { authenticateFirebaseRequest, firestoreDocumentRequest } from "./cloudflare-firebase.mjs";
import { createComptivaAuthorizer, isComptivaCreatorPrincipal } from "./cloudflare-authorization.mjs";

const safeId=value=>typeof value==="string"&&/^[A-Za-z0-9_-]{1,128}$/.test(value);
const json=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store"}});
const str=value=>({stringValue:value});
const arr=values=>({arrayValue:{values:values.map(str)}});

const MODES=Object.freeze({
  GNF_ONLY:Object.freeze(["GNF"]),
  XOF_ONLY:Object.freeze(["XOF"]),
  GNF_AND_XOF:Object.freeze(["GNF","XOF"])
});

export function createComptivaStoreCurrencyConfigHandler(deps={}) {
  const auth=deps.authenticate||authenticateFirebaseRequest;
  const authorize=deps.authorize||((env,principal,orgId,storeId)=>createComptivaAuthorizer(env).requireOrganizationStore({principal,orgId,storeId,action:"store:write"}));
  const patch=deps.patch||firestoreDocumentRequest;
  return async function handle(request,env) {
    if(request.method!=="POST"||!isSupportedComptivaEnvironment(env))return json({error:"Service TEST indisponible."},503);
    let body;
    try{const raw=await request.text();if(raw.length>2048)return json({error:"Demande trop volumineuse."},413);body=JSON.parse(raw);}
    catch(_){return json({error:"Format de demande invalide."},400);}
    if(!body||typeof body!=="object"||Array.isArray(body)||
      Object.keys(body).some(key=>!["orgId","storeId","mode","primaryCurrency"].includes(key))||
      !safeId(body.orgId)||!safeId(body.storeId)||!Object.prototype.hasOwnProperty.call(MODES,body.mode)||
      !["GNF","XOF"].includes(body.primaryCurrency)||!MODES[body.mode].includes(body.primaryCurrency))
      return json({error:"Configuration de devise invalide."},400);
    let principal;
    try{principal=await auth(request,env.FIREBASE_PROJECT_ID);}catch(_){return json({error:"Authentification requise."},401);}
    if(!principal||!safeId(principal.uid)||principal.claims?.sub!==principal.uid||isComptivaCreatorPrincipal(principal))
      return json({error:"Accès patron requis."},403);
    let access;
    try{access=await authorize(env,principal,body.orgId,body.storeId);}catch(_){return json({error:"Accès au magasin refusé."},403);}
    if(!access||access.uid!==principal.uid||access.role!=="owner"||access.orgId!==body.orgId||access.storeId!==body.storeId)
      return json({error:"Seul le patron peut modifier la devise du magasin."},403);
    const acceptedCurrencies=MODES[body.mode];
    try{
      await patch(env,"organizations/"+body.orgId+"/stores/"+body.storeId,{
        method:"PATCH",
        updateMask:["currencyMode","primaryCurrency","acceptedCurrencies"],
        body:{fields:{
          currencyMode:str(body.mode),
          primaryCurrency:str(body.primaryCurrency),
          acceptedCurrencies:arr(acceptedCurrencies)
        }}
      });
      return json({ok:true,storeId:body.storeId,mode:body.mode,primaryCurrency:body.primaryCurrency,acceptedCurrencies},200);
    }catch(_){return json({error:"Enregistrement de la devise impossible pour le moment."},503);}
  };
}

export const handleComptivaStoreCurrencyConfig=createComptivaStoreCurrencyConfigHandler();
