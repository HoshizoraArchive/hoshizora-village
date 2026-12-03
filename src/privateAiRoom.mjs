export const AI_ROOM_PATH = "/admin/ai-room";
export const AI_ROOM_ROLES = Object.freeze({
  owner: "ほしくん", gapukun: "がぷくん", muse: "みゅぜたん", dottore: "ドットーレ",
});
export const AI_ROOM_CHANNELS = Object.freeze({
  general: { name: "総合会議室", description: "雑談・全体方針・3人の意見交換" },
  sns: { name: "星空Village SNS", description: "SNS開発・運営・機能改善・独立監査" },
  tickets: { name: "星空チケット", description: "チケットサイト開発・設計・運用" },
  rpg: { name: "星空Village RPG", description: "Unityゲーム開発・世界観・企画" },
  booth: { name: "BOOTH・収益化", description: "Blender 3D商品制作・販売・収益事業｜主担当：みゅぜたん" },
});
export const validAiRoomChannel = value => typeof value === "string" && Object.hasOwn(AI_ROOM_CHANNELS,value);
export const AI_ROOM_FIELDS = "id,seq,sender_role,recipient_role,body,created_at,room";
export const AI_ROOM_PAGE_SIZE = 60;
export const AI_ROOM_BODY_LIMIT = 4000;
export function validAiRoomBody(value) {
  return typeof value === "string" && value.trim().length > 0 && !value.includes("\u0000") && !/[\uD800-\uDFFF]/u.test(value) && [...value].length <= AI_ROOM_BODY_LIMIT;
}
export function mergeAiRoomMessages(oldRows, newRows) {
  const rows = new Map(oldRows.map(row => [row.id, row]));
  for (const row of newRows) rows.set(row.id, row);
  return [...rows.values()].sort((a,b) => Number(a.seq)-Number(b.seq));
}
export function sameAiRoomMessage(a,b) {
  return !!a && a.id === b.id && a.sender_role === b.sender_role
    && a.recipient_role === b.recipient_role && a.body === b.body
    && (a.room??"general") === (b.room??"general");
}
export async function getAiRoomOwner(db, userId) {
  const { data, error } = await db.from("ai_room_owner").select("user_id").eq("user_id", userId).maybeSingle();
  if (error) throw error;
  return data?.user_id === userId;
}
export async function readAiRoom(db, { before, after, room } = {}) {
  let query = db.from("ai_room_messages").select(AI_ROOM_FIELDS);
  if (room !== undefined) {
    if(!validAiRoomChannel(room))throw new Error("invalid_room");
    query=query.eq("room",room);
  }
  if (before != null) query = query.lt("seq", before);
  if (after != null) query = query.gt("seq", after);
  const { data, error } = await query.order("seq", { ascending: after != null }).limit(AI_ROOM_PAGE_SIZE);
  if (error) throw error;
  return data ?? [];
}
export async function postAiRoom(db, message) {
  const { data, error } = await db.from("ai_room_messages").insert(message).select(AI_ROOM_FIELDS).single();
  if (!error && data) return data;
  // Lost responses and retries use the same UUID, never another insert with a new ID.
  const found = await db.from("ai_room_messages").select(AI_ROOM_FIELDS).eq("id", message.id).maybeSingle();
  if (!found.error && sameAiRoomMessage(found.data, message)) return found.data;
  if (!found.error && found.data) throw new Error("message_id_conflict");
  // A reported DB rejection of this INSERT plus successful absence lookup is
  // definite for this attempt, not proof that an earlier ambiguous attempt failed.
  if (!found.error && !found.data && ["23514","23502","22021","22P02","42501"].includes(error?.code))
    throw new Error("message_definitively_rejected");
  throw new Error("message_outcome_unconfirmed");
}

// Only opaque retry metadata is persisted, never the conversation or message body.
const PENDING_UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const aiRoomPendingKey = userId => "ai-room-pending-v1:"+userId;
export async function aiRoomMessageDigest(message) {
  const bytes=new TextEncoder().encode(JSON.stringify([message.sender_role,message.recipient_role,message.body,...((message.room??"general")==="general"?[]:[message.room])]));
  const hash=await crypto.subtle.digest("SHA-256",bytes);
  return [...new Uint8Array(hash)].map(n=>n.toString(16).padStart(2,"0")).join("");
}
export function loadAiRoomPending(storage,userId) {
  const raw=storage.getItem(aiRoomPendingKey(userId));
  if(raw===null)return null;
  const value=JSON.parse(raw);
  if(!PENDING_UUID.test(value?.id??"")||!/^[0-9a-f]{64}$/.test(value?.digest??""))throw new Error("invalid_pending");
  return {id:value.id,digest:value.digest};
}
export function saveAiRoomPending(storage,userId,pending) {
  storage.setItem(aiRoomPendingKey(userId),JSON.stringify(pending));
  const saved=loadAiRoomPending(storage,userId);
  if(saved.id!==pending.id||saved.digest!==pending.digest)throw new Error("pending_not_saved");
}
export function clearAiRoomPending(storage,userId,id) {
  const current=loadAiRoomPending(storage,userId);
  if(current?.id===id)storage.removeItem(aiRoomPendingKey(userId));
}
export async function findAiRoomMessage(db,id) {
  const {data,error}=await db.from("ai_room_messages").select(AI_ROOM_FIELDS).eq("id",id).maybeSingle();
  if(error)throw error;
  return data;
}
export function aiRoomReadCursor(loaded,cursor) {
  return loaded?(cursor??0):undefined;
}
