CREATE OR REPLACE FUNCTION public.elleng_rivalry_pick(p_event_id uuid, p_golfer_id uuid, p_team integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
  if p_team is null or p_team not in (0,1) then raise exception 'Invalid team'; end if;
  if not coalesce((board->>'isCommissioner')::boolean,false) and p_team is distinct from (board->>'nextTeam')::integer then raise exception 'The turn changed. Refresh and try again'; end if;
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
end $function$;
