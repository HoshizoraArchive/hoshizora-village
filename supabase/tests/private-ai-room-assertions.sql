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

insert into public.ai_room_bridge(owner_id,key_hash,enabled)
values ('fa000000-0000-4000-8000-000000000001',repeat('a',64),true);
set local role authenticated;
do $$ begin
  begin
    perform public.ai_room_bridge_action(repeat('a',64),'{"action":"read","after":0}');
    raise exception 'authenticated bridge RPC allowed';
  exception when insufficient_privilege then null; end;
  begin
    perform 1 from public.ai_room_bridge;
    raise exception 'authenticated bridge key read allowed';
  exception when insufficient_privilege then null; end;
end $$;
reset role;
set local role anon;
do $$ begin
  begin
    perform public.ai_room_bridge_action(repeat('a',64),'{"action":"read","after":0}');
    raise exception 'anon bridge RPC allowed';
  exception when insufficient_privilege then null; end;
end $$;
reset role;
set local role service_role;
do $$
declare
  reply jsonb;
  payload jsonb := '{"action":"send","id":"fa100000-0000-4000-8000-000000000011","sender":"dottore","recipient":"muse","body":"relay test"}';
begin
  reply:=public.ai_room_bridge_action(repeat('b',64),payload);
  if reply->>'code' is distinct from 'forbidden' then raise exception 'wrong key allowed'; end if;
  reply:=public.ai_room_bridge_action(repeat('a',64),payload);
  if reply->>'code' is distinct from 'ok' or reply->'message'->>'sender_role' is distinct from 'dottore' then raise exception 'bridge send failed: %',reply; end if;
  reply:=public.ai_room_bridge_action(repeat('a',64),payload);
  if reply->>'code' is distinct from 'ok' or (select count(*) from public.ai_room_messages where id='fa100000-0000-4000-8000-000000000011')<>1 then raise exception 'duplicate'; end if;
  reply:=public.ai_room_bridge_action(repeat('a',64),jsonb_set(payload,'{body}','"changed"'));
  if reply->>'code' is distinct from 'message_id_conflict' then raise exception 'edited duplicate accepted'; end if;
  reply:=public.ai_room_bridge_action(repeat('a',64),jsonb_set(payload,'{sender}','"owner"'));
  if reply->>'code' is distinct from 'invalid_request' then raise exception 'owner spoof'; end if;
  reply:=public.ai_room_bridge_action(repeat('a',64),'{"action":"read","after":0}');
  if reply->>'code' is distinct from 'ok' or jsonb_array_length(reply->'messages')<>3 then raise exception 'read failed'; end if;
  if (select count(*) from public.ai_room_messages where room='general')<>3 then raise exception 'legacy room default'; end if;
  reply:=public.ai_room_bridge_action(repeat('a',64),jsonb_set(payload,'{room}','"tickets"'));
  if reply->>'code' is distinct from 'message_id_conflict' then raise exception 'room-changing retry allowed'; end if;
  payload:=jsonb_set(jsonb_set(payload,'{id}','"fa100000-0000-4000-8000-000000000012"'),'{room}','"booth"');
  reply:=public.ai_room_bridge_action(repeat('a',64),payload);
  if reply->>'code' is distinct from 'ok' or reply->'message'->>'room' is distinct from 'booth' then raise exception 'channel send failed'; end if;
  reply:=public.ai_room_bridge_action(repeat('a',64),jsonb_set(payload,'{room}','"invalid"'));
  if reply->>'code' is distinct from 'invalid_request' then raise exception 'invalid channel accepted'; end if;
  update public.ai_room_bridge set enabled=false;
  reply:=public.ai_room_bridge_action(repeat('a',64),payload);
  if reply->>'code' is distinct from 'forbidden' then raise exception 'revoked key allowed'; end if;
  update public.ai_room_bridge set enabled=true;
  delete from public.ai_room_owner;
  reply:=public.ai_room_bridge_action(repeat('a',64),payload);
  if reply->>'code' is distinct from 'unavailable' then raise exception 'revoked owner allowed'; end if;
end $$;
reset role;
rollback;
