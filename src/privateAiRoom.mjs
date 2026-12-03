export const AI_ROOM_PATH = "/admin/ai-room";
export const AI_ROOM_ROLES = Object.freeze({
  owner: "ほしくん", gapukun: "がぷくん", muse: "みゅぜたん", dottore: "ドットーレ",
});
export const AI_ROOM_FIELDS = "id,seq,sender_role,recipient_role,body,created_at";
export const AI_ROOM_PAGE_SIZE = 60;
export const AI_ROOM_BODY_LIMIT = 4000;
export function validAiRoomBody(value) {
  return typeof value === "string" && value.trim().length > 0 && [...value].length <= AI_ROOM_BODY_LIMIT;
}
export function mergeAiRoomMessages(oldRows, newRows) {
  const rows = new Map(oldRows.map(row => [row.id, row]));
  for (const row of newRows) rows.set(row.id, row);
  return [...rows.values()].sort((a,b) => Number(a.seq)-Number(b.seq));
}
export function sameAiRoomMessage(a,b) {
  return !!a && a.id === b.id && a.sender_role === b.sender_role
    && a.recipient_role === b.recipient_role && a.body === b.body;
}
export async function getAiRoomOwner(db, userId) {
  const { data, error } = await db.from("ai_room_owner").select("user_id").eq("user_id", userId).maybeSingle();
  if (error) throw error;
  return data?.user_id === userId;
}
export async function readAiRoom(db, { before, after } = {}) {
  let query = db.from("ai_room_messages").select(AI_ROOM_FIELDS);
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
  throw new Error(found.data ? "message_id_conflict" : "message_outcome_unconfirmed");
}
