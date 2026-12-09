'use strict';
const { createServer } = require('node:http');
const { readFileSync } = require('node:fs');
const { resolve, extname } = require('node:path');

const root = resolve(__dirname,'../..');
const sdk = readFileSync(require.resolve('@supabase/supabase-js/package.json').replace(/package\.json$/, 'dist/umd/supabase.js'));
const owner = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const users = ['commissioner','golfer1','golfer2','reserve','legacy'].map((name,i)=>({
  id:i===0?owner:`11111111-1111-4111-8111-${String(i).padStart(12,'0')}`,
  aud:'authenticated',role:'authenticated',email:name+'@example.test',app_metadata:{},user_metadata:{}
}));
const scope = 'event-12345678-1111-4111-8111-123456789012';
const legacy = 'elleng-cup-live';
const profiles = Array.from({length:45},(_,i)=>({
  id:String(i+1), name:i===44?'Preview Reserve Golfer':`Preview Golfer ${i+1}`,
  player_user_id:i===0?users[1].id:i===1?users[2].id:i===44?users[3].id:null,
  band:'AAABBBBBBCCCCCCCCCCCCCCCCCCDDDD'[i]||'',
  handicap:i<3?'0':i<9?'13.4':i<27?'21.2':i<31?'31.1':''
}));
const roster=profiles.slice(0,20).map((g,i)=>({name:g.name,team:i<10?0:1,directoryId:g.id, band:g.band,hcp:g.handicap,participating:true}));
const teams=[0,1].map(team=>({name:`Preview Team ${team+1}`,roster:roster.map((g,i)=>g.team===team?i:null).filter(i=>i!==null)}));
const events=[
  {id:legacy,draft_id:'elleng-cup',name:'Preview Archived Cup',status:'archived',state:{golfers:[],teams:[],picks:[]}},
  {id:scope,draft_id:scope,name:'Preview Live Cup',status:'live',state:{golfers:roster,teams,picks:[],playFormat:'shamble_points',teamCountConfirmed:true,playFormatConfirmed:true}}
];
const scores=[];
const future=[];
const baseTournament={team_count:2,hole_pars:Array(18).fill(4),gator_revealed:true,gator_hole:7,updated_at:'2026-12-08T00:00:00Z'};
const token = user => [Buffer.from('{"alg":"HS256","typ":"JWT"}').toString('base64url'),Buffer.from(JSON.stringify({
  sub:user.id,role:'authenticated',aud:'authenticated',exp:Math.floor(Date.now()/1000)+3600
})).toString('base64url'),'fixture'].join('.');
const eventDate = new Date(Date.now()+86400000*14).toISOString().slice(0,10);

