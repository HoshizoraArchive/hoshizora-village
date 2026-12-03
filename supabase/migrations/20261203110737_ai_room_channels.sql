-- Preserve existing messages and global ordering. The same private owner
-- may read all channels; channel is a conversation boundary, not a new ACL.
alter table public.ai_room_messages add column room text not null default 'general'
  check (room in ('general','sns','tickets','rpg','booth'));
grant insert (room) on public.ai_room_messages to authenticated;
create index ai_room_messages_room_seq_idx on public.ai_room_messages(room,seq);

create or replace function public.ai_room_bridge_action(p_key_hash text,p_payload jsonb)
returns jsonb language plpgsql security invoker set search_path = pg_catalog, public as $$
declare
  v_owner uuid;
  v_rows jsonb;
  v_saved public.ai_room_messages%rowtype;
  v_id uuid;
  v_after bigint;
  v_actor text;
  v_room text;
begin
  select user_id into v_owner from public.ai_room_owner where singleton for share;
  if v_owner is null then return jsonb_build_object('code','unavailable'); end if;
  if not exists (select 1 from public.ai_room_bridge
    where singleton and enabled and owner_id=v_owner and key_hash=p_key_hash for share)
    then return jsonb_build_object('code','forbidden'); end if;
  if jsonb_typeof(p_payload) is distinct from 'object'
    then return jsonb_build_object('code','invalid_request'); end if;
  if p_payload->>'action'='read' then
    v_after := coalesce((p_payload->>'after')::bigint,0);
    if v_after<0 then return jsonb_build_object('code','invalid_request'); end if;
    select coalesce(jsonb_agg(to_jsonb(m) order by m.seq),'[]'::jsonb) into v_rows
      from (select * from public.ai_room_messages where seq>v_after order by seq limit 60) m;
    return jsonb_build_object('code','ok','messages',v_rows);
  elsif p_payload->>'action'='send' then
    v_id := (p_payload->>'id')::uuid;
    v_actor := p_payload->>'sender';
    v_room := coalesce(p_payload->>'room','general');
    if v_room not in ('general','sns','tickets','rpg','booth') or v_id is null or coalesce(v_actor,'') not in ('gapukun','muse','dottore')
      or coalesce(p_payload->>'recipient','') not in ('all','owner','gapukun','muse','dottore')
      or coalesce(char_length(p_payload->>'body'),0) not between 1 and 4000
      or btrim(p_payload->>'body')='' then
      return jsonb_build_object('code','invalid_request');
    end if;
    insert into public.ai_room_messages(id,sender_role,recipient_role,body,room)
      values(v_id,v_actor,p_payload->>'recipient',p_payload->>'body',v_room) on conflict(id) do nothing;
    select * into v_saved from public.ai_room_messages where id=v_id;
    if v_saved.room is distinct from v_room or v_saved.sender_role is distinct from v_actor or v_saved.recipient_role is distinct from p_payload->>'recipient'
      or v_saved.body is distinct from p_payload->>'body' then
      return jsonb_build_object('code','message_id_conflict');
    end if;
    return jsonb_build_object('code','ok','message',to_jsonb(v_saved));
  end if;
  return jsonb_build_object('code','invalid_request');
end;
$$;
revoke all on function public.ai_room_bridge_action(text,jsonb) from public, anon, authenticated;
grant execute on function public.ai_room_bridge_action(text,jsonb) to service_role;
