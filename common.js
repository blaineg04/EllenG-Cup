const cfg={...window.ELLENG_CONFIG};
const supabaseKey=cfg?.supabasePublishableKey||cfg?.supabaseAnonKey;
if(!cfg?.supabaseUrl||!supabaseKey)throw new Error("EllenG Supabase configuration is missing.");
const db=window.supabase.createClient(cfg.supabaseUrl,supabaseKey);
globalThis.EllenGHealth?.attach(db);
async function selectCurrentDraft(){
 const {data,error}=await db.rpc("elleng_current_tournament");
 if(error)throw error;
 const scope=data?.scoring_id;
 if(scope==null)return;
 if(typeof scope!=="string"||!/^event-[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(scope))
   throw new Error("Invalid current tournament ID.");
 cfg.draftId=scope;
}
async function draftTournamentIsComplete(){
 const {data,error}=await db.from("elleng_tournaments").select("status").eq("draft_id",cfg.draftId).maybeSingle();
 if(error)throw error;
 return ["complete","completed","archived"].includes(String(data?.status||"").toLowerCase());
}
const bands=["A","B","C","D"];
const bandRanges={A:"0–9",B:"10–17",C:"18–25",D:"26+"};
function bandRange(b){return bandRanges[b]||"—"}
function fresh(){
 const teamCount=Number(cfg?.defaultTeamCount||7);
 const golferCount=Number(cfg?.defaultGolferCount||27);
 return {golfers:Array.from({length:golferCount},()=>({name:"",hcp:"",band:"",team:null})),
 teams:Array.from({length:teamCount},(_,i)=>({name:"Team "+(i+1),captain:"",roster:[]})),
 picks:[],draftType:"snake",draftRules:"banded",timerLength:60,timerEndsAt:null,timerPaused:true,tournamentName:"EllenG Cup",tournamentDate:null};
}
let S=fresh();
function order(n){
 if(S.draftRules==="weighted"&&S.balanceVersion===2&&n>=2){
  if(!globalThis.EllenGCaptainFairness)throw new Error("Captain fairness policy is unavailable.");
  return globalThis.EllenGCaptainFairness.turnAtPick(S,n);
 }
 const teamCount=Math.max(1,S.teams?.length||Number(cfg?.defaultTeamCount||7));
 let r=Math.floor(n/teamCount),p=n%teamCount;
 return S.draftType==="snake"&&r%2?(teamCount-1-p):p;
}
function bandCounts(){let c={A:0,B:0,C:0,D:0};S.golfers.forEach(g=>{if(g.name&&g.participating!==false&&bands.includes(g.band))c[g.band]++});return c}
function tbc(t,b){return S.teams[t].roster.reduce((n,i)=>n+(S.golfers[i]?.band===b),0)}

function totalPicks(){
  const named=S.golfers.filter(g=>g&&g.name&&g.participating!==false).length;
  return named;
}

/*
 Exact roster capacity from the actual draft order.
 This works for any team count / golfer count combination, including uneven totals.
 Example: 27 golfers / 7 snake-draft teams => [3,4,4,4,4,4,4].
*/
function teamCapacity(teamIndex){
  if(S.draftRules==="weighted"&&S.balanceVersion===2){
   if(!globalThis.EllenGCaptainFairness)throw new Error("Captain fairness policy is unavailable.");
   return globalThis.EllenGCaptainFairness.plan(S).capacities[teamIndex]||0;
  }
  const total=totalPicks();
  let count=0;
  for(let n=0;n<total;n++) if(order(n)===teamIndex) count++;
  return count;
}

function teamABCount(teamIndex){
  return (S.teams?.[teamIndex]?.roster||[]).reduce((n,i)=>n+(["A","B"].includes(S.golfers?.[i]?.band)?1:0),0);
}

/*
 Draft balance penalty.
 0 = fully eligible under the normal rank + A/B balancing rules.
 If no remaining golfer has penalty 0, the lowest-penalty remaining rank is allowed.
 This preserves the normal balancing rule but prevents an uneven player/rank mix from
 creating a dead-end where the team on the clock has no legal selection.
*/
function bandPenalty(t,b){
  if(!bands.includes(b)||!S.teams?.[t]) return Number.POSITIVE_INFINITY;
  const bandMin=Math.min(...S.teams.map((_,i)=>tbc(i,b)));
  let penalty=tbc(t,b)-bandMin;
  if(b==="A"||b==="B"){
    const abMin=Math.min(...S.teams.map((_,i)=>teamABCount(i)));
    penalty+=teamABCount(t)-abMin;
  }
  return penalty;
}
function canBand(t,b){
  if(S.draftRules==="weighted"){
    try{return (S.balanceVersion===1||S.balanceVersion===2)&&globalThis.EllenGWeightedDraft.options(S).eligible[t]?.includes(b)===true;}
    catch(error){return false;}
  }
  if(String(S?.draftRules||"banded")==="open") return !!S.teams?.[t];
  if(!bands.includes(b)||!S.teams?.[t])return false;
  const remainingBands=[...new Set(S.golfers.filter(g=>g?.name&&g.participating!==false&&g.team==null&&bands.includes(g.band)).map(g=>g.band))];
  if(!remainingBands.length)return false;
  const best=Math.min(...remainingBands.map(rb=>bandPenalty(t,rb)));
  return bandPenalty(t,b)===best;
}

let latestLoadRequest=0;
async function load(isCurrent=()=>true,onApplied=()=>{}){const request=++latestLoadRequest;let {data,error}=await db.from("elleng_drafts").select("state").eq("id",cfg.draftId).single();if(error){if(request===latestLoadRequest)throw error;return S}if(request===latestLoadRequest&&isCurrent()){S={...fresh(),...data.state};onApplied()}return S}
async function save(){let {error}=await db.from("elleng_drafts").upsert({id:cfg.draftId,state:S,updated_at:new Date().toISOString()});if(error)throw error}
function subscribe(cb){
 // Optional session guard: a disposed captain listener must not update state or status.
 const isCurrent=typeof cb.isCurrent==='function'?()=>cb.isCurrent():()=>true;
 let connectionEpoch=0,connected=false;
 const channel=db.channel("elleng-"+cfg.draftId)
  .on("postgres_changes",{event:"*",schema:"public",table:"elleng_drafts",filter:"id=eq."+cfg.draftId},async()=>{
   const epoch=connectionEpoch;
   if(!connected||!isCurrent())return;
   // A remote pick may have changed the active turn. Freeze stale local choices
   // until the authoritative snapshot is applied and the UI re-renders.
   document.querySelectorAll("[data-p]").forEach(button=>button.disabled=true);
   // A realtime notification means the visible draft is stale until catch-up.
   // Disable programmatic picks too: captain eligibility checks the LIVE status,
   // not just whether a button is disabled.
   const pendingIndicator=document.getElementById("connection");
   if(pendingIndicator){pendingIndicator.textContent="SYNCING";pendingIndicator.className="offline"}
   const pendingStrip=document.getElementById("draftStatusStrip");
   if(pendingStrip){pendingStrip.classList.remove("status-live","status-offline");pendingStrip.classList.add("status-connecting")}
   // A response started before disconnect must not overwrite the in-memory draft.
   try{let applied=false;await load(()=>epoch===connectionEpoch&&connected&&isCurrent(),()=>{applied=true});if(epoch!==connectionEpoch||!connected||!isCurrent()||!applied)return;
    // Only an applied authoritative refresh may restore LIVE after a transient error.
    const indicator=document.getElementById("connection");
    if(indicator){indicator.textContent="LIVE";indicator.className="online"}
    const strip=document.getElementById("draftStatusStrip");
    if(strip){strip.classList.remove("status-connecting","status-offline");strip.classList.add("status-live")}
    cb()}catch(e){
    if(epoch!==connectionEpoch||!connected||!isCurrent())return;
    globalThis.EllenGHealth?.report("draft_sync_failed");console.error("Draft realtime refresh failed",e);
    const indicator=document.getElementById("connection");
    if(indicator){indicator.textContent="SYNC ERROR";indicator.className="offline"}
    document.querySelectorAll("[data-p]").forEach(button=>button.disabled=true);
    const statusStrip=document.getElementById("draftStatusStrip");
    if(statusStrip){statusStrip.classList.remove("status-live","status-connecting");statusStrip.classList.add("status-offline")}
   }
  })
  .subscribe(async st=>{
   if(!isCurrent())return;
   const epoch=++connectionEpoch;
   connected=st==="SUBSCRIBED";
   const el=document.getElementById("connection");
   if(el){
    el.textContent=st==="SUBSCRIBED"?"SYNCING":st==="CHANNEL_ERROR"||st==="TIMED_OUT"||st==="CLOSED"?"RECONNECTING":"CONNECTING";
    el.className="offline";
   }
   // Keep pick controls disabled while reconnect catch-up is pending; the
   // authoritative refresh callback will render and re-enable eligible picks.
   document.querySelectorAll("[data-p]").forEach(button=>button.disabled=true);
   const strip=document.getElementById("draftStatusStrip");
   if(strip){
    strip.classList.remove("status-live","status-connecting","status-offline");
    strip.classList.add(st==="SUBSCRIBED"?"status-connecting":st==="CHANNEL_ERROR"||st==="TIMED_OUT"||st==="CLOSED"?"status-offline":"status-connecting");
   }
   // Catch up after subscription/reconnection: changes during the outage
   // cannot be recovered from a fresh Postgres Changes subscription alone.
   if(st==="SUBSCRIBED"){
    try{let applied=false;await load(()=>epoch===connectionEpoch&&connected&&isCurrent(),()=>{applied=true});
     if(epoch!==connectionEpoch||!connected||!isCurrent()||!applied)return;
     if(el){el.textContent="LIVE";el.className="online"}
     if(strip){strip.classList.remove("status-connecting","status-offline");strip.classList.add("status-live")}
     cb()
    }catch(e){
     if(epoch!==connectionEpoch||!connected||!isCurrent())return;
     globalThis.EllenGHealth?.report("draft_sync_failed");console.error("Draft resubscription refresh failed",e);
     if(el){el.textContent="SYNC ERROR";el.className="offline"}
     document.querySelectorAll("[data-p]").forEach(button=>button.disabled=true);
     if(strip){strip.classList.remove("status-live","status-connecting");strip.classList.add("status-offline")}
    }
   }
  });
 return channel;
}
function remaining(){if(S.timerPaused||!S.timerEndsAt)return S.timerLength;return Math.max(0,Math.ceil((new Date(S.timerEndsAt)-Date.now())/1000))}
function esc(x){return String(x??"").replace(/[&<>"']/g,m=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[m]))}

