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
