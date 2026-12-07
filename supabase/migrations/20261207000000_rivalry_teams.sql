create table public.elleng_rivalry_members (
  owner_id uuid not null references auth.users(id),
  golfer_id uuid not null references public.elleng_golfer_directory(id) on delete cascade,
  team integer not null check (team in (0, 1)),
  primary key (owner_id, golfer_id)
);

create table public.elleng_rivalry_events (
  event_id uuid primary key references public.elleng_future_events(id) on delete cascade,
  first_team integer not null check (first_team in (0, 1)),
  last_team integer check (last_team in (0, 1))
);

alter table public.elleng_rivalry_members enable row level security;
alter table public.elleng_rivalry_events enable row level security;
revoke all on public.elleng_rivalry_members, public.elleng_rivalry_events from public, anon, authenticated;

create function public.elleng_create_rivalry_event(p_title text, p_event_date date, p_first_team integer)
returns uuid language plpgsql security definer set search_path='' as $$
declare
  owner uuid := auth.uid();
  event uuid;
  scope_id text;
  old_state jsonb;
begin
  if owner is null or not exists(select 1 from public.elleng_drafts where id='elleng-cup' and owner_id=owner) then
    raise exception 'Commissioner authorization required' using errcode='42501';
  end if;
  if p_first_team is null or p_first_team not in (0,1) then raise exception 'Choose the first-pick team'; end if;
  perform pg_advisory_xact_lock(hashtextextended(owner::text, 0));
  select state into strict old_state from public.elleng_drafts where id='elleng-cup';

  -- Import established player identities into the directory. Existing directory
  -- profiles and handicaps take precedence.
  insert into public.elleng_golfer_directory(owner_id,name,player_user_id,band,handicap,photo_url)
  select owner,btrim(g.value->>'name'),a.user_id,
         case when g.value->>'self_ranked'='true' and g.value->>'band' in ('A','B','C','D') then g.value->>'band' else '' end,
         case when g.value->>'self_ranked'='true' then coalesce(g.value->>'hcp','') else '' end,
         coalesce(g.value->>'photo_url','')
  from jsonb_array_elements(old_state->'golfers') with ordinality g
  join public.elleng_player_accounts a on a.draft_id='elleng-cup' and a.golfer_index=g.ordinality-1
  where btrim(coalesce(g.value->>'name',''))<>'' and a.user_id is not null
  on conflict do nothing;

  insert into public.elleng_rivalry_members(owner_id,golfer_id,team)
  select owner,directory.id,(g.value->>'team')::integer
  from jsonb_array_elements(old_state->'golfers') with ordinality g
  join public.elleng_player_accounts a on a.draft_id='elleng-cup' and a.golfer_index=g.ordinality-1
  join public.elleng_golfer_directory directory on directory.owner_id=owner and directory.player_user_id=a.user_id
  where g.value->>'team' in ('0','1') and btrim(coalesce(g.value->>'name',''))<>''
  on conflict do nothing;

  event := public.elleng_create_future_event(p_title,p_event_date);
  scope_id := 'event-'||event::text;
  insert into public.elleng_rivalry_events(event_id,first_team) values(event,p_first_team);
  update public.elleng_drafts set state=state||jsonb_build_object(
    'playFormat','shamble_points',
    'teams',jsonb_build_array(
      jsonb_build_object('name','Team Carl','captain',old_state#>>'{teams,0,captain}','roster',jsonb_build_array()),
      jsonb_build_object('name','Team Jarad','captain',old_state#>>'{teams,1,captain}','roster',jsonb_build_array())
    )
  ), updated_at=now() where id=scope_id;
  update public.elleng_tournaments set team_count=2 where id=scope_id;
  insert into public.elleng_captains(draft_id,team_index,user_id,captain_name,captain_email)
  select scope_id,team_index,user_id,captain_name,captain_email from public.elleng_captains
  where draft_id='elleng-cup' and team_index in (0,1);
  return event;
end $$;

create function public.elleng_rivalry_sync_roster(p_event_id uuid)
returns void language plpgsql security definer set search_path='' as $$
declare
  scope_id text := 'event-'||p_event_id::text;
  owner uuid;
  roster_state jsonb;
  golfers jsonb;
  team_zero jsonb;
  team_one jsonb;
begin
  select d.owner_id,d.state into strict owner,roster_state
  from public.elleng_drafts d
  join public.elleng_tournaments t on t.id=d.id
  where d.id=scope_id and d.status='setup' and t.status='setup' for update of d;
  select coalesce(jsonb_agg(jsonb_set(g.value,'{team}',coalesce(to_jsonb(m.team),'null'::jsonb)) order by g.ordinality),'[]'::jsonb),
    coalesce(jsonb_agg(g.ordinality-1 order by g.ordinality) filter (where m.team=0),'[]'::jsonb),
    coalesce(jsonb_agg(g.ordinality-1 order by g.ordinality) filter (where m.team=1),'[]'::jsonb)
  into golfers,team_zero,team_one
  from jsonb_array_elements(roster_state->'golfers') with ordinality g
  left join public.elleng_rivalry_members m on m.owner_id=owner and m.golfer_id::text=g.value->>'directoryId'
    and g.value->>'participating'='true';
  roster_state:=jsonb_set(roster_state,'{golfers}',golfers);
  roster_state:=jsonb_set(roster_state,'{teams,0,roster}',team_zero);
  roster_state:=jsonb_set(roster_state,'{teams,1,roster}',team_one);
  update public.elleng_drafts set state=roster_state,updated_at=now() where id=scope_id and state is distinct from roster_state;
end $$;

create function public.elleng_rivalry_after_enrollment()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if exists(select 1 from public.elleng_rivalry_events where event_id=new.event_id) then
    perform public.elleng_rivalry_sync_roster(new.event_id);
  end if;
  return new;
end $$;
-- Run after the existing enrollment trigger has created or updated the golfer slot.
create trigger zz_elleng_rivalry_sync
after insert or update of participating on public.elleng_future_event_enrollments
for each row execute function public.elleng_rivalry_after_enrollment();

create function public.elleng_set_rivalry_enrollment(p_event_id uuid,p_golfer_id uuid,p_participating boolean)
returns void language plpgsql security definer set search_path='' as $$
declare scope_id text := 'event-'||p_event_id::text; slot integer;
begin
  if not exists(select 1 from public.elleng_rivalry_events r join public.elleng_future_events e on e.id=r.event_id where e.id=p_event_id and e.owner_id=auth.uid()) then
    raise exception 'Commissioner authorization required' using errcode='42501';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(auth.uid()::text,0));
  select g.ordinality-1 into slot from public.elleng_drafts d
  cross join lateral jsonb_array_elements(d.state->'golfers') with ordinality g
  where d.id=scope_id and g.value->>'directoryId'=p_golfer_id::text;
  if p_participating is false and slot is not null then
    update public.elleng_drafts d set state=jsonb_set(d.state,array['golfers',slot::text,'team'],'null'::jsonb)
    from public.elleng_tournaments t where d.id=scope_id and t.id=d.id and d.status='setup' and t.status='setup';
  end if;
  perform public.elleng_set_future_enrollment(p_event_id,p_golfer_id,p_participating);
end $$;

create function public.elleng_rivalry_board(p_event_id uuid default null)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  event record;
  actor uuid := auth.uid();
  scope_id text;
  actor_team integer;
  is_owner boolean;
  next_team integer;
  c0 integer;
  c1 integer;
  candidates jsonb;
begin
  if actor is null then return null; end if;
  select e.id,e.owner_id,e.title,r.first_team,r.last_team,t.status into event
  from public.elleng_rivalry_events r
  join public.elleng_future_events e on e.id=r.event_id
  join public.elleng_tournaments t on t.id='event-'||e.id::text
  where (p_event_id is null or e.id=p_event_id)
    and (e.owner_id=actor or exists(select 1 from public.elleng_captains c where c.draft_id=t.id and c.team_index in (0,1) and c.user_id=actor))
  order by (t.status='setup') desc,e.created_at desc limit 1;
  if not found then return null; end if;
  scope_id:='event-'||event.id::text;
  is_owner:=event.owner_id=actor;
  select team_index into actor_team from public.elleng_captains c
  where c.draft_id=scope_id and c.team_index in (0,1) and c.user_id=actor limit 1;
  select count(*) filter(where m.team=0),count(*) filter(where m.team=1),
    coalesce(jsonb_agg(jsonb_build_object('id',d.id,'name',d.name,'band',d.band) order by d.name,d.id)
      filter(where m.team is null),'[]'::jsonb)
  into c0,c1,candidates
  from public.elleng_future_event_enrollments en
  join public.elleng_golfer_directory d on d.id=en.golfer_id and d.owner_id=event.owner_id
  left join public.elleng_rivalry_members m on m.golfer_id=d.id and m.owner_id=event.owner_id
  where en.event_id=event.id and en.participating;
  next_team:=case when c0<c1 then 0 when c1<c0 then 1 else coalesce(1-event.last_team,event.first_team) end;
  return jsonb_build_object('eventId',event.id,'title',event.title,'counts',jsonb_build_array(c0,c1),
    'nextTeam',next_team,'candidates',candidates,'isCommissioner',is_owner,
    'canPick',event.status='setup' and (is_owner or coalesce(actor_team=next_team,false)),
    'status',event.status);
end $$;

create function public.elleng_rivalry_pick(p_event_id uuid,p_golfer_id uuid,p_team integer)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  owner uuid;
  board jsonb;
  other_event uuid;
begin
  board:=public.elleng_rivalry_board(p_event_id);
  if board is null then raise exception 'Rivalry draft unavailable' using errcode='42501'; end if;
  select e.owner_id into strict owner from public.elleng_future_events e where e.id=p_event_id;
  perform pg_advisory_xact_lock(hashtextextended(owner::text,0));
  -- Lock the scoring draft before rechecking the server-calculated turn.
  perform 1 from public.elleng_drafts where id='event-'||p_event_id::text for update;
  board:=public.elleng_rivalry_board(p_event_id);
  if board->>'status'<>'setup' then raise exception 'The supplemental draft is closed'; end if;
  if not coalesce((board->>'canPick')::boolean,false) then raise exception 'It is the other captain’s turn' using errcode='42501'; end if;
  if p_team is distinct from (board->>'nextTeam')::integer then raise exception 'The turn changed. Refresh and try again'; end if;
  if not exists(select 1 from jsonb_array_elements(board->'candidates') g where g->>'id'=p_golfer_id::text) then
    raise exception 'That golfer is no longer available';
  end if;
  insert into public.elleng_rivalry_members(owner_id,golfer_id,team) values(owner,p_golfer_id,p_team);
  update public.elleng_rivalry_events set last_team=p_team where event_id=p_event_id;
  -- A permanent pick also applies to other setup events where the golfer is enrolled.
  for other_event in select r.event_id from public.elleng_rivalry_events r
    join public.elleng_future_event_enrollments en on en.event_id=r.event_id and en.golfer_id=p_golfer_id and en.participating
    join public.elleng_future_events e on e.id=r.event_id and e.owner_id=owner
    join public.elleng_tournaments t on t.id='event-'||e.id::text and t.status='setup'
    join public.elleng_drafts d on d.id=t.id and d.status='setup'
    order by r.event_id
  loop
    perform public.elleng_rivalry_sync_roster(other_event);
  end loop;
  return public.elleng_rivalry_board(p_event_id);
end $$;

revoke execute on function public.elleng_rivalry_sync_roster(uuid),public.elleng_rivalry_after_enrollment() from public,anon,authenticated;
revoke execute on function public.elleng_create_rivalry_event(text,date,integer),
 public.elleng_set_rivalry_enrollment(uuid,uuid,boolean),public.elleng_rivalry_board(uuid),
 public.elleng_rivalry_pick(uuid,uuid,integer) from public,anon,authenticated;
grant execute on function public.elleng_create_rivalry_event(text,date,integer),
 public.elleng_set_rivalry_enrollment(uuid,uuid,boolean),public.elleng_rivalry_board(uuid),
 public.elleng_rivalry_pick(uuid,uuid,integer) to authenticated;
