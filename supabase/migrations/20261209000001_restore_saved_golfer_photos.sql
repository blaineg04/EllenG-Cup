-- Resolve orphaned self-uploads only when both the path and storage ownership
-- identify the linked golfer. Existing directory photos take precedence.
create function public.elleng_stored_profile_photos()
returns table(player_user_id uuid, object_name text)
language sql stable security definer set search_path='' as $$
  select g.player_user_id, photo.name
  from public.elleng_drafts club
  join public.elleng_golfer_directory g on g.owner_id=club.owner_id
  cross join lateral (
    select o.name from storage.objects o
    where o.bucket_id='player-photos'
      and split_part(o.name,'/',2)=g.player_user_id::text
      and coalesce(o.owner_id,o.owner::text)=g.player_user_id::text
      and o.name ~ '^players/[0-9a-f-]{36}/[0-9]+-profile[.][a-z0-9]+$'
    order by o.created_at desc nulls last,o.name desc
    limit 1
  ) photo
  where club.id='elleng-cup' and nullif(btrim(g.photo_url),'') is null;
$$;
revoke all on function public.elleng_stored_profile_photos() from public,anon,authenticated;
grant execute on function public.elleng_stored_profile_photos() to service_role;

-- Read the caller's permanent profile without using a tournament roster slot.
create or replace function public.elleng_my_golfer_profile()
returns jsonb language sql stable security definer set search_path='' as $$
  select jsonb_build_object('id',g.id,'name',g.name,'band',g.band,'handicap',g.handicap,
    'photo_url',g.photo_url,'storage_photo_path',(select p.object_name from public.elleng_stored_profile_photos() p where p.player_user_id=g.player_user_id),'read_only',g.player_user_id is distinct from caller.id)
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
