-- The commissioner creates events via elleng_create_future_event.
-- Expose only the active event's title, date, and enrolled names to verified EllenG Cup members.
create or replace function public.elleng_current_tournament()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'title', event.title,
    'event_date', event.event_date,
    'scoring_id', tournament.id,
    'players', coalesce((
      select jsonb_agg(golfer.name order by lower(golfer.name), golfer.id)
      from public.elleng_future_event_enrollments enrollment
      join public.elleng_golfer_directory golfer on golfer.id = enrollment.golfer_id
      where enrollment.event_id = event.id
        and enrollment.participating
        and golfer.owner_id = event.owner_id
    ), '[]'::jsonb)
  )
  from (
    select id,owner_id,title,event_date
    from public.elleng_future_events
    order by created_at desc,id desc
    limit 1
  ) event
  join public.elleng_drafts draft on draft.id = 'elleng-cup'
    and draft.owner_id = event.owner_id
  join public.elleng_tournaments tournament on tournament.id='event-'||event.id::text
    and tournament.draft_id=tournament.id
  where tournament.status in ('setup','live') and (
    (select auth.uid()) = draft.owner_id
     or exists (
       select 1 from public.elleng_player_accounts account
       where account.draft_id = draft.id and account.user_id = (select auth.uid())
     )
     or exists (
       select 1 from public.elleng_captains captain
       where captain.draft_id = draft.id and captain.user_id = (select auth.uid())
     )
     or exists (
       select 1 from public.elleng_golfer_directory member
       where member.owner_id = draft.owner_id and member.player_user_id = (select auth.uid())
     )
  );
$$;

revoke all on function public.elleng_current_tournament() from public, anon;
grant execute on function public.elleng_current_tournament() to authenticated;
