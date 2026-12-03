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
rollback;
