import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash,randomBytes } from "node:crypto";
import { handlePrivateAiRoom } from "../private-ai-room.mjs";
const key=randomBytes(32).toString("base64url"),ctx={deploy:{context:"production",published:true}};
const env=k=>({SUPABASE_URL:"https://dhfecpymvmursozfgjlr.supabase.co",SUPABASE_SERVICE_ROLE_KEY:"synthetic-only"}[k]);
const msg={action:"send",id:"10000000-0000-4000-8000-000000000001",sender:"dottore",recipient:"muse",body:"相談"};
function req(body,{token=key,origin}={}){
 return new Request("https://example.invalid/api/private-ai-room",{method:"POST",headers:{"content-type":"application/json",authorization:"Bearer "+token,...(origin?{origin}:{})},body:JSON.stringify(body)});
}
test("preview, missing key, owner spoof, arbitrary operations and browser origin rejected before DB",async()=>{
 const fail=()=>assert.fail("database accessed");
 for(const [r,c,status] of [[req(msg),{},404],[req(msg,{token:"invalid"}),ctx,403],[req({...msg,sender:"owner"}),ctx,400],[req({...msg,sql:"delete"}),ctx,400],[req({action:"delete"}),ctx,400],[req(msg,{origin:"https://example.invalid"}),ctx,400]]){
  assert.equal((await handlePrivateAiRoom(r,c,{readEnv:env,createClient:fail})).status,status);
 }
});
test("one relay key permits only AI-labelled message and one room RPC",async()=>{
 let called=0;
 const result=await handlePrivateAiRoom(req(msg),ctx,{readEnv:env,createClient:()=>({rpc:async(name,args)=>{
  called++;assert.equal(name,"ai_room_bridge_action");assert.equal(args.p_key_hash,createHash("sha256").update(key).digest("hex"));assert.deepEqual(args.p_payload,msg);
  return {data:{code:"ok",message:{sender_role:"dottore",body:msg.body}}};
 }})});
 assert.equal(result.status,200);assert.equal(called,1);assert.equal(result.headers.get("cache-control"),"no-store");
 assert.equal((await result.json()).message.sender_role,"dottore");
});
test("DB revocation and wrong key remain denied; no data returned",async()=>{
 for(const [code,status] of [["forbidden",403],["unavailable",503],["message_id_conflict",409]]){
  const result=await handlePrivateAiRoom(req({action:"read",after:0}),ctx,{readEnv:env,createClient:()=>({rpc:async()=>({data:{code}})})});
  assert.equal(result.status,status);assert.deepEqual(await result.json(),{code});
 }
});

test("project room is forwarded; invalid room is rejected before DB",async()=>{
 const r=await handlePrivateAiRoom(req({...msg,room:"booth"}),ctx,{readEnv:env,createClient:()=>({rpc:async(name,args)=>{
  assert.equal(args.p_payload.room,"booth");return {data:{code:"ok",message:{...msg,room:"booth"}}};
 }})});
 assert.equal(r.status,200);
 assert.equal((await handlePrivateAiRoom(req({...msg,room:"invalid"}),ctx,{readEnv:env,createClient:()=>assert.fail("DB accessed")})).status,400);
});
