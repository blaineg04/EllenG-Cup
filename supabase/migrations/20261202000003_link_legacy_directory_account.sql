-- Link by the commissioner-selected account position in the club's legacy draft.
-- A name match or arbitrary Auth user ID cannot authorize a link.
create function public.elleng_link_legacy_directory_account(p_directory_id uuid,p_golfer_index integer)
returns void
language plpgsql
security definer
set search_path=''
as $$
declare
  commissioner_id uuid := auth.uid();
  account_user uuid;
begin
  select account.user_id into account_user
  from public.elleng_player_accounts account
  join public.elleng_drafts draft on draft.id=account.draft_id
  where draft.id='elleng-cup' and draft.owner_id=commissioner_id
    and account.golfer_index=p_golfer_index;

  if account_user is null then
    raise exception 'Commissioner account selection required' using errcode='42501';
  end if;

  update public.elleng_golfer_directory directory
  set player_user_id=account_user, updated_at=now()
  where directory.id=p_directory_id and directory.owner_id=commissioner_id
    and (directory.player_user_id is null or directory.player_user_id=account_user);

  if not found then
    raise exception 'Directory entry is unavailable or already linked' using errcode='42501';
  end if;

  -- Refresh active enrollments still in setup so the existing scoring login works.
  update public.elleng_future_event_enrollments enrollment
  set participating=true
  from public.elleng_future_events event
  join public.elleng_drafts draft on draft.id='event-'||event.id::text and draft.owner_id=event.owner_id
  join public.elleng_tournaments tournament on tournament.id=draft.id and tournament.draft_id=draft.id
  where event.id=enrollment.event_id and event.owner_id=commissioner_id
    and enrollment.golfer_id=p_directory_id and enrollment.participating
    and draft.status='setup' and tournament.status='setup'
    and jsonb_array_length(coalesce(draft.state->'picks','[]'::jsonb))=0;
end;
$$;

revoke all on function public.elleng_link_legacy_directory_account(uuid,integer) from public,anon;
grant execute on function public.elleng_link_legacy_directory_account(uuid,integer) to authenticated;
