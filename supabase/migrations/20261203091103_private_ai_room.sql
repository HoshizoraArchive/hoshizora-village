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
-- AI access is exclusively through the separately gated server endpoint.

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

-- Independently revocable signing identities; nothing is enrolled by migration.
create table public.ai_room_agent_keys (
  actor text primary key check (actor in ('gapukun','muse','dottore')),
  key_fingerprint text not null unique check (key_fingerprint ~ '^[0-9a-f]{64}$'),
  enabled boolean not null default false
);
create table public.ai_room_agent_nonces (
  actor text not null,
  nonce uuid not null,
  expires_at timestamptz not null,
  primary key (actor, nonce)
);
create index ai_room_agent_nonces_expiry on public.ai_room_agent_nonces(expires_at);
alter table public.ai_room_agent_keys enable row level security;
alter table public.ai_room_agent_nonces enable row level security;
revoke all on public.ai_room_agent_keys, public.ai_room_agent_nonces from public, anon, authenticated;
grant all on public.ai_room_agent_keys, public.ai_room_agent_nonces to service_role;

-- The Function verifies the signature; this service-only RPC binds that exact
-- key to current DB authorization and holds the owner/key locks until commit.
-- Revocation cannot interleave between the authorization check and the action.
create function public.ai_room_agent_action(
  p_actor text, p_key_fingerprint text, p_nonce uuid, p_issued_at bigint, p_payload jsonb
) returns jsonb language plpgsql security invoker set search_path = pg_catalog, public as $$
declare
  v_now bigint;
  v_rows jsonb;
  v_saved public.ai_room_messages%rowtype;
  v_id uuid;
  v_before bigint;
  v_after bigint;
begin
  if not exists (select 1 from public.ai_room_owner where singleton for share) then
    return jsonb_build_object('code','unavailable');
  end if;
  if not exists (
    select 1 from public.ai_room_agent_keys
      where actor=p_actor and enabled and key_fingerprint=p_key_fingerprint for share
  ) then return jsonb_build_object('code','forbidden'); end if;

  v_now := floor(extract(epoch from clock_timestamp()))::bigint;
  if p_issued_at is null or p_nonce is null or p_issued_at < v_now-60 or p_issued_at > v_now+5 then
    return jsonb_build_object('code','expired');
  end if;
  if jsonb_typeof(p_payload) is distinct from 'object' then
    return jsonb_build_object('code','invalid_request');
  end if;
  delete from public.ai_room_agent_nonces where expires_at < clock_timestamp();
  insert into public.ai_room_agent_nonces(actor,nonce,expires_at)
    values (p_actor,p_nonce,to_timestamp(p_issued_at+65))
    on conflict do nothing;
  if not found then return jsonb_build_object('code','replayed'); end if;

  if p_payload->>'action'='read' then
    v_before := (p_payload->>'before')::bigint;
    v_after := (p_payload->>'after')::bigint;
    if (v_before is not null and v_after is not null) or v_before < 0 or v_after < 0 then
      return jsonb_build_object('code','invalid_request');
    end if;
    if v_after is not null then
      select coalesce(jsonb_agg(to_jsonb(m) order by m.seq),'[]'::jsonb) into v_rows
        from (select * from public.ai_room_messages where seq > v_after order by seq limit 60) m;
    else
      select coalesce(jsonb_agg(to_jsonb(m) order by m.seq desc),'[]'::jsonb) into v_rows
        from (select * from public.ai_room_messages where v_before is null or seq < v_before order by seq desc limit 60) m;
    end if;
    return jsonb_build_object('code','ok','messages',v_rows);
  elsif p_payload->>'action'='send' then
    v_id := (p_payload->>'id')::uuid;
    if v_id is null or coalesce(p_payload->>'recipient','') not in ('all','owner','gapukun','muse','dottore')
      or coalesce(char_length(p_payload->>'body'),0) not between 1 and 4000
      or btrim(p_payload->>'body')='' then
      return jsonb_build_object('code','invalid_request');
    end if;
    insert into public.ai_room_messages(id,sender_role,recipient_role,body)
      values(v_id,p_actor,p_payload->>'recipient',p_payload->>'body') on conflict (id) do nothing;
    select * into v_saved from public.ai_room_messages where id=v_id;
    if v_saved.sender_role is distinct from p_actor or v_saved.recipient_role is distinct from p_payload->>'recipient'
      or v_saved.body is distinct from p_payload->>'body' then
      return jsonb_build_object('code','message_id_conflict');
    end if;
    return jsonb_build_object('code','ok','message',to_jsonb(v_saved));
  end if;
  return jsonb_build_object('code','invalid_request');
end;
$$;
revoke all on function public.ai_room_agent_action(text,text,uuid,bigint,jsonb) from public, anon, authenticated;
grant execute on function public.ai_room_agent_action(text,text,uuid,bigint,jsonb) to service_role;
