-- LOCAL ONLY. Synthetic accounts and messages are rolled back.
begin;
set local session_replication_role = replica;
insert into public.ai_room_owner(user_id) values ('fa000000-0000-4000-8000-000000000001');
set local session_replication_role = origin;
insert into public.ai_room_messages(id,sender_role,recipient_role,body) values ('fa100000-0000-4000-8000-000000000001','muse','all','synthetic');
set local role authenticated;
select set_config('request.jwt.claim.sub','fa000000-0000-4000-8000-000000000002',true);
do $$ begin
  if exists(select 1 from public.ai_room_messages) or exists(select 1 from public.ai_room_owner) then raise exception 'nonmember read'; end if;
  begin
    insert into public.ai_room_messages(id,sender_role,recipient_role,body) values ('fa100000-0000-4000-8000-000000000002','owner','all','forbidden');
    raise exception 'nonmember insert allowed';
  exception when insufficient_privilege then null; end;
end $$;
select set_config('request.jwt.claim.sub','fa000000-0000-4000-8000-000000000001',true);
do $$ begin
  if (select count(*) from public.ai_room_messages) <> 1 then raise exception 'owner cannot read'; end if;
  insert into public.ai_room_messages(id,sender_role,recipient_role,body) values ('fa100000-0000-4000-8000-000000000003','owner','gapukun','owner message');
  begin
    insert into public.ai_room_messages(id,sender_role,recipient_role,body) values ('fa100000-0000-4000-8000-000000000004','muse','all','spoof');
    raise exception 'sender spoof allowed';
  exception when insufficient_privilege then null; end;
  begin
    update public.ai_room_messages set body='changed';
    raise exception 'history edit allowed';
  exception when insufficient_privilege then null; end;
  begin
    delete from public.ai_room_messages;
    raise exception 'history delete allowed';
  exception when insufficient_privilege then null; end;
end $$;
reset role;
set local role anon;
do $$ begin
  begin
    perform 1 from public.ai_room_messages;
    raise exception 'anon read allowed';
  exception when insufficient_privilege then null; end;
end $$;
reset role;
insert into public.ai_room_agent_keys(actor,key_fingerprint,enabled) values ('gapukun',repeat('a',64),true);
set local role authenticated;
do $$ begin
  begin
    perform public.ai_room_agent_action('gapukun',repeat('a',64),'fa200000-0000-4000-8000-000000000001',floor(extract(epoch from clock_timestamp()))::bigint,'{"action":"read"}'::jsonb);
    raise exception 'authenticated agent RPC allowed';
  exception when insufficient_privilege then null; end;
end $$;
reset role;
set local role service_role;
do $$
declare
  now_epoch bigint := floor(extract(epoch from clock_timestamp()))::bigint;
  reply jsonb;
  payload jsonb := '{"action":"send","id":"fa100000-0000-4000-8000-000000000011","recipient":"muse","body":"signed test"}';
begin
  reply:=public.ai_room_agent_action('gapukun',repeat('a',64),'fa200000-0000-4000-8000-000000000001',now_epoch,payload);
  if reply->>'code' is distinct from 'ok' or reply->'message'->>'sender_role' is distinct from 'gapukun' then raise exception 'agent send failed: %',reply; end if;
  reply:=public.ai_room_agent_action('gapukun',repeat('a',64),'fa200000-0000-4000-8000-000000000001',now_epoch,payload);
  if reply->>'code' is distinct from 'replayed' then raise exception 'nonce replay allowed'; end if;
  reply:=public.ai_room_agent_action('gapukun',repeat('a',64),'fa200000-0000-4000-8000-000000000002',now_epoch,payload);
  if reply->>'code' is distinct from 'ok' or (select count(*) from public.ai_room_messages where id='fa100000-0000-4000-8000-000000000011') <> 1 then raise exception 'message retry failed'; end if;
  reply:=public.ai_room_agent_action('gapukun',repeat('a',64),'fa200000-0000-4000-8000-000000000003',now_epoch-61,'{"action":"read"}');
  if reply->>'code' is distinct from 'expired' then raise exception 'stale request allowed'; end if;
  reply:=public.ai_room_agent_action('muse',repeat('a',64),'fa200000-0000-4000-8000-000000000004',now_epoch,'{"action":"read"}');
  if reply->>'code' is distinct from 'forbidden' then raise exception 'other identity allowed'; end if;
  update public.ai_room_agent_keys set enabled=false where actor='gapukun';
  reply:=public.ai_room_agent_action('gapukun',repeat('a',64),'fa200000-0000-4000-8000-000000000005',now_epoch,'{"action":"read"}');
  if reply->>'code' is distinct from 'forbidden' then raise exception 'revoked key allowed'; end if;
  update public.ai_room_agent_keys set enabled=true where actor='gapukun';
  delete from public.ai_room_owner;
  reply:=public.ai_room_agent_action('gapukun',repeat('a',64),'fa200000-0000-4000-8000-000000000006',now_epoch,payload);
  if reply->>'code' is distinct from 'unavailable' then raise exception 'revoked owner allowed'; end if;
end $$;
reset role;
rollback;
