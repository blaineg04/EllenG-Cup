do $repair$
begin
  update public.elleng_tournaments
     set status='archived',hole_pars='[4,3,4,5,4,4,4,3,4,5,3,4,5,4,5,3,4,4]',gator_hole=8,gator_revealed=true,updated_at=now()
   where id='elleng-cup-live' and draft_id='elleng-cup' and status='setup'
     and updated_at='2026-12-07 13:18:43.699+00'::timestamptz
     and gator_hole is null and gator_revealed is false
     and (select count(*) from public.elleng_player_hole_scores where tournament_id='elleng-cup-live')=360;
  if not found then raise exception 'November tournament changed after repair verification'; end if;
end
$repair$;

create function public.elleng_protect_completed_tournament_settings()
returns trigger language plpgsql set search_path='' as $$
begin
  if old.status in ('complete','completed','archived')
     and (old.id='elleng-cup-live' or old.id like 'event-%')
     and (new.status not in ('complete','completed','archived')
          or (to_jsonb(new)-'status'-'updated_at') is distinct from (to_jsonb(old)-'status'-'updated_at')) then
    raise exception 'Completed tournament settings are locked. Create a new tournament for the next event.';
  end if;
  return new;
end $$;

create trigger elleng_protect_completed_tournament_settings
before update on public.elleng_tournaments
for each row execute function public.elleng_protect_completed_tournament_settings();
