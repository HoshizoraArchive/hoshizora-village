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
  perform pg_catalog.pg_advisory_xact_lock(1086523103, 1203);
  return null;
end;
$$;
revoke all on function public.ai_room_serialize_insert() from public, anon, authenticated;
create trigger ai_room_serialize_insert before insert on public.ai_room_messages
for each statement execute function public.ai_room_serialize_insert();
