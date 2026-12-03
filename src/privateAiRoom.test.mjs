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