function createPreview() {
  return createServer(async (req,res)=>{
    const url=new URL(req.url,'http://localhost');
    const route=url.pathname;
    const send=(status,content,type='application/json')=>{
      res.writeHead(status,{'content-type':type,'cache-control':'no-store',
        'content-security-policy':"connect-src 'self'; script-src 'self' 'unsafe-inline'; worker-src 'none'","content-range":'0-0/0'});
      res.end(type==='application/json'?JSON.stringify(content):content);
    };
    const json=(data,status=200)=>send(status,data);
    if(route==='/config.js')return send(200,"window.ELLENG_CONFIG={supabaseUrl:location.origin,supabaseAnonKey:'isolated-fixture',draftId:'elleng-cup'};",'application/javascript');
    if(route==='/preview-sdk.js')return send(200,sdk,'application/javascript');
    if(route==='/service-worker.js')return send(404,'','text/plain');
    if(!/^\/(auth|rest|functions)\/v1\//.test(route)){
      const file=route==='/'||route==='/scoring'?'/scoring.html':route;
      if(!/^\/[a-zA-Z0-9_.-]+$/.test(file)||!['.html','.js','.css','.png','.jpg','.jpeg','.webmanifest','.wav'].includes(extname(file)))return send(404,'','text/plain');
      try{
        const ext=extname(file);
        let data=readFileSync(root+file);
        if(ext==='.html')data=data.toString().replaceAll('https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2','/preview-sdk.js');
        return send(200,data,{'.html':'text/html','.js':'application/javascript','.css':'text/css','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.wav':'audio/wav','.webmanifest':'application/manifest+json'}[ext]);
      }catch{return send(404,'','text/plain')}
    }
    let input='';
    for await(const chunk of req)input+=chunk;
    const body=input?JSON.parse(input):{};
    const user=users.find(u=>req.headers.authorization===`Bearer ${tokenForRequest(req,u)}`);
    const profile=profiles.find(g=>g.player_user_id===user?.id);
    const rpc=route.split('/').at(-1);
    const rowId=key=>(url.searchParams.get(key)||'').replace(/^eq\./,'');
    if(route==='/auth/v1/token'){
      const auth=users.find(u=>u.email===body.email&&body.password==='EllenGPreview2026!');
      return auth?json({user:auth,access_token:token(auth),refresh_token:'preview',expires_in:3600,token_type:'bearer'}):json({message:'Invalid preview credentials'},400);
    }
    if(route==='/auth/v1/user')return json(user||{},user?200:401);
    if(route==='/auth/v1/logout')return json({});
    if(!user)return json({message:'Sign in with a preview account'},401);
    if(rpc==='elleng_my_golfer_profile'){
      if(user===users[4])return json({...profiles[44],band:'C',photo_url:'/gator.png',read_only:true});
      return json(profile?{...profile,photo_url:'/gator.png'}:null);
    }
    if(rpc==='elleng_tournament_announcements')return json([
      ...events.filter(e=>e.status==='live').map(e=>({title:e.name,event_date:eventDate,scoring_id:e.id,is_live:true})),
      ...future.map(e=>({title:e.title,event_date:e.event_date,scoring_id:null,is_live:false}))
    ]);
    if(rpc==='elleng_completed_tournaments')return json(events.filter(e=>['archived','complete'].includes(e.status)).map(e=>({
      tournament_id:e.id,draft_id:e.draft_id,name:e.name,event_date:'2026-11-20'
    })));
    if(rpc==='elleng_create_future_event'&&user.id===owner){
      const id='preview-event-'+(future.length+1);
      future.push({id,title:body.p_title,event_date:body.p_event_date});
      return json(id);
    }
    if(rpc==='elleng_save_state_if_fresh'&&user.id===owner){
      const event=events.find(e=>e.draft_id===body.p_draft_id);
      if(!event)return json({message:'Draft unavailable'},404);
      event.state=body.p_state;
      return json({state:event.state,updated_at:new Date().toISOString()});
    }
    if(rpc==='elleng_future_events')return json(future);
    if(rpc==='elleng_future_draft_roster')return json([]);
    if(rpc==='elleng_tournaments'||rpc==='elleng_drafts'){
      const found=events.find(e=>e.id===rowId('id')||e.draft_id===rowId('id')||e.draft_id===rowId('draft_id'));
      if(req.method==='PATCH'&&found&&user.id===owner)Object.assign(found,body);
      const row=found&&{...baseTournament,...found,id:rpc==='elleng_drafts'?found.draft_id:found.id,
        owner_id:owner,tournament_name:found.name,tournament_date:found.tournament_date||eventDate};
      return json(row||null);
    }
    if(rpc==='elleng_golfer_directory'){
      if(rowId('player_user_id'))return json(profile?[profile]:[]);
      return json(user.id===owner?profiles:[]);
    }
    if(rpc==='elleng_player_hole_scores'){
      const rows=scores.filter(row=>row.tournament_id===rowId('tournament_id'));
      res.writeHead(200,{'content-type':'application/json','content-range':rows.length?`0-${rows.length-1}/${rows.length}`:'*/0'});
      return res.end(JSON.stringify(rows));
    }
    if(rpc==='player-profile'){
      const index=body.draft_id===scope?roster.findIndex(g=>g.directoryId===profile?.id):-1;
      return json({linked:index>=0,golfer_index:index,must_change_password:false});
    }
    if(rpc==='player-admin')return body.action==='list'?json({accounts:[]}):json({error:'Unsupported preview action'},403);
    if(rpc==='player-public-roster')return json({players:profiles.map(g=>({
      displayName:g.name,band:g.band,handicap:g.handicap,directoryOnly:true,participating:false,golferIndex:null
    }))});
    if(rpc==='golfer-handicap'&&profile){
      if(body.action==='update_handicap'){
        profile.handicap=body.handicap;profile.band=body.band;
        return json({...profile,directory:true,golfer_name:profile.name});
      }
      const index=roster.findIndex(g=>g.directoryId===profile.id);
      if(index<0||body.tournament_id!==scope||events[1].status!=='live')return json({error:'Scoring unavailable'},403);
      const row={tournament_id:scope,golfer_index:index,team_index:roster[index].team,hole:body.hole,score:Number(body.score)};
      const old=scores.findIndex(x=>x.hole===row.hole&&x.golfer_index===index);
      if(old>=0)scores.splice(old,1);
      if(body.score!=='')scores.push(row);
      return json({mode:'player_shamble'});
    }
    return json([]);
  });
}

function tokenForRequest(req,user){
  const value=req.headers.authorization?.slice(7)||'';
  try{
    const claims=JSON.parse(Buffer.from(value.split('.')[1],'base64url'));
    return claims.sub===user.id&&value.endsWith('.fixture')?value:null;
  }catch{return null;}
}

if(require.main===module)createPreview().listen(Number(process.env.ELLENG_PREVIEW_PORT||3000),'0.0.0.0');
module.exports={createPreview};
