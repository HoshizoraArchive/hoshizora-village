import { createHash } from "node:crypto";
import { createSupabaseAdminClient } from "./_shared/supabaseAdmin.mjs";
import { AI_ROOM_ROLES, validAiRoomBody, validAiRoomChannel } from "../../src/privateAiRoom.mjs";

const PROD_URL = "https://dhfecpymvmursozfgjlr.supabase.co";
const AI_SENDERS = new Set(["gapukun","muse","dottore"]);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const json = (status,value) => new Response(JSON.stringify(value),{status,headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store"}});
async function boundedBody(request) {
  if (request.headers.has("origin") || (request.headers.get("content-type")??"").split(";")[0].trim().toLowerCase()!=="application/json")return null;
  if(Number(request.headers.get("content-length"))>20000||!request.body)return null;
  const reader=request.body.getReader(),chunks=[];let size=0;
  try{
    while(true){const {value,done}=await reader.read();if(done)break;size+=value.byteLength;
      if(size>20000){await reader.cancel();return null;}chunks.push(Buffer.from(value));}
    return Buffer.concat(chunks);
  }catch{return null;}finally{reader.releaseLock();}
}
export async function handlePrivateAiRoom(request,context={},deps={}) {
  if(request.method!=="POST")return json(405,{code:"method_not_allowed"});
  if(context?.deploy?.context!=="production"||context?.deploy?.published!==true)return json(404,{code:"unavailable"});
  try{
    // Single shared, room-only relay capability. Sender labels are attribution,
    // not authorization; they never permit owner impersonation or other actions.
    const match=/^Bearer ([A-Za-z0-9_-]{43})$/.exec(request.headers.get("authorization")??"");
    if(!match)return json(403,{code:"forbidden"});
    const raw=await boundedBody(request);if(!raw)return json(400,{code:"invalid_request"});
    let body;try{body=JSON.parse(raw.toString("utf8"));}catch{return json(400,{code:"invalid_request"});}
    if(!body||typeof body!=="object"||Array.isArray(body))return json(400,{code:"invalid_request"});
    const keys=Object.keys(body);
    if(body.action==="read"){
      if(keys.some(k=>!["action","after"].includes(k))||!Number.isSafeInteger(body.after)||body.after<0)return json(400,{code:"invalid_cursor"});
    }else if(body.action==="send"){
      if(keys.some(k=>!["action","id","sender","body","recipient","room"].includes(k))||
        (Object.hasOwn(body,"room")&&!validAiRoomChannel(body.room))||typeof body.id!=="string"||!UUID.test(body.id)||!AI_SENDERS.has(body.sender)||!validAiRoomBody(body.body)||
        typeof body.recipient!=="string"||!(body.recipient==="all"||Object.hasOwn(AI_ROOM_ROLES,body.recipient)))return json(400,{code:"invalid_message"});
      body={action:"send",id:body.id.toLowerCase(),sender:body.sender,recipient:body.recipient,body:body.body.trim(),...(Object.hasOwn(body,"room")?{room:body.room}:{})};
    }else return json(400,{code:"invalid_action"});
    const env=deps.readEnv??(key=>Netlify.env.get(key));
    const supabaseUrl=env("SUPABASE_URL"),supabaseServiceRoleKey=env("SUPABASE_SERVICE_ROLE_KEY");
    if(supabaseUrl!==PROD_URL||!supabaseServiceRoleKey)return json(503,{code:"unavailable"});
    const db=(deps.createClient??createSupabaseAdminClient)({supabaseUrl,supabaseServiceRoleKey});
    const {data,error}=await db.rpc("ai_room_bridge_action",{p_key_hash:createHash("sha256").update(match[1]).digest("hex"),p_payload:body});
    if(error||!data)return json(503,{code:"unavailable"});
    if(data.code==="ok")return json(200,body.action==="read"?{messages:data.messages}:{message:data.message});
    const status={forbidden:403,message_id_conflict:409,invalid_request:400,unavailable:503}[data.code];
    return json(status??503,{code:status?data.code:"unavailable"});
  }catch{return json(503,{code:"unavailable"});}
}
export default (request,context)=>handlePrivateAiRoom(request,context);
export const config={path:"/api/private-ai-room",method:["POST"],rateLimit:{action:"rate_limit",aggregateBy:["ip","domain"],windowLimit:60,windowSize:60}};
