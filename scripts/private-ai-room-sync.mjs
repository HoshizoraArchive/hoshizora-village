#!/usr/bin/env node
// Data-only bridge. No LLM, no new model/scheduler calls, no commands from notes.
// Only explicitly named AI room notes; never scan other Vault content.
import { createHash, randomUUID } from 'node:crypto';
import { constants, promises as fs } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { validAiRoomBody, AI_ROOM_ROLES, validAiRoomChannel } from '../src/privateAiRoom.mjs';

export const ROOM_ENDPOINT='https://hoshizora-village.netlify.app/api/private-ai-room';
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const OUTBOX=/^AI共同会議室_発言_([0-9a-f-]{36})\.md$/u;
const ACTORS=new Set(['gapukun','muse','dottore']);
const validRecipient=r=>r==='all'||Object.hasOwn(AI_ROOM_ROLES,r);
const sha=s=>createHash('sha256').update(s).digest('hex');
const safeError=e=>typeof e?.message==='string'&&/^[A-Z_0-9: -]{1,100}$/.test(e.message)?e.message:'ROOM_SYNC_FAILED';
const fail=code=>{throw Error(code);};

async function safeRead(file,maxBytes=20000,privateFile=false){
 const f=await fs.open(file,constants.O_RDONLY|constants.O_NOFOLLOW);
 try{
  const before=await f.stat();
  if(!before.isFile()||before.nlink!==1||before.size>maxBytes||before.size<=0||
    (privateFile&&((before.mode&0o077)!==0||(process.getuid&&before.uid!==process.getuid()))))fail('UNSAFE_FILE');
  const bytes=Buffer.alloc(maxBytes+1);const {bytesRead}=await f.read(bytes,0,bytes.length,0);
  const after=await f.stat();
  const current=await fs.lstat(file);
  if(bytesRead!==before.size||after.size!==before.size||after.mtimeMs!==before.mtimeMs||
    current.ino!==before.ino||current.dev!==before.dev||current.mtimeMs!==before.mtimeMs)fail('FILE_CHANGED');
  return new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(0,bytesRead));
 }finally{await f.close();}
}
async function atomicWrite(file,content){
 const tmp=file+'.'+randomUUID()+'.tmp';
 const fd=await fs.open(tmp,'wx',0o600);
 try{await fd.writeFile(content,'utf8');await fd.sync();}finally{await fd.close();}
 try{await fs.rename(tmp,file);}catch(e){await fs.rm(tmp,{force:true});throw e;}
}
async function createOnce(file,content){
 // link publishes a complete new file without overwriting an existing receipt.
 const tmp=file+'.'+randomUUID()+'.tmp';
 const fd=await fs.open(tmp,'wx',0o600);
 try{await fd.writeFile(content,'utf8');await fd.sync();}finally{await fd.close();}
 try{
  await fs.link(tmp,file);
 }catch(e){
  if(e.code!=='EEXIST')throw e;
  if(await safeRead(file,40000)!==content)fail('EXISTING_FILE_CONFLICT');
 }finally{await fs.rm(tmp,{force:true});}
}
async function ensureDir(dir,privateDir=false){
 const s=await fs.lstat(dir);
 if(!s.isDirectory()||s.isSymbolicLink()||(privateDir&&(s.mode&0o077)))fail('UNSAFE_DIRECTORY');
}
export function parseRoomNote(name,text){
 const m=OUTBOX.exec(name);
 if(!m||!UUID.test(m[1]))fail('INVALID_NOTE_NAME');
 const normalized=text.replace(/\r\n/g,'\n');
 const match=/^sender: (gapukun|muse|dottore)\nrecipient: (all|owner|gapukun|muse|dottore)\n(?:room: (general|sns|tickets|rpg|booth)\n)?\n([\s\S]+)$/u.exec(normalized);
 if(!match||!validAiRoomBody(match[4].trim()))fail('INVALID_NOTE_FORMAT');
 return {action:'send',id:m[1],sender:match[1],recipient:match[2],body:match[4].trim(),...(match[3]&&match[3]!=="general"?{room:match[3]}:{})};
}
function validRow(r){
 return r&&validAiRoomChannel(r.room??"general")&&UUID.test(r.id)&&Number.isSafeInteger(r.seq)&&r.seq>0&&Object.hasOwn(AI_ROOM_ROLES,r.sender_role)&&
  validRecipient(r.recipient_role)&&validAiRoomBody(r.body)&&typeof r.created_at==='string'&&
  /^\d{4}-\d{2}-\d{2}T[0-9:.]+(?:Z|[+-]\d{2}(?::?\d{2})?)$/.test(r.created_at);
}
function mirrorText(row){
 return '# AI共同会議室\n\nmessage-id: '+row.id+'\nsequence: '+row.seq+'\nsender: '+row.sender_role+
  '\nrecipient: '+row.recipient_role+'\ncreated-at: '+row.created_at+((row.room??'general')==='general'?'':'\nroom: '+row.room)+'\n\n'+row.body+'\n';
}
async function safeState(state){
 try{
  const value=JSON.parse(await safeRead(path.join(state,'cursor.json'),1024,true));
  if(!Number.isSafeInteger(value.after)||value.after<0)fail('INVALID_CURSOR');
  return value.after;
 }catch(e){if(e.code==='ENOENT')return 0;throw e;}
}
async function lock(state,fn){
 const file=path.join(state,'sync.lock');
 let fd;
 try{fd=await fs.open(file,'wx',0o600);}catch(e){
  if(e.code!=='EEXIST')throw e;
  // Never interrupt a live run. A stale lock is repaired explicitly by the owner.
  fail('SYNC_LOCKED');
 }
 try{await fd.writeFile(String(process.pid));await fd.close();return await fn();}
 finally{await fd.close().catch(()=>{});await fs.rm(file,{force:true});}
}
export async function syncRoom({notes,state,request}){
 await ensureDir(notes);await fs.mkdir(state,{recursive:true,mode:0o700});await ensureDir(state,true);
 const receipts=path.join(state,'sent');await fs.mkdir(receipts,{mode:0o700,recursive:true});await ensureDir(receipts,true);
 return lock(state,async()=>{
  let sent=0,received=0,conflicts=0,after=await safeState(state);
  // Limit each pass; no automatic AI responses, and retries use the same message UUID.
  const files=(await fs.readdir(notes)).filter(n=>OUTBOX.test(n)).sort();
  if(files.length>10000)fail('OUTBOX_LIMIT');
  for(const file of files){
   if(sent>=20)break;
   let msg;
   try{msg=parseRoomNote(file,await safeRead(path.join(notes,file)));}catch(e){conflicts++;continue;}
   const receipt=path.join(receipts,msg.id+'.json'),digest=sha(JSON.stringify(msg));
   try{
    const previous=JSON.parse(await safeRead(receipt,1024,true));
    if(previous.digest!==digest)conflicts++;
    continue;
   }catch(e){if(e.code!=='ENOENT')throw e;}
   let result;
   try{result=await request(msg);}catch(e){
    if(e?.message==='ROOM_HTTP_409'){conflicts++;continue;}
    throw e;
   }
   if(!validRow(result?.message)||result.message.id!==msg.id||result.message.sender_role!==msg.sender||
     result.message.recipient_role!==msg.recipient||result.message.body!==msg.body||(result.message.room??"general")!==(msg.room??"general"))fail('UNCONFIRMED_SEND');
   await createOnce(receipt,JSON.stringify({digest,id:msg.id})+'\n');sent++;
  }
  for(let page=0;page<10;page++){
   const result=await request({action:'read',after});
   if(!Array.isArray(result?.messages)||result.messages.length>60)fail('INVALID_HISTORY');
   for(const row of result.messages){
    if(!validRow(row)||row.seq<=after)fail('INVALID_HISTORY_ROW');
    await createOnce(path.join(notes,'AI共同会議室_履歴_'+String(row.seq).padStart(12,'0')+'_'+row.id+'.md'),mirrorText(row));
    // Advance only after durable mirror. Repeating the same file is harmless.
    after=row.seq;received++;
    await atomicWrite(path.join(state,'cursor.json'),JSON.stringify({after})+'\n');
   }
   if(result.messages.length<60)break;
  }
  return {sent,received,conflicts,after};
 });
}
export function createRoomRequest(key,fetcher=fetch){
 if(!/^[A-Za-z0-9_-]{43}$/.test(key))fail('INVALID_ROOM_KEY');
 return async payload=>{
  const response=await fetcher(ROOM_ENDPOINT,{method:'POST',redirect:'error',cache:'no-store',
   signal:AbortSignal.timeout(12000),headers:{'content-type':'application/json',authorization:'Bearer '+key},body:JSON.stringify(payload)});
  if(!response.ok)fail('ROOM_HTTP_'+response.status);
  const body=await response.text();
  if(Buffer.byteLength(body)>1200000)fail('ROOM_RESPONSE_LIMIT');
  return JSON.parse(body);
 };
}
async function main(){
 const state=path.join(homedir(),'.local/share/hoshizora-ai-room');
 const notes=path.join(homedir(),'Library/Application Support/GapukunMemory/vault/notes');
 await ensureDir(state,true);
 const key=(await safeRead(path.join(state,'room.key'),128,true)).trim();
 const status=await syncRoom({notes,state,request:createRoomRequest(key)});
 console.log(JSON.stringify(status));
}
if(process.argv[1]&&pathToFileURL(path.resolve(process.argv[1])).href===import.meta.url){
 main().catch(e=>{console.error(safeError(e));process.exitCode=1;});
}
