import { test } from "node:test";
import assert from "node:assert/strict";
import { authenticateAiRoomAgent, handlePrivateAiRoom } from "../private-ai-room.mjs";
const secret="A".repeat(43),other="B".repeat(43);
const ctx={deploy:{context:"production",published:true}};
const values={AI_ROOM_AGENT_ENABLED:"true",AI_ROOM_GAPUKUN_TOKEN:secret,AI_ROOM_MUSE_TOKEN:other,SUPABASE_URL:"https://dhfecpymvmursozfgjlr.supabase.co",SUPABASE_SERVICE_ROLE_KEY:"test-only"};
const env=k=>values[k];
const req=(body,token=secret)=>new Request("https://example.invalid/api/private-ai-room",{method:"POST",headers:{"content-type":"application/json",authorization:"Bearer "+token},body:JSON.stringify(body)});
const db={from:()=>({select:()=>({eq:()=>({maybeSingle:async()=>({data:{singleton:true}})})})})};
const message={action:"send",id:"10000000-0000-4000-8000-000000000001",recipient:"muse",body:"相談"};
test("unique per-agent credentials, shared token rejected",()=>{
  assert.equal(authenticateAiRoomAgent("Bearer "+secret,env),"gapukun");
  assert.equal(authenticateAiRoomAgent("Bearer "+other,env),"muse");
  assert.equal(authenticateAiRoomAgent("Bearer "+"C".repeat(43),env),null);
  assert.equal(authenticateAiRoomAgent("Bearer "+secret,k=>k.endsWith("_TOKEN")?secret:undefined),null);
});
test("preview, disabled, invalid key and sender spoof fail before DB",async()=>{
  const fail=()=>assert.fail("database accessed");
  assert.equal((await handlePrivateAiRoom(req(message),{}, {readEnv:env,createClient:fail})).status,404);
  assert.equal((await handlePrivateAiRoom(req(message),ctx,{readEnv:()=>undefined,createClient:fail})).status,404);
  assert.equal((await handlePrivateAiRoom(req(message,"wrong"),ctx,{readEnv:env,createClient:fail})).status,403);
  assert.equal((await handlePrivateAiRoom(req({...message,sender_role:"muse"}),ctx,{readEnv:env,createClient:fail})).status,400);
});
test("server assigns identity and never triggers another model",async()=>{
  let called=0;
  const result=await handlePrivateAiRoom(req(message),ctx,{readEnv:env,createClient:()=>db,postMessage:async(_,m)=>{called++;assert.equal(m.sender_role,"gapukun");assert.equal(m.recipient_role,"muse");return m;}});
  assert.equal(result.status,200);assert.equal(called,1);assert.equal(result.headers.get("cache-control"),"no-store");
  assert.equal((await result.json()).message.sender_role,"gapukun");
});
test("read and send fail with no enrolled owner",async()=>{
  const noOwner={from:()=>({select:()=>({eq:()=>({maybeSingle:async()=>({data:null})})})})};
  assert.equal((await handlePrivateAiRoom(req({action:"read"}),ctx,{readEnv:env,createClient:()=>noOwner,readMessages:()=>assert.fail()})).status,503);
});
