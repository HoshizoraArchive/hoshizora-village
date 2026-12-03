-- Private operations room, never an SNS DM. No members are automatically enrolled.
create table public.ai_room_owner (
  singleton boolean primary key default true check (singleton),
  user_id uuid not null unique references auth.users(id) on delete cascade
);

create table public.ai_room_messages (
  id uuid primary key,
  seq bigint generated always as identity unique,
  sender_role text not null check (sender_role in ('owner','gapukun','muse','dottore')),
  recipient_role text not null default 'all' check (recipient_role in ('all','owner','gapukun','muse','dottore')),
  body text not null check (char_length(body) between 1 and 4000 and btrim(body) <> ''),
  created_at timestamptz not null default clock_timestamp()
);

revoke all on sequence public.ai_room_messages_seq_seq from public, anon, authenticated;
grant usage, select on sequence public.ai_room_messages_seq_seq to service_role;

alter table public.ai_room_owner enable row level security;
alter table public.ai_room_messages enable row level security;
revoke all on public.ai_room_owner, public.ai_room_messages from public, anon, authenticated;
grant select on public.ai_room_owner to authenticated;
grant select on public.ai_room_messages to authenticated;
grant insert (id, sender_role, recipient_role, body) on public.ai_room_messages to authenticated;
grant all on public.ai_room_owner, public.ai_room_messages to service_role;

create policy ai_room_owner_self on public.ai_room_owner
  for select to authenticated using (user_id = (select auth.uid()));
create policy ai_room_read_owner on public.ai_room_messages
  for select to authenticated using (
    exists (select 1 from public.ai_room_owner where user_id = (select auth.uid()))
  );
create policy ai_room_post_owner on public.ai_room_messages
  for insert to authenticated with check (
    sender_role = 'owner' and exists (
      select 1 from public.ai_room_owner where user_id = (select auth.uid())
    )
  );
-- No UPDATE/DELETE policies; participants cannot rewrite history.
-- AI messages are imported by the single trusted local Vault bridge.

-- Serialise writes before allocating identity values. A cursor must not skip
-- an earlier sequence whose transaction commits after a later one.
create function public.ai_room_serialize_insert()
returns trigger language plpgsql set search_path = pg_catalog as $$
begin
  if current_user = 'authenticated' and not exists (
    select 1 from public.ai_room_owner where user_id = (select auth.uid())
  ) then raise insufficient_privilege using message = 'room access denied'; end if;
  perform pg_catalog.pg_advisory_xact_lock(1086523103, 1203);
  return null;
end;
$$;
revoke all on function public.ai_room_serialize_insert() from public, anon, authenticated;
create trigger ai_room_serialize_insert before insert on public.ai_room_messages
for each statement execute function public.ai_room_serialize_insert();


-- One room-only relay credential. No per-AI credentials or conversation identities.
-- The digest is not accepted as a public credential. Only the server can invoke this RPC.
create table public.ai_room_bridge (
  singleton boolean primary key default true check (singleton),
  owner_id uuid not null references public.ai_room_owner(user_id) on delete cascade,
  key_hash text not null check (key_hash ~ '^[0-9a-f]{64}$'),
  enabled boolean not null default false
);
alter table public.ai_room_bridge enable row level security;
revoke all on public.ai_room_bridge from public, anon, authenticated;
grant all on public.ai_room_bridge to service_role;

create function public.ai_room_bridge_action(p_key_hash text,p_payload jsonb)
returns jsonb language plpgsql security invoker set search_path = pg_catalog, public as $$
declare
  v_owner uuid;
  v_rows jsonb;
  v_saved public.ai_room_messages%rowtype;
  v_id uuid;
  v_after bigint;
  v_actor text;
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
    if v_id is null or coalesce(v_actor,'') not in ('gapukun','muse','dottore')
      or coalesce(p_payload->>'recipient','') not in ('all','owner','gapukun','muse','dottore')
      or coalesce(char_length(p_payload->>'body'),0) not between 1 and 4000
      or btrim(p_payload->>'body')='' then
      return jsonb_build_object('code','invalid_request');
    end if;
    insert into public.ai_room_messages(id,sender_role,recipient_role,body)
      values(v_id,v_actor,p_payload->>'recipient',p_payload->>'body') on conflict(id) do nothing;
    select * into v_saved from public.ai_room_messages where id=v_id;
    if v_saved.sender_role is distinct from v_actor or v_saved.recipient_role is distinct from p_payload->>'recipient'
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
