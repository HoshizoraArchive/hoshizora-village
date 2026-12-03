import { test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { authenticateAiRoomAgent, handlePrivateAiRoom, aiRoomSignatureInput } from "../private-ai-room.mjs";
const pairs=Object.fromEntries(["gapukun","muse","dottore"].map(role=>[role,generateKeyPairSync("ed25519")]));
const pub=role=>pairs[role].publicKey.export({format:"der",type:"spki"}).toString("base64url");
const ctx={deploy:{context:"production",published:true}};
const now=Date.now();
const values={AI_ROOM_AGENT_ENABLED:"true",AI_ROOM_GAPUKUN_PUBLIC_KEY:pub("gapukun"),AI_ROOM_MUSE_PUBLIC_KEY:pub("muse"),AI_ROOM_DOTTORE_PUBLIC_KEY:pub("dottore"),SUPABASE_URL:"https://dhfecpymvmursozfgjlr.supabase.co",SUPABASE_SERVICE_ROLE_KEY:"test-only"};
const env=k=>values[k];
const message={action:"send",id:"10000000-0000-4000-8000-000000000001",recipient:"muse",body:"相談"};
function req(body,{actor="gapukun",signer=actor,issuedAt=Math.floor(now/1000),nonce=randomUUID(),tamper=false}={}){
  const raw=Buffer.from(JSON.stringify(body));
  const signature=sign(null,aiRoomSignatureInput({actor,issuedAt,nonce,raw}),pairs[signer].privateKey).toString("base64url");
  return new Request("https://example.invalid/api/private-ai-room",{method:"POST",headers:{"content-type":"application/json","x-ai-room-actor":actor,"x-ai-room-issued-at":String(issuedAt),"x-ai-room-nonce":nonce,"x-ai-room-signature":signature},body:tamper?JSON.stringify({...body,body:"changed"}):raw});
}
const deps={readEnv:env,now};
test("per-agent signed identity; wrong signer, duplicate key, stale and tampered requests rejected",async()=>{
  for(const actor of Object.keys(pairs)){
    const r=req(message,{actor});
    assert.equal(authenticateAiRoomAgent(r.headers,Buffer.from(await r.arrayBuffer()),env,now).actor,actor);
  }
  for(const opts of [{actor:"muse",signer:"gapukun"},{issuedAt:Math.floor(now/1000)-61},{tamper:true}]){
    const r=req(message,opts);
    assert.equal(authenticateAiRoomAgent(r.headers,Buffer.from(await r.arrayBuffer()),env,now),null);
  }
  const r=req(message);
  assert.equal(authenticateAiRoomAgent(r.headers,Buffer.from(await r.arrayBuffer()),k=>k==="AI_ROOM_MUSE_PUBLIC_KEY"?pub("gapukun"):env(k),now),null);
});
test("preview, disabled, forged request and sender spoof fail before DB",async()=>{
  const fail=()=>assert.fail("database accessed");
  assert.equal((await handlePrivateAiRoom(req(message),{}, {...deps,createClient:fail})).status,404);
  assert.equal((await handlePrivateAiRoom(req(message),ctx,{...deps,readEnv:()=>undefined,createClient:fail})).status,404);
  assert.equal((await handlePrivateAiRoom(req(message,{signer:"muse"}),ctx,{...deps,createClient:fail})).status,403);
  assert.equal((await handlePrivateAiRoom(req({...message,sender_role:"muse"}),ctx,{...deps,createClient:fail})).status,400);
});
test("exactly one transaction handles authorization, nonce and send",async()=>{
  let called=0;
  const result=await handlePrivateAiRoom(req(message),ctx,{...deps,createClient:()=>({rpc:async(name,args)=>{
    called++;assert.equal(name,"ai_room_agent_action");assert.equal(args.p_actor,"gapukun");assert.equal(args.p_payload.recipient,"muse");assert.match(args.p_key_fingerprint,/^[a-f0-9]{64}$/);assert.ok(args.p_nonce);
    return {data:{code:"ok",message:{sender_role:"gapukun",body:args.p_payload.body}}};
  }})});
  assert.equal(result.status,200);assert.equal(called,1);assert.equal(result.headers.get("cache-control"),"no-store");
  assert.equal((await result.json()).message.sender_role,"gapukun");
});
test("current DB revocation, absent owner and replay are not bypassed",async()=>{
  for(const [code,status] of [["forbidden",403],["unavailable",503],["replayed",409],["expired",403]]){
    const r=await handlePrivateAiRoom(req({action:"read"}),ctx,{...deps,createClient:()=>({rpc:async()=>({data:{code}})})});
    assert.equal(r.status,status);assert.deepEqual(await r.json(),{code});
  }
});
