-- Enrollment writes use the existing commissioner-only RPC.
create function public.elleng_sync_event_enrollment_scoring()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  scope_id text := 'event-' || new.event_id::text;
  golfer record;
  draft_state jsonb;
  draft_status text;
  event_status text;
  roster jsonb;
  slot integer;
  login_email text;
begin
  select directory.* into golfer
  from public.elleng_golfer_directory directory
  join public.elleng_future_events event on event.owner_id=directory.owner_id
  where event.id=new.event_id and directory.id=new.golfer_id;

  if not found then
    raise exception 'Golfer is outside this event directory' using errcode='42501';
  end if;

  select draft.state, draft.status, tournament.status into draft_state, draft_status, event_status
  from public.elleng_drafts draft
  join public.elleng_tournaments tournament on tournament.draft_id=draft.id and tournament.id=scope_id
  where draft.id=scope_id and draft.owner_id=golfer.owner_id
  for update of draft;

  -- Events created before scoring scopes were provisioned retain their enrollment-only behavior.
  if not found then return new; end if;

  if draft_status is distinct from 'setup' or event_status is distinct from 'setup'
     or jsonb_array_length(coalesce(draft_state->'picks','[]'::jsonb)) <> 0 then
    raise exception 'Enrollment is locked once tournament play or the draft begins';
  end if;

  roster := draft_state->'golfers';
  select (ordinality-1)::integer into slot
  from jsonb_array_elements(roster) with ordinality
  where value->>'directoryId'=new.golfer_id::text;

  if slot is null then
    if not new.participating then return new; end if;
    slot := jsonb_array_length(roster);
    roster := roster || jsonb_build_array(jsonb_build_object(
      'directoryId',new.golfer_id,'name',golfer.name,'band',golfer.band,'hcp',golfer.handicap,
      'photo_url',golfer.photo_url,'self_ranked',golfer.band<>'','participating',true,'team',null
    ));
  else
    if not new.participating and roster->slot->>'team' is not null then
      raise exception 'Remove the golfer from their team before changing enrollment';
    end if;
    roster := jsonb_set(roster,array[slot::text,'participating'],to_jsonb(new.participating));
  end if;

  if new.participating and golfer.player_user_id is not null then
    select email into login_email from auth.users where id=golfer.player_user_id;
    if login_email is not null then
      insert into public.elleng_player_accounts(draft_id,golfer_index,user_id,email,display_name)
      values(scope_id,slot,golfer.player_user_id,login_email,golfer.name)
      on conflict(draft_id,golfer_index) do update set email=excluded.email
      where elleng_player_accounts.user_id=excluded.user_id;
      if not found then
        raise exception 'The event golfer is already linked to a different login';
      end if;
    end if;
  end if;

  update public.elleng_drafts
  set state=jsonb_set(draft_state,'{golfers}',roster), updated_at=now()
  where id=scope_id and state->'golfers' is distinct from roster;
  return new;
end;
$$;

revoke all on function public.elleng_sync_event_enrollment_scoring() from public, anon, authenticated;

create trigger elleng_sync_event_enrollment_scoring
after insert or update of participating on public.elleng_future_event_enrollments
for each row execute function public.elleng_sync_event_enrollment_scoring();
