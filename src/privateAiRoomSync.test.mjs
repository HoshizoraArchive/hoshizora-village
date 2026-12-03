import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp,mkdir,writeFile,readFile,readdir,rm,symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { parseRoomNote,syncRoom,createRoomRequest,ROOM_ENDPOINT } from '../scripts/private-ai-room-sync.mjs';

async function fixture(t){
 const root=await mkdtemp(path.join(tmpdir(),'private-room-sync-'));
 t.after(()=>rm(root,{recursive:true,force:true}));
 const notes=path.join(root,'notes'),state=path.join(root,'state');
 await mkdir(notes,{mode:0o700});
 const rows=[],requests=[];
 const request=async msg=>{
  requests.push(msg);
  if(msg.action==='read')return {messages:rows.filter(r=>r.seq>msg.after).slice(0,60)};
  const old=rows.find(r=>r.id===msg.id);
  if(old){assert.equal(old.body,msg.body);return {message:old};}
  const row={id:msg.id,seq:rows.length+1,sender_role:msg.sender,recipient_role:msg.recipient,body:msg.body,...(msg.room?{room:msg.room}:{}),created_at:'2026-12-03T00:00:00Z'};
  rows.push(row);return {message:row};
 };
 return {notes,state,rows,requests,request};
}
const note=(sender,recipient,body)=>'sender: '+sender+'\nrecipient: '+recipient+'\n\n'+body+'\n';
test('only dedicated explicit notes are sent, all three sender labels work, owner history returns to Vault',async t=>{
 const f=await fixture(t),ids=[];
 for(const actor of ['gapukun','muse','dottore']){
  const id=randomUUID();ids.push(id);
  await writeFile(path.join(f.notes,'AI共同会議室_発言_'+id+'.md'),note(actor,'all','test '+actor));
 }
 await writeFile(path.join(f.notes,'ordinary-private-note.md'),'must not leave this directory');
 const ownerId=randomUUID();f.rows.push({id:ownerId,seq:1,sender_role:'owner',recipient_role:'all',body:'owner test',created_at:'2026-12-03T00:00:00Z'});
 const result=await syncRoom(f);
 assert.equal(result.sent,3);assert.equal(result.received,4);assert.equal(result.conflicts,0);
 assert.equal((await readdir(f.notes)).filter(n=>n.startsWith('AI共同会議室_履歴_')).length,4);
 assert.match(await readFile(path.join(f.notes,'AI共同会議室_履歴_000000000001_'+ownerId+'.md'),'utf8'),/owner test/);
 assert.deepEqual(await syncRoom(f),{sent:0,received:0,conflicts:0,after:4});
 assert.equal(f.requests.filter(r=>r.action==='send').length,3);
 assert.ok(!JSON.stringify(f.requests).includes('must not leave'));
});
test('wrong sender, symlink, edited UUID and ambiguous committed send are safe',async t=>{
 const f=await fixture(t),id=randomUUID();
 const file=path.join(f.notes,'AI共同会議室_発言_'+id+'.md');
 await writeFile(file,note('muse','all','first'));
 await writeFile(path.join(f.notes,'AI共同会議室_発言_'+randomUUID()+'.md'),note('owner','all','fake'));
 await symlink(file,path.join(f.notes,'AI共同会議室_発言_'+randomUUID()+'.md'));
 let lost=true;
 await assert.rejects(syncRoom({...f,request:async msg=>{
  const result=await f.request(msg);
  if(msg.action==='send'&&lost){lost=false;throw Error('LOST_RESPONSE');}
  return result;
 }}),/LOST_RESPONSE/);
 assert.equal(f.rows.length,1);
 assert.deepEqual(await syncRoom(f),{sent:1,received:1,conflicts:2,after:1});
 await writeFile(file,note('muse','all','edited'));
 assert.deepEqual(await syncRoom(f),{sent:0,received:0,conflicts:3,after:1});
 assert.equal(f.rows.length,1);
});
test('cursor drains 61 messages and stops on conflicting mirror instead of losing data',async t=>{
 const f=await fixture(t);
 for(let i=1;i<=61;i++)f.rows.push({id:randomUUID(),seq:i,sender_role:'owner',recipient_role:'all',body:'message '+i,created_at:'2026-12-03T00:00:00Z'});
 const bad=path.join(f.notes,'AI共同会議室_履歴_000000000002_'+f.rows[1].id+'.md');
 await writeFile(bad,'conflict');
 await assert.rejects(syncRoom(f),/EXISTING_FILE_CONFLICT/);
 assert.equal(JSON.parse(await readFile(path.join(f.state,'cursor.json'),'utf8')).after,1);
 await rm(bad);
 assert.deepEqual(await syncRoom(f),{sent:0,received:60,conflicts:0,after:61});
});
test('fixed origin, no redirects, input rejects owner and oversized payload',async()=>{
 const key='a'.repeat(43);
 const request=createRoomRequest(key,async(url,options)=>{
  assert.equal(url,ROOM_ENDPOINT);assert.equal(options.redirect,'error');assert.equal(options.headers.authorization,'Bearer '+key);
  return new Response('{"messages":[]}');
 });
 assert.deepEqual(await request({action:'read',after:0}),{messages:[]});
 assert.throws(()=>parseRoomNote('AI共同会議室_発言_'+randomUUID()+'.md',note('owner','all','fake')));
 assert.throws(()=>parseRoomNote('AI共同会議室_発言_'+randomUUID()+'.md',note('muse','all','星'.repeat(4001))));
});

test('project notes preserve channel; legacy general notes preserve receipt format',async t=>{
 const f=await fixture(t),id=randomUUID(),name='AI共同会議室_発言_'+id+'.md';
 const content='sender: muse\nrecipient: all\nroom: booth\n\nBlender test\n';
 await writeFile(path.join(f.notes,name),content);
 assert.equal(parseRoomNote(name,content).room,'booth');
 assert.equal(parseRoomNote(name,note('muse','all','legacy')).room,undefined);
 assert.throws(()=>parseRoomNote(name,content.replace('room: booth','room: invalid')));
 await syncRoom(f);
 const history=await readFile(path.join(f.notes,'AI共同会議室_履歴_000000000001_'+id+'.md'),'utf8');
 assert.match(history,/\nroom: booth\n\nBlender test/);
 assert.equal(f.rows[0].room,'booth');
 assert.deepEqual(await syncRoom(f),{sent:0,received:0,conflicts:0,after:1});
});
