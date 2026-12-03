-- Lists completed EllenG Cup events on the same club membership boundary as Current Tournament.
create function public.elleng_completed_tournaments()
returns table(tournament_id text, draft_id text, name text, event_date date)
language sql stable security definer set search_path=''
as $$
  select event.id,event.draft_id,event.name,coalesce(event_draft.tournament_date,registration.event_date)
  from public.elleng_drafts club
  join public.elleng_drafts event_draft on event_draft.owner_id=club.owner_id
  join public.elleng_tournaments event on event.draft_id=event_draft.id
  left join public.elleng_future_events registration on event.id='event-'||registration.id::text
    and registration.owner_id=club.owner_id
  where club.id='elleng-cup'
    and (event.id='elleng-cup-live' or (registration.id is not null and event_draft.id=event.id))
    and event.status in ('complete','completed','archived')
    and ((select auth.uid())=club.owner_id
      or exists(select 1 from public.elleng_player_accounts account
        where account.draft_id=club.id and account.user_id=(select auth.uid()))
      or exists(select 1 from public.elleng_captains captain
        where captain.draft_id=club.id and captain.user_id=(select auth.uid()))
      or exists(select 1 from public.elleng_golfer_directory member
        where member.owner_id=club.owner_id and member.player_user_id=(select auth.uid())))
  order by coalesce(event_draft.tournament_date,registration.event_date) desc nulls last,event.id;
$$;
revoke all on function public.elleng_completed_tournaments() from public,anon;
grant execute on function public.elleng_completed_tournaments() to authenticated;
