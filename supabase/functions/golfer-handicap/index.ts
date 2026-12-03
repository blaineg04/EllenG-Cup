import { createClient } from "npm:@supabase/supabase-js@2";
const cors={"Access-Control-Allow-Origin":"*","Access-Control-Allow-Headers":"authorization, x-client-info, apikey, content-type","Access-Control-Allow-Methods":"POST, OPTIONS"};
const json=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:{...cors,"Content-Type":"application/json"}});
function bandFromHandicap(n:number){return n<=9?"A":n<=17?"B":n<=25?"C":"D"}
function rosterIndexes(team:any){return (Array.isArray(team?.roster)?team.roster:[]).map((r:any)=>Number.isInteger(r)?Number(r):(r&&typeof r==="object"&&Number.isInteger(Number(r.golferIndex))?Number(r.golferIndex):null)).filter((x:any)=>x!==null)}

Deno.serve(async(req:Request)=>{
 if(req.method==="OPTIONS")return new Response("ok",{headers:cors});
 if(req.method!=="POST")return json({error:"Method not allowed"},405);
 try{
  const url=Deno.env.get("SUPABASE_URL")!, anon=Deno.env.get("SUPABASE_ANON_KEY")!, serviceKey=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const auth=req.headers.get("Authorization")||"";
  const userClient=createClient(url,anon,{global:{headers:{Authorization:auth}},auth:{persistSession:false,autoRefreshToken:false}});
  const service=createClient(url,serviceKey,{auth:{persistSession:false,autoRefreshToken:false}});
  const {data:{user},error:userError}=await userClient.auth.getUser();
  if(userError||!user)return json({error:"Player sign-in required."},401);
  const body=await req.json().catch(()=>({}));
  const action=String(body?.action||"");
  const draftId=String(body?.draft_id||"elleng-cup");
  const tournamentId=String(body?.tournament_id||"elleng-cup-live");
  async function getDraft(){const {data,error}=await service.from("elleng_drafts").select("owner_id,state").eq("id",draftId).single();if(error||!data)throw new Error("Draft not found.");return data}
  function golferInfoByIndex(draft:any,golferIndex:number){if(!Number.isInteger(golferIndex)||golferIndex<0)throw new Error("Choose a valid golfer.");const state=draft.state||{};const golfers=Array.isArray(state.golfers)?state.golfers:[];const golfer=golfers[golferIndex];const golferName=String(golfer?.name||"").trim();if(!golferName)throw new Error("That golfer is not available.");return {state,golfers,golfer,golferName,golferIndex}}
  async function ownGolfer(draft:any){const {data:link,error}=await service.from("elleng_player_accounts").select("golfer_index").eq("draft_id",draftId).eq("user_id",user.id).maybeSingle();if(error)throw error;if(!link)throw new Error("Your login is not linked to a golfer profile yet. Ask the Commissioner to create your player login.");return golferInfoByIndex(draft,Number(link.golfer_index))}
  async function requireCommissioner(){const draft=await getDraft();if(draft.owner_id!==user.id)throw new Error("Commissioner access required.");return draft}
  function withTeam(base:any){let teamIndex=base.golfer?.team===null||base.golfer?.team===undefined||base.golfer?.team===""?null:Number(base.golfer.team);if(!Number.isInteger(teamIndex)){const teams=Array.isArray(base.state.teams)?base.state.teams:[];teamIndex=teams.findIndex((t:any)=>rosterIndexes(t).includes(base.golferIndex))}if(!Number.isInteger(teamIndex)||Number(teamIndex)<0)throw new Error("You have not been drafted to a team yet.");return {...base,teamIndex:Number(teamIndex)}}
  async function activeTournament(teamIndex:number){const {data,error}=await service.from("elleng_tournaments").select("team_count,status,draft_id").eq("id",tournamentId).single();if(error||!data)throw new Error("Tournament not found.");if(String(data.draft_id||"")!==draftId)throw new Error("Tournament is not linked to this draft.");const count=Number(data.team_count);if(!Number.isInteger(count)||teamIndex<0||teamIndex>=count)throw new Error("Your team is not active in this tournament.");if(!["setup","live"].includes(String(data.status||"")))throw new Error("Scoring is closed for this tournament.");return data}

  if(action==="reset_pin"||action==="issue_activation"){
    const draft=await requireCommissioner();
    const golferIndex=Number(body?.golfer_index);const base=golferInfoByIndex(draft,golferIndex);
    return json({ok:true,deprecated:true,golfer_name:base.golferName,message:"Player PINs are no longer used. Player access now uses individual logins."});
  }

  if(action==="update_handicap"){
    if(user.app_metadata?.directory_password_pending===true)return json({error:"Change your temporary password first."},403);
    const handicap=body?.handicap==null?"":String(body.handicap).trim();
    const numeric=Number(handicap);
    if(typeof body?.handicap==="boolean"||(handicap!==""&&(!Number.isFinite(numeric)||numeric<0||numeric>54)))
      return json({error:"Handicap must be between 0 and 54, or leave it blank."},400);
    const band=handicap===""?String(body?.band||"").toUpperCase():bandFromHandicap(numeric);
    if(!["","A","B","C","D"].includes(band))return json({error:"Choose a valid handicap band."},400);

    const {data:directory,error:directoryError}=await service.from("elleng_golfer_directory")
      .select("id,name").eq("player_user_id",user.id).maybeSingle();
    if(directoryError)throw directoryError;
    if(directory){
      const {data:saved,error}=await service.from("elleng_golfer_directory")
        .update({band:handicap?band:"",handicap,updated_at:new Date().toISOString()})
        .eq("id",directory.id).eq("player_user_id",user.id).select("id,name,band,handicap").single();
      if(error)throw error;
      return json({ok:true,...saved,golfer_name:saved.name,directory:true});
    }

    const draft=await getDraft();
    const base=await ownGolfer(draft);
    const {data:events,error:eventsError}=await service.from("elleng_tournaments").select("status").eq("draft_id",draftId);
    if(eventsError)throw eventsError;
    const closed=(events||[]).some(event=>["complete","completed","archived"].includes(String(event.status||"").toLowerCase()));
    if(closed){
      const {data:saved,error}=await service.from("elleng_golfer_directory")
        .insert({owner_id:draft.owner_id,name:base.golferName,photo_url:String(base.golfer.photo_url||""),player_user_id:user.id,band:handicap?band:"",handicap})
        .select("id,name,band,handicap").single();
      if(error?.code==="23505"){
        // A concurrent save may have created the profile first. Only update a row linked to this user.
        const {data:existing,error:retryError}=await service.from("elleng_golfer_directory")
          .update({band:handicap?band:"",handicap,updated_at:new Date().toISOString()})
          .eq("player_user_id",user.id).select("id,name,band,handicap").maybeSingle();
        if(retryError)throw retryError;
        if(existing)return json({ok:true,...existing,golfer_name:existing.name,directory:true});
        return json({error:"Ask the commissioner to link your existing directory profile."},409);
      }
      if(error)throw error;
      return json({ok:true,...saved,golfer_name:saved.name,directory:true});
    }
    const {data:patched,error:patchError}=await service.rpc("elleng_patch_golfer_atomic",{
      p_draft_id:draftId,p_golfer_index:base.golferIndex,p_patch:{band,hcp:handicap,self_ranked:band!==""}
    });
    if(patchError)throw patchError;
    if(String(patched?.hcp??"")!==handicap||String(patched?.band??"")!==band)
      return json({error:"Handicap did not save correctly. Please try again."},409);
    return json({ok:true,band,handicap,golfer_name:base.golferName,verified:true});
  }

  if(action==="update_score"){
    const holeRaw=body?.hole,hole=Number(holeRaw),raw=body?.score==null?"":String(body.score).trim();if(typeof holeRaw==="boolean"||holeRaw===null||holeRaw===undefined||typeof holeRaw==="object"||String(holeRaw).trim()===""||!Number.isInteger(hole)||hole<1||hole>18)return json({error:"Choose a hole from 1 to 18."},400);let score:number|null=null;if(raw!==""){const n=Number(raw);if(!Number.isInteger(n)||n<1||n>20)return json({error:"Enter a score from 1 to 20."},400);score=n}
    const {data,error}=await userClient.rpc("elleng_save_own_score_atomic",{p_draft_id:draftId,p_tournament_id:tournamentId,p_hole:hole,p_score:score});
    if(error)throw error;
    return json(data);
  }
  return json({error:"Unknown action."},400);
 }catch(e){console.error(e);return json({error:e instanceof Error?e.message:"Unexpected error."},500)}
});
