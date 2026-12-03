-- Run in the disposable directory test database only.
begin;

create role service_role nologin;

alter table public.elleng_drafts add column updated_at timestamptz default now(), add column tournament_name text,
  add column tournament_date date, add column status text default 'setup';
alter table public.elleng_tournaments add column draft_id text references public.elleng_drafts(id),
  add column name text, add column status text default 'setup',
  add column team_count integer not null default 2;
create table public.elleng_player_hole_scores (
  tournament_id text not null, team_index integer not null, hole integer not null,
  golfer_index integer not null, score integer not null, updated_by uuid, updated_at timestamptz,
  primary key(tournament_id,hole,team_index,golfer_index)
);
insert into public.elleng_player_hole_scores values ('elleng-cup-live',0,1,0,7,null,null);
alter table auth.users add column email text;
update auth.users set email='member@example.test' where id='22222222-2222-4222-8222-222222222222';
create table public.elleng_player_accounts(
  draft_id text not null, golfer_index integer not null, user_id uuid not null,
  email text not null, display_name text, unique(draft_id,user_id), primary key(draft_id,golfer_index)
);
create table public.elleng_captains(draft_id text not null, user_id uuid not null);
\ir ../migrations/20261202000000_current_tournament_read.sql
\ir ../migrations/20261202000001_provision_event_scoring_scope.sql
\ir ../migrations/20261202000002_sync_event_enrollment_scoring.sql
\ir ../migrations/20261202000003_link_legacy_directory_account.sql

\i :score_rpc_sql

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
  if not exists (
    select 1 from public.elleng_tournaments tournament
    join public.elleng_drafts draft on draft.id=tournament.draft_id
    where tournament.id='event-'||first_event::text
      and draft.id='event-'||first_event::text
      and tournament.name='First event' and draft.tournament_date=current_date+7
      and tournament.status='setup' and draft.status='setup'
      and draft.state->'golfers'='[]'::jsonb and draft.state->'picks'='[]'::jsonb
  ) then
    raise exception 'New event does not have an isolated empty scoring scope';
  end if;
  golfer_id := public.elleng_register_directory_golfer('Verified member','','','');
  perform public.elleng_set_future_enrollment(first_event,golfer_id,true);
  if public.elleng_current_tournament()->'players' <> '["Verified member"]'::jsonb then
    raise exception 'First roster missing its enrolled golfer';
  end if;

  second_event := public.elleng_create_future_event('Second event',current_date+14);
  if not exists (
    select 1 from public.elleng_tournaments
    where id='event-'||second_event::text and draft_id='event-'||second_event::text
  ) then
    raise exception 'Second event reused or failed to create its scoring scope';
  end if;
  -- Both creations above share a transaction timestamp in this fixture.
  update public.elleng_future_events set created_at=created_at+interval '1 second' where id=second_event;
  if public.elleng_current_tournament() is distinct from jsonb_build_object(
    'title','Second event','event_date',current_date+14,'players','[]'::jsonb,
    'scoring_id','event-'||second_event::text
  ) then
    raise exception 'New tournament should start with an empty roster';
  end if;
  insert into public.elleng_player_accounts(draft_id,golfer_index,user_id,email)
  values('elleng-cup',0,'22222222-2222-4222-8222-222222222222','member@example.test');
  perform public.elleng_set_future_enrollment(second_event,golfer_id,true);
  perform public.elleng_link_legacy_directory_account(golfer_id,0);
  perform public.elleng_set_future_enrollment(second_event,golfer_id,true);
  perform public.elleng_set_future_enrollment(second_event,golfer_id,true);
  if not exists (
    select 1 from public.elleng_player_accounts a
    join public.elleng_drafts d on d.id=a.draft_id
    where a.draft_id='event-'||second_event::text
      and a.user_id='22222222-2222-4222-8222-222222222222'
      and jsonb_array_length(d.state->'golfers')=1
      and d.state->'golfers'->a.golfer_index->>'directoryId'=golfer_id::text
  ) then
    raise exception 'Enrolled golfer has no scoring identity for this event';
  end if;
  perform public.elleng_set_future_enrollment(second_event,golfer_id,false);
  if (select state->'golfers'->0->>'participating' from public.elleng_drafts where id='event-'||second_event::text) is distinct from 'false' then
    raise exception 'Unenrolled golfer is still eligible for the draft';
  end if;
  perform public.elleng_set_future_enrollment(second_event,golfer_id,true);
  perform set_config('test.current_scoring_scope','event-'||second_event::text,true);
  update public.elleng_drafts
  set state=jsonb_set(state,'{teams}','[{"roster":[0]},{"roster":[]}]'::jsonb)
  where id='event-'||second_event::text;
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
  if not (public.elleng_save_own_score_atomic(
    current_setting('test.current_scoring_scope'),current_setting('test.current_scoring_scope'),1,4
  )->>'ok')::boolean then
    raise exception 'Existing scoring function could not save the active event score';
  end if;
  begin
    perform public.elleng_save_own_score_atomic(current_setting('test.current_scoring_scope'),'elleng-cup-live',1,5);
    raise exception 'Scoring accepted a draft from the wrong tournament';
  exception when insufficient_privilege then
    null;
  end;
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
 if (select score from public.elleng_player_hole_scores where tournament_id='elleng-cup-live') is distinct from 7 then
   raise exception 'November score changed';
 end if;
 if (select score from public.elleng_player_hole_scores where tournament_id=current_setting('test.current_scoring_scope')) is distinct from 4 then
   raise exception 'Current score was not saved in its own tournament';
 end if;
 if has_function_privilege('anon','public.elleng_current_tournament()','execute') then
   raise exception 'Anonymous access is enabled';
 end if;
end
$$;

rollback;
