import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.57.4';

const url = Deno.env.get('SUPABASE_URL')!;
const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const admin = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
const headers = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Content-Type': 'application/json',
};
const reply = (status: number, data: unknown) => new Response(JSON.stringify(data), { status, headers });

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
  if (request.method !== 'POST') return reply(405, { error: 'Method not allowed' });
  const bearer = request.headers.get('authorization') || '';
  if (!/^Bearer\s+\S+$/i.test(bearer)) return reply(401, { error: 'Sign in required' });
  const { data: auth, error: authError } = await admin.auth.getUser(bearer.replace(/^Bearer\s+/i, ''));
  if (authError || !auth.user) return reply(401, { error: 'Sign in required' });

  try {
    const draftId = 'elleng-cup';
    // The Players directory is a signed-in, app-wide listing. A golfer can
    // view it before being added to the tournament's active draft or captain
    // table. Do not use draft participation as a directory permission check.
    const { data: draft, error: draftError } = await admin.from('elleng_drafts')
      .select('state,owner_id').eq('id', draftId).single();
    if (draftError || !draft) throw new Error('Roster unavailable');
    const { data: accounts, error: accountsError } = await admin.from('elleng_player_accounts')
      .select('golfer_index,user_id,username,display_name,photo_url').eq('draft_id', draftId).limit(1000);
    if (accountsError) throw new Error('Roster unavailable');
    const golfers = Array.isArray(draft.state?.golfers) ? draft.state.golfers : [];
    const players = (accounts || []).map((account) => {
      const index = account.golfer_index == null ? NaN : Number(account.golfer_index);
      const golfer = Number.isInteger(index) && index >= 0 ? golfers[index] : null;
      const displayName = String(golfer?.name || account.display_name || account.username || '').trim();
      return { displayName, photoUrl: String(golfer?.photo_url || account.photo_url || ''), participating: !!golfer?.name && golfer.participating !== false, golferIndex: golfer?.name ? index : null, accountIndex: Number.isInteger(index) ? index : null };
    }).filter((p) => p.displayName).sort((a, b) => a.displayName.localeCompare(b.displayName));
    const userId = auth.user.id;
    const legacyAccounts = accounts || [];
    // The player-profile function recognizes this separate, confirmed legacy player login.
    const legacyPlayerLogin = !!auth.user.email_confirmed_at &&
      String(auth.user.email ?? '').toLowerCase() === 'bguy@players.ellengcup.app';
    let member = legacyPlayerLogin || userId === draft.owner_id ||
      legacyAccounts.some(account => account.user_id === userId);
    if (!member) {
      const [captain, directoryAccount] = await Promise.all([
        admin.from('elleng_captains').select('user_id').eq('draft_id', draftId).eq('user_id', userId).maybeSingle(),
        admin.from('elleng_golfer_directory').select('id').eq('owner_id', draft.owner_id).eq('player_user_id', userId).maybeSingle(),
      ]);
      member = !!((!captain.error && captain.data) || (!directoryAccount.error && directoryAccount.data));
    }
    if (!member) return reply(200, { players });

    const [{ data: directory, error: directoryError }, { data: storedPhotos }] = await Promise.all([
      admin.from('elleng_golfer_directory').select('id,name,photo_url,player_user_id,handicap,band')
        .eq('owner_id', draft.owner_id).order('name').limit(1000),
      admin.rpc('elleng_stored_profile_photos'),
    ]);
    const storedPaths = new Map((storedPhotos || []).map(row => [row.player_user_id, row.object_name]));
    const profilePhoto = (entry) => {
      const path = storedPaths.get(entry.player_user_id);
      return entry.photo_url || (path ? admin.storage.from('player-photos').getPublicUrl(String(path)).data.publicUrl : '');
    };
    if (directoryError) return reply(200, { players, directoryUnavailable: true });

    const linkedIds = new Set(legacyAccounts.map(account => account.user_id));
    const rankedProfiles = new Map((directory || []).filter(entry=>entry.player_user_id).map(entry=>[entry.player_user_id,entry]));
    const rankFor = (entry) => {
      const raw = String(entry.handicap ?? '').trim();
      const value = Number(raw);
      if (!raw) return ['A','B','C','D'].includes(entry.band) ? entry.band : null;
      return Number.isFinite(value) && value >= 0 && value <= 54
        ? value <= 9 ? 'A' : value <= 17 ? 'B' : value <= 25 ? 'C' : 'D'
        : null;
    };
    const rankedPlayers = players.map(player => {
      const account = legacyAccounts.find(account => account.golfer_index != null && Number(account.golfer_index) === player.accountIndex);
      const profile = account && rankedProfiles.get(account.user_id);
      const golfer = player.golferIndex == null ? null : golfers[player.golferIndex];
      const savedBand = golfer?.self_ranked === true && ['A','B','C','D'].includes(golfer.band) ? golfer.band : null;
      return profile ? {...player,directoryId:profile.id,photoUrl:profilePhoto(profile)||player.photoUrl,rankBand:rankFor(profile)} : {...player,legacyRankBand:savedBand};
    });
    const legacyNames = new Set(golfers.map(golfer => String(golfer?.name || '').trim().toLowerCase()));
    const unassigned = (directory || []).filter(entry => entry.player_user_id
      ? !linkedIds.has(entry.player_user_id)
      : !legacyNames.has(entry.name.trim().toLowerCase()))
      .map(entry => ({
        displayName:entry.name.trim(),directoryId:entry.id,photoUrl:profilePhoto(entry),participating:false,
        golferIndex:null,accountIndex:null,directoryOnly:true,rankBand:rankFor(entry),
      })).filter(entry=>entry.displayName);
    return reply(200, { players: [...rankedPlayers, ...unassigned] });
  } catch {
    return reply(500, { error: 'Roster unavailable' });
  }
});
