import { test } from "node:test";
import assert from "node:assert/strict";
import { validAiRoomBody, mergeAiRoomMessages, sameAiRoomMessage, postAiRoom } from "./privateAiRoom.mjs";
const msg={id:"a",sender_role:"owner",recipient_role:"all",body:"hello"};
test("validates bodies and merges duplicate messages in order",()=>{
  assert.equal(validAiRoomBody("  "),false);
  assert.equal(validAiRoomBody("星".repeat(4000)),true);
  assert.equal(validAiRoomBody("星".repeat(4001)),false);
  assert.deepEqual(mergeAiRoomMessages([{id:"a",seq:2}],[{id:"b",seq:1},{id:"a",seq:2}]).map(r=>r.id),["b","a"]);
  assert.equal(sameAiRoomMessage({...msg,body:"different"},msg),false);
});
test("same-ID retry accepts identical saved payload only",async()=>{
  const db={from:()=>({insert:()=>({select:()=>({single:async()=>({error:{code:"23505"}})})}),select:()=>({eq:()=>({maybeSingle:async()=>({data:{...msg,seq:1}})})})})};
  assert.equal((await postAiRoom(db,msg)).seq,1);
  await assert.rejects(postAiRoom(db,{...msg,body:"changed"}),/message_id_conflict/);
});

import { aiRoomReadCursor, aiRoomMessageDigest, loadAiRoomPending, saveAiRoomPending, clearAiRoomPending, readAiRoom } from "./privateAiRoom.mjs";
test("after an empty initial read, fetch 61 messages in two ascending pages without skipping",async()=>{
  assert.equal(aiRoomReadCursor(false,null),undefined);
  assert.equal(aiRoomReadCursor(true,null),0);
  const messages=Array.from({length:61},(_,i)=>({id:String(i+1),seq:i+1}));
  const db={from:()=>({select:()=>{
    let low=-Infinity,high=Infinity,asc=false;
    const q={gt:(_,v)=>{low=v;return q;},lt:(_,v)=>{high=v;return q;},order:(_,o)=>{asc=o.ascending;return q;},limit:async n=>({data:messages.filter(r=>r.seq>low&&r.seq<high).sort((a,b)=>asc?a.seq-b.seq:b.seq-a.seq).slice(0,n)})};
    return q;
  }})};
  const first=await readAiRoom(db,{after:aiRoomReadCursor(true,null)});
  const second=await readAiRoom(db,{after:first.at(-1).seq});
  assert.deepEqual([...first,...second].map(r=>r.seq),messages.map(r=>r.seq));
});
test("retry UUID survives re-entry, is account scoped and has no plaintext body",async()=>{
  const data=new Map();
  const store={getItem:k=>data.get(k)??null,setItem:(k,v)=>data.set(k,v),removeItem:k=>data.delete(k)};
  const message={...msg,id:"10000000-0000-4000-8000-000000000001",body:"sensitive test text"};
  const digest=await aiRoomMessageDigest(message),pending={id:message.id,digest};
  saveAiRoomPending(store,"owner-a",pending);
  assert.deepEqual(loadAiRoomPending(store,"owner-a"),pending);
  assert.equal(loadAiRoomPending(store,"owner-b"),null);
  assert.ok(![...data.values()][0].includes(message.body));
  assert.notEqual(await aiRoomMessageDigest({...message,body:"different"}),digest);
  clearAiRoomPending(store,"owner-a","wrong");
  assert.deepEqual(loadAiRoomPending(store,"owner-a"),pending);
  clearAiRoomPending(store,"owner-a",message.id);
  assert.equal(loadAiRoomPending(store,"owner-a"),null);
});


test("definite DB rejection differs from an ambiguous send result",async()=>{
  const dbFor=(code,lookupError=null)=>({from:()=>({insert:()=>({select:()=>({single:async()=>({error:{code}})})}),select:()=>({eq:()=>({maybeSingle:async()=>({data:null,error:lookupError})})})})});
  await assert.rejects(postAiRoom(dbFor("23514"),msg),/message_definitively_rejected/);
  await assert.rejects(postAiRoom(dbFor("23505"),msg),/message_outcome_unconfirmed/);
  await assert.rejects(postAiRoom(dbFor("23514",{}),msg),/message_outcome_unconfirmed/);
  assert.equal(validAiRoomBody(String.fromCharCode(0)),false);
  assert.equal(validAiRoomBody(String.fromCharCode(0xd800)),false);
  assert.equal(validAiRoomBody("星🌟"),true);
});

test("channel comparison and retry digest bind non-general messages to their room",async()=>{
 const base={...msg,id:"10000000-0000-4000-8000-000000000001"};
 assert.equal(sameAiRoomMessage(base,{...base,room:"general"}),true);
 assert.equal(sameAiRoomMessage({...base,room:"sns"},{...base,room:"tickets"}),false);
 assert.equal(await aiRoomMessageDigest(base),await aiRoomMessageDigest({...base,room:"general"}));
 assert.notEqual(await aiRoomMessageDigest({...base,room:"sns"}),await aiRoomMessageDigest({...base,room:"tickets"}));
});
