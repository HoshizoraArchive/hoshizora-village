import { createHash, createPublicKey, verify } from "node:crypto";
import { createSupabaseAdminClient } from "./_shared/supabaseAdmin.mjs";
import { AI_ROOM_ROLES, validAiRoomBody } from "../../src/privateAiRoom.mjs";

const PROD_URL = "https://dhfecpymvmursozfgjlr.supabase.co";
const AGENTS = Object.freeze({gapukun:"AI_ROOM_GAPUKUN_PUBLIC_KEY",muse:"AI_ROOM_MUSE_PUBLIC_KEY",dottore:"AI_ROOM_DOTTORE_PUBLIC_KEY"});
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const json = (status, value) => new Response(JSON.stringify(value),{status,headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store"}});
const hash = value => createHash("sha256").update(value).digest("hex");
export const aiRoomSignatureInput = ({actor,issuedAt,nonce,raw}) => Buffer.from(
  ["hoshizora-village/private-ai-room/v1",actor,String(issuedAt),nonce,hash(raw)].join("\n"),"utf8"
);
export function authenticateAiRoomAgent(headers,raw,env,now=Date.now()) {
  const actor=headers.get("x-ai-room-actor"),stamp=headers.get("x-ai-room-issued-at"),nonce=headers.get("x-ai-room-nonce"),sig=headers.get("x-ai-room-signature");
  if(!Object.hasOwn(AGENTS,actor??"") || !/^\d{10}$/.test(stamp??"") || !UUID.test(nonce??"") || !/^[A-Za-z0-9_-]{86}$/.test(sig??""))return null;
  const issuedAt=Number(stamp),seconds=Math.floor(now/1000);
  if(issuedAt<seconds-60||issuedAt>seconds+5)return null;
  try{
    const keys=Object.entries(AGENTS).flatMap(([role,name])=>{
      const value=env(name);
      if(!value)return [];
      const key=createPublicKey({key:Buffer.from(value,"base64url"),type:"spki",format:"der"});
      if(key.asymmetricKeyType!=="ed25519")throw new Error("invalid_key");
      return [{role,key,fingerprint:hash(key.export({type:"spki",format:"der"}))}];
    });
    const selected=keys.find(k=>k.role===actor);
    if(!selected||keys.filter(k=>k.fingerprint===selected.fingerprint).length!==1)return null;
    if(!verify(null,aiRoomSignatureInput({actor,issuedAt,nonce,raw}),selected.key,Buffer.from(sig,"base64url")))return null;
    return {actor,issuedAt,nonce,keyFingerprint:selected.fingerprint};
  }catch{return null;}
}
async function boundedBody(request) {
  if ((request.headers.get("content-type")??"").split(";")[0].trim().toLowerCase()!=="application/json") return null;
  if (Number(request.headers.get("content-length")) > 20000 || !request.body) return null;
  const reader=request.body.getReader(),chunks=[];let size=0;
  try{
    while(true){
      const {value,done}=await reader.read();if(done)break;
      size+=value.byteLength;
      if(size>20000){await reader.cancel();return null;}
      chunks.push(Buffer.from(value));
    }
    return Buffer.concat(chunks);
  }catch{return null;}
  finally{reader.releaseLock();}
}
export async function handlePrivateAiRoom(request,context={},deps={}) {
  if(request.method!=="POST")return json(405,{code:"method_not_allowed"});
  if(context?.deploy?.context!=="production"||context?.deploy?.published!==true)return json(404,{code:"unavailable"});
  try{
    const env=deps.readEnv??(key=>Netlify.env.get(key));
    if(env("AI_ROOM_AGENT_ENABLED")!=="true")return json(404,{code:"unavailable"});
    const raw=await boundedBody(request);
    if(!raw)return json(400,{code:"invalid_request"});
    const auth=authenticateAiRoomAgent(request.headers,raw,env,deps.now??Date.now());
    if(!auth)return json(403,{code:"forbidden"});
    let body;
    try{body=JSON.parse(raw.toString("utf8"));}catch{return json(400,{code:"invalid_request"});}
    if(!body||typeof body!=="object"||Array.isArray(body))return json(400,{code:"invalid_request"});
    const keys=Object.keys(body);
    if(body.action==="read"){
      if(keys.some(key=>!["action","after","before"].includes(key))
        ||(body.after!=null&&body.before!=null)
        ||["after","before"].some(key=>body[key]!=null&&(!Number.isSafeInteger(body[key])||body[key]<0)))return json(400,{code:"invalid_cursor"});
    }else if(body.action==="send"){
      if(keys.some(key=>!["action","id","body","recipient"].includes(key))
        ||typeof body.id!=="string"||!UUID.test(body.id)||!validAiRoomBody(body.body)
        ||typeof body.recipient!=="string"||!(body.recipient==="all"||Object.hasOwn(AI_ROOM_ROLES,body.recipient)))return json(400,{code:"invalid_message"});
      body={action:"send",id:body.id.toLowerCase(),recipient:body.recipient,body:body.body.trim()};
    }else return json(400,{code:"invalid_action"});
    const supabaseUrl=env("SUPABASE_URL"),supabaseServiceRoleKey=env("SUPABASE_SERVICE_ROLE_KEY");
    if(supabaseUrl!==PROD_URL||!supabaseServiceRoleKey)return json(503,{code:"unavailable"});
    const db=(deps.createClient??createSupabaseAdminClient)({supabaseUrl,supabaseServiceRoleKey});
    // One transactional RPC, no separate service-role table query or check/use race.
    const {data,error}=await db.rpc("ai_room_agent_action",{
      p_actor:auth.actor,p_key_fingerprint:auth.keyFingerprint,p_nonce:auth.nonce,p_issued_at:auth.issuedAt,p_payload:body,
    });
    if(error||!data)return json(503,{code:"unavailable"});
    if(data.code==="ok")return json(200,body.action==="read"?{messages:data.messages}:{message:data.message});
    const status={forbidden:403,expired:403,replayed:409,message_id_conflict:409,invalid_request:400,unavailable:503}[data.code];
    return json(status??503,{code:status?data.code:"unavailable"});
  }catch{return json(503,{code:"unavailable"});}
}
export default (request,context)=>handlePrivateAiRoom(request,context);
export const config={path:"/api/private-ai-room",method:["POST"],rateLimit:{action:"rate_limit",aggregateBy:["ip","domain"],windowLimit:60,windowSize:60}};
