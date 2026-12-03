-- Disposable database only. Mirror the production event provisioning contract.
begin;
alter table public.elleng_drafts add column tournament_name text, add column tournament_date date,
  add column status text default 'setup';
alter table public.elleng_tournaments add column draft_id text references public.elleng_drafts(id),
  add column name text, add column status text default 'setup';
create table public.elleng_player_accounts(draft_id text,user_id uuid);
create table public.elleng_captains(draft_id text,user_id uuid);
create table public.lifecycle_fixture_scores(tournament_id text, hole integer, score integer);
-- Provision a separate scoring scope in the same transaction as event creation.
-- Runs with the privileges of the existing commissioner-only create-event RPC.
create function public.elleng_provision_event_scoring_scope()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  scope_id text := 'event-' || new.id::text;
begin
  insert into public.elleng_drafts (id, owner_id, tournament_name, tournament_date, status, state)
  values (
    scope_id, new.owner_id, new.title, new.event_date, 'setup',
    jsonb_build_object('golfers', '[]'::jsonb, 'teams', '[]'::jsonb, 'picks', '[]'::jsonb)
  );

  insert into public.elleng_tournaments (id, draft_id, name, status)
  values (scope_id, scope_id, new.title, 'setup');

  return new;
end;
$$;

revoke all on function public.elleng_provision_event_scoring_scope() from public, anon, authenticated;

create trigger elleng_provision_event_scoring_scope
after insert on public.elleng_future_events
for each row execute function public.elleng_provision_event_scoring_scope();

\ir ../migrations/20261203000000_hide_completed_current_event.sql
\ir ../migrations/20261203000001_completed_event_history.sql
select set_config('request.jwt.claim.sub','11111111-1111-4111-8111-111111111111',true);
do $$
declare
  first_id uuid;
  second_id uuid;
  next_id uuid;
  player_id uuid;
  history_before jsonb;
begin
  if public.elleng_current_tournament() is not null then
    raise exception 'Legacy tournament must not be current';
  end if;
  first_id:=public.elleng_create_future_event('Earlier setup event',current_date);
  second_id:=public.elleng_create_future_event('Scored event',current_date);
  update public.elleng_future_events set created_at=created_at+interval '1 second' where id=second_id;
  player_id:=public.elleng_register_directory_golfer('Sample Polygon','','','');
  perform public.elleng_set_future_enrollment(second_id,player_id,true);
  update public.elleng_tournaments set status='live' where id='event-'||second_id;
  insert into public.lifecycle_fixture_scores values('event-'||second_id,1,4);
  select to_jsonb(draft_row) into history_before from public.elleng_drafts draft_row where id='event-'||second_id;
  if public.elleng_current_tournament()->>'scoring_id' is distinct from 'event-'||second_id then
    raise exception 'Scored event must be current';
  end if;
  update public.elleng_tournaments set status='complete' where id='event-'||second_id;
  if public.elleng_current_tournament() is not null then
    raise exception 'A completed event or an earlier setup event appeared as current';
  end if;
  next_id:=public.elleng_create_future_event('Next event',current_date+7);
  update public.elleng_future_events set created_at=created_at+interval '2 seconds' where id=next_id;
  if public.elleng_current_tournament()->>'scoring_id' is distinct from 'event-'||next_id
     or public.elleng_current_tournament()->'players' is distinct from '[]'::jsonb
     or exists(select 1 from public.lifecycle_fixture_scores where tournament_id='event-'||next_id) then
    raise exception 'Next event must start with a new ID and an empty roster and scoreboard';
  end if;
  if not exists(select 1 from public.elleng_completed_tournaments() h where h.tournament_id='event-'||second_id)
     or exists(select 1 from public.elleng_completed_tournaments() h where h.tournament_id='event-'||next_id) then
    raise exception 'History must retain the completed event after the next event opens';
  end if;
  if (select to_jsonb(draft_row) from public.elleng_drafts draft_row where id='event-'||second_id) is distinct from history_before
     or (select score from public.lifecycle_fixture_scores where tournament_id='event-'||second_id and hole=1) is distinct from 4 then
    raise exception 'Completed draft or score was changed';
  end if;
end
$$;
select set_config('request.jwt.claim.sub','99999999-9999-4999-8999-999999999999',true);
do $$
begin
  if exists(select 1 from public.elleng_completed_tournaments()) then
    raise exception 'Unrelated authenticated accounts can see completed events';
  end if;
end
$$;
rollback;
