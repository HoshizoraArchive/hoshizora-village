import { createHash, timingSafeEqual } from "node:crypto";
import { createSupabaseAdminClient } from "./_shared/supabaseAdmin.mjs";
import { AI_ROOM_ROLES, validAiRoomBody, readAiRoom, postAiRoom } from "../../src/privateAiRoom.mjs";

const PROD_URL = "https://dhfecpymvmursozfgjlr.supabase.co";
const AGENTS = Object.freeze({gapukun:"AI_ROOM_GAPUKUN_TOKEN",muse:"AI_ROOM_MUSE_TOKEN",dottore:"AI_ROOM_DOTTORE_TOKEN"});
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const TOKEN = /^[A-Za-z0-9_-]{43,128}$/;
const json = (status, value) => new Response(JSON.stringify(value),{status,headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store"}});
const hash = value => createHash("sha256").update(value).digest();

export function authenticateAiRoomAgent(header, env) {
  const token = /^Bearer ([A-Za-z0-9_-]{43,128})$/.exec(header??"")?.[1];
  if(!token)return null;
  const matches = Object.entries(AGENTS).filter(([,key])=>{
    const expected=String(env(key)??"");
    return TOKEN.test(expected)&&timingSafeEqual(hash(token),hash(expected));
  });
  return matches.length===1?matches[0][0]:null;
}
async function boundedJson(request) {
  if ((request.headers.get("content-type")??"").split(";")[0].trim().toLowerCase()!=="application/json") return null;
  if (Number(request.headers.get("content-length")) > 20000 || !request.body) return null;
  const reader=request.body.getReader();
  const chunks=[];let size=0;
  try {
    while(true) {
      const {value,done}=await reader.read();
      if(done)break;
      size+=value.byteLength;
      if(size>20000){await reader.cancel();return null;}
      chunks.push(Buffer.from(value));
    }
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {return null;}
  finally{reader.releaseLock();}
}
export async function handlePrivateAiRoom(request,context={},deps={}) {
  if(request.method!=="POST")return json(405,{code:"method_not_allowed"});
  if(context?.deploy?.context!=="production"||context?.deploy?.published!==true)return json(404,{code:"unavailable"});
  try{
    const env=deps.readEnv??(key=>Netlify.env.get(key));
    if(env("AI_ROOM_AGENT_ENABLED")!=="true")return json(404,{code:"unavailable"});
    const actor=authenticateAiRoomAgent(request.headers.get("authorization"),env);
    if(!actor)return json(403,{code:"forbidden"});
    const body=await boundedJson(request);
    if(!body||typeof body!=="object"||Array.isArray(body))return json(400,{code:"invalid_request"});
    const keys=Object.keys(body);
    if(body.action==="read"){
      if(keys.some(key=>!["action","after","before"].includes(key))
        ||(body.after!=null&&body.before!=null)
        ||["after","before"].some(key=>body[key]!=null&&(!Number.isSafeInteger(body[key])||body[key]<0)))return json(400,{code:"invalid_cursor"});
    } else if(body.action==="send"){
      if(keys.some(key=>!["action","id","body","recipient"].includes(key))
        ||typeof body.id!=="string"||!UUID.test(body.id)||!validAiRoomBody(body.body)
        ||typeof body.recipient!=="string"||!(body.recipient==="all"||Object.hasOwn(AI_ROOM_ROLES,body.recipient)))return json(400,{code:"invalid_message"});
    } else return json(400,{code:"invalid_action"});
    const supabaseUrl=env("SUPABASE_URL"),supabaseServiceRoleKey=env("SUPABASE_SERVICE_ROLE_KEY");
    if(supabaseUrl!==PROD_URL||!supabaseServiceRoleKey)return json(503,{code:"unavailable"});
    const db=(deps.createClient??createSupabaseAdminClient)({supabaseUrl,supabaseServiceRoleKey});
    // A room without its explicitly enrolled owner is disabled, even for AI agents.
    const owner=await db.from("ai_room_owner").select("singleton").eq("singleton",true).maybeSingle();
    if(owner.error||!owner.data)return json(503,{code:"unavailable"});
    if(body.action==="read"){
      const rows=await (deps.readMessages??readAiRoom)(db,{before:body.before,after:body.after});
      return json(200,{messages:rows});
    }
    const message={id:body.id.toLowerCase(),sender_role:actor,recipient_role:body.recipient,body:body.body.trim()};
    try{
      const saved=await (deps.postMessage??postAiRoom)(db,message);
      return json(200,{message:saved});
    }catch(error){
      return json(error?.message==="message_id_conflict"?409:503,{code:error?.message==="message_id_conflict"?"message_id_conflict":"message_outcome_unconfirmed"});
    }
  } catch {return json(503,{code:"unavailable"});}
}
export default (request,context)=>handlePrivateAiRoom(request,context);
export const config={path:"/api/private-ai-room",method:["POST"],rateLimit:{action:"rate_limit",aggregateBy:["ip","domain"],windowLimit:60,windowSize:60}};
