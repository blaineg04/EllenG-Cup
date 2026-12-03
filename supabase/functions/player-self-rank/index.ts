import { createClient } from "npm:@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  try {
    const url = Deno.env.get("SUPABASE_URL")!;
    const anon = Deno.env.get("SUPABASE_ANON_KEY")!;
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const auth = req.headers.get("Authorization") || "";
    const userClient = createClient(url, anon, { global: { headers: { Authorization: auth } }, auth: { persistSession: false, autoRefreshToken: false } });
    const service = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
    const { data: { user }, error: userError } = await userClient.auth.getUser();
    if (userError || !user) return json({ error: "Player sign-in required." }, 401);
    const body = await req.json().catch(() => ({}));
    // Older app sessions call this after updating the handicap. Directory saves
    // already publish their band and never need to modify the tournament draft.
    const { data: profile, error: profileError } = await service.from("elleng_golfer_directory")
      .select("name,band").eq("player_user_id", user.id).maybeSingle();
    if (profileError) throw profileError;
    if (profile) return json({ ok: true, golfer_name: profile.name, self_ranked: ["A","B","C","D"].includes(profile.band) });
    const draftId = String(body?.draft_id || "elleng-cup");
    const { data: link, error: linkError } = await service.from("elleng_player_accounts").select("golfer_index").eq("draft_id", draftId).eq("user_id", user.id).maybeSingle();
    if (linkError) throw linkError;
    const isBguyTest = !link && String(user.email || "").toLowerCase() === "bguy@players.ellengcup.app";
    const resolved = link || (isBguyTest ? { golfer_index: 0 } : null);
    if (!resolved) return json({ error: "Your login is not linked to a golfer profile yet." }, 400);
    const golferIndex = Number(resolved.golfer_index);
    const { data: draft, error: draftError } = await service.from("elleng_drafts").select("state").eq("id", draftId).single();
    if (draftError || !draft) throw draftError || new Error("Draft not found.");
    const golfers = Array.isArray(draft.state?.golfers) ? draft.state.golfers : [];
    const golfer = golfers[golferIndex];
    if (!golfer || !String(golfer.name || "").trim()) return json({ error: "Golfer profile not found." }, 400);
    const band = String(golfer.band || "").toUpperCase();
    if (!["A", "B", "C", "D"].includes(band)) return json({ error: "Save a valid handicap first." }, 400);
    const { data: patched, error: patchError } = await service.rpc("elleng_patch_golfer_atomic", {
      p_draft_id: draftId,
      p_golfer_index: golferIndex,
      p_patch: { self_ranked: true },
    });
    if (patchError) throw patchError;
    return json({ ok: true, golfer_index: golferIndex, golfer_name: String(golfer.name), self_ranked: patched?.self_ranked === true });
  } catch (e) {
    console.error(e);
    return json({ error: e instanceof Error ? e.message : "Unexpected error." }, 500);
  }
});