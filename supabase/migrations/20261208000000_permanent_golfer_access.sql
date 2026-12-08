begin;

-- Reuse verified legacy Auth identities. Leave existing links and handicap
-- values intact, and never write to Auth, the historical draft or its scores.
with legacy as (
  select d.owner_id, a.user_id, d.state->'golfers'->a.golfer_index as golfer
  from public.elleng_drafts d
  join public.elleng_player_accounts a on a.draft_id=d.id
  where d.id='elleng-cup' and a.user_id is not null and a.golfer_index>=0
), candidates as (
  select *, lower(btrim(golfer->>'name')) as name_key,
    count(*) over (partition by owner_id, lower(btrim(golfer->>'name'))) as name_count,
    count(*) over (partition by user_id) as identity_count
  from legacy
)
update public.elleng_golfer_directory g
set player_user_id=c.user_id, updated_at=now()
from candidates c
where c.owner_id=g.owner_id and c.name_key=lower(btrim(g.name))
  and c.name_count=1 and c.identity_count=1 and g.player_user_id is null
  and not exists (select 1 from public.elleng_golfer_directory linked where linked.player_user_id=c.user_id);

insert into public.elleng_golfer_directory(owner_id,player_user_id,name,band,handicap,photo_url)
select d.owner_id,a.user_id,btrim(g.golfer->>'name'),
  case when g.golfer->>'band' in ('A','B','C','D') then g.golfer->>'band' else '' end,
  coalesce(g.golfer->>'hcp',g.golfer->>'handicap',''),coalesce(g.golfer->>'photo_url','')
from public.elleng_drafts d
join public.elleng_player_accounts a on a.draft_id=d.id
cross join lateral (select d.state->'golfers'->a.golfer_index as golfer) g
where d.id='elleng-cup' and a.user_id is not null and a.golfer_index>=0
  and length(btrim(g.golfer->>'name')) between 1 and 160
  and (select count(*) from public.elleng_player_accounts same
       where same.draft_id=d.id and same.user_id=a.user_id)=1
  and (select count(*) from jsonb_array_elements(d.state->'golfers') other
       where lower(btrim(other->>'name'))=lower(btrim(g.golfer->>'name')))=1
on conflict do nothing;

-- Announcements are membership-wide. Only a provisioned, open event supplies
-- a scoring scope. Enrollment and scoring policies remain independent.
create function public.elleng_tournament_announcements()
returns table(title text,event_date date,scoring_id text,is_live boolean)
language sql stable security definer set search_path='' as $$
  select e.title,e.event_date,t.id,coalesce(t.status='live',false)
  from public.elleng_future_events e
  join public.elleng_drafts legacy on legacy.id='elleng-cup' and legacy.owner_id=e.owner_id
  left join public.elleng_tournaments t on t.id='event-'||e.id::text and t.draft_id=t.id
  where (t.id is null or t.status in ('setup','live'))
    and (t.status='live' or e.event_date is null or e.event_date>=current_date)
    and (
      legacy.owner_id=(select auth.uid())
      or exists (select 1 from public.elleng_golfer_directory g
                 where g.owner_id=legacy.owner_id and g.player_user_id=(select auth.uid()))
      or exists (select 1 from public.elleng_player_accounts a
                 where a.draft_id=legacy.id and a.user_id=(select auth.uid()))
      or exists (select 1 from public.elleng_captains c
                 where c.draft_id=legacy.id and c.user_id=(select auth.uid()))
    )
  order by coalesce(t.status='live',false) desc,e.event_date nulls last,e.created_at desc,e.id;
$$;
revoke all on function public.elleng_tournament_announcements() from public,anon;
grant execute on function public.elleng_tournament_announcements() to authenticated;

commit;
