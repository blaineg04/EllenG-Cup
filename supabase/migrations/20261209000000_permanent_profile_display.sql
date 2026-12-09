-- Read the caller's permanent profile without using a tournament roster slot.
create function public.elleng_my_golfer_profile()
returns jsonb language sql stable security definer set search_path='' as $$
  select jsonb_build_object('id',g.id,'name',g.name,'band',g.band,'handicap',g.handicap,
    'photo_url',g.photo_url,'read_only',g.player_user_id is distinct from caller.id)
  from public.elleng_drafts club
  join public.elleng_golfer_directory g on g.owner_id=club.owner_id
  cross join (select auth.uid() as id) caller
  where club.id='elleng-cup' and caller.id is not null and (
    g.player_user_id=caller.id
    or (
      lower(btrim(g.name))='blaine guy'
      and exists (select 1 from auth.users u where u.id=caller.id
        and u.email_confirmed_at is not null and lower(u.email)='bguy@players.ellengcup.app')
    )
  )
  order by (g.player_user_id=caller.id) desc nulls last,g.id
  limit 1;
$$;
revoke all on function public.elleng_my_golfer_profile() from public,anon;
grant execute on function public.elleng_my_golfer_profile() to authenticated;
