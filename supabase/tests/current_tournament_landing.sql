-- Run in the disposable directory test database only.
begin;

create table public.elleng_player_accounts(draft_id text not null, user_id uuid not null);
create table public.elleng_captains(draft_id text not null, user_id uuid not null);
\ir ../migrations/20261202000000_current_tournament_read.sql

select set_config('request.jwt.claim.sub','11111111-1111-4111-8111-111111111111',true);

do $$
declare
  first_event uuid;
  second_event uuid;
  golfer_id uuid;
  historical_state jsonb;
begin
  select state into historical_state from public.elleng_tournaments where id='elleng-cup-live';
  if public.elleng_current_tournament() is not null then
    raise exception 'No tournament should be active before creation';
  end if;
  first_event := public.elleng_create_future_event('First event',current_date+7);
  golfer_id := public.elleng_register_directory_golfer('Verified member','','','');
  perform public.elleng_set_future_enrollment(first_event,golfer_id,true);
  if public.elleng_current_tournament()->'players' <> '["Verified member"]'::jsonb then
    raise exception 'First roster missing its enrolled golfer';
  end if;

  second_event := public.elleng_create_future_event('Second event',current_date+14);
  -- Both creations above share a transaction timestamp in this fixture.
  update public.elleng_future_events set created_at=created_at+interval '1 second' where id=second_event;
  if public.elleng_current_tournament() is distinct from jsonb_build_object(
    'title','Second event','event_date',current_date+14,'players','[]'::jsonb
  ) then
    raise exception 'New tournament should start with an empty roster';
  end if;
  perform public.elleng_set_future_enrollment(second_event,golfer_id,true);
  update public.elleng_golfer_directory
     set player_user_id='22222222-2222-4222-8222-222222222222'
   where id=golfer_id;
  if (select state from public.elleng_tournaments where id='elleng-cup-live') is distinct from historical_state then
    raise exception 'Historical tournament changed';
  end if;
end
$$;

set local role authenticated;
select set_config('request.jwt.claim.sub','22222222-2222-4222-8222-222222222222',true);
do $$
begin
  if public.elleng_current_tournament()->'players' is distinct from '["Verified member"]'::jsonb then
    raise exception 'Linked golfer cannot see active roster';
  end if;
end
$$;

select set_config('request.jwt.claim.sub','33333333-3333-4333-8333-333333333333',true);
do $$
begin
  if public.elleng_current_tournament() is not null then
    raise exception 'Unrelated authenticated account can view roster';
  end if;
end
$$;

reset role;
do $$
begin
 if has_function_privilege('anon','public.elleng_current_tournament()','execute') then
   raise exception 'Anonymous access is enabled';
 end if;
end
$$;

rollback;
