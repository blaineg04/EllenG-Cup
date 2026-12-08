import { createClient } from "npm:@supabase/supabase-js@2";

const cors={"Access-Control-Allow-Origin":"*","Access-Control-Allow-Headers":"authorization, x-client-info, apikey, content-type","Access-Control-Allow-Methods":"POST, OPTIONS"};
const json=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:{...cors,"Content-Type":"application/json"}});
const norm=(v:unknown)=>String(v||"").trim().toLowerCase();
const clean=(v:unknown)=>norm(v).normalize("NFKD").replace(/[\u0300-\u036f]/g,"").replace(/[^a-z0-9]/g,"");
const DOMAIN="@players.ellengcup.app";
const bandFromHandicap=(n:number)=>n<=9?"A":n<=17?"B":n<=25?"C":"D";

Deno.serve(async(req:Request)=>{
  if(req.method==="OPTIONS") return new Response("ok",{headers:cors});
  if(req.method!=="POST") return json({error:"Method not allowed"},405);
  try{
    const url=Deno.env.get("SUPABASE_URL")!;
    const anon=Deno.env.get("SUPABASE_ANON_KEY")!;
    const serviceKey=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const auth=req.headers.get("Authorization")||"";
    const userClient=createClient(url,anon,{global:{headers:{Authorization:auth}},auth:{persistSession:false,autoRefreshToken:false}});
    const admin=createClient(url,serviceKey,{auth:{persistSession:false,autoRefreshToken:false}});
    const {data:{user},error:userError}=await userClient.auth.getUser();
    if(userError||!user) return json({error:"Commissioner sign-in required."},401);

    const body=await req.json().catch(()=>({}));
    const draftId=String(body?.draft_id||"elleng-cup");
    const action=String(body?.action||"create_or_update");
    if(action==="change_directory_password"){
      const password=String(body?.password||"");
      const size=new TextEncoder().encode(password).length;
      if(size<8||size>72||password==="golf01"||password.startsWith("EG-"))
        return json({error:"Choose a new password of 8–72 characters."},400);
      if(user.app_metadata?.directory_password_pending!==true)
        return json({error:"No temporary directory password is pending."},403);
      const {data:entry,error:entryError}=await admin.from("elleng_golfer_directory")
        .select("id").eq("player_user_id",user.id).maybeSingle();
      if(entryError)throw entryError;
      if(!entry)return json({error:"Directory login not found."},403);
      const {error}=await admin.auth.admin.updateUserById(user.id,{
        password,app_metadata:{directory_password_pending:false}
      });
      if(error)return json({error:"Unable to change password. Choose a different password and try again."},400);
      return json({ok:true});
    }

    const {data:draft,error:draftError}=await admin.from("elleng_drafts").select("owner_id,state").eq("id",draftId).single();
    if(draftError||!draft) return json({error:"Draft not found."},404);
    if(draft.owner_id!==user.id) return json({error:"Commissioner access required."},403);
    const golfers=Array.isArray(draft.state?.golfers)?draft.state.golfers:[];

    if(action==="create_directory_login"||action==="create_directory_temporary_login"){
      const temporary=action==="create_directory_temporary_login";
      if(draftId!=="elleng-cup") return json({error:"Invalid directory scope."},400);
      const id=String(body?.directory_id||"");
      let username=clean(body?.username);
      let password=String(body?.password||"");
      const bytes=new TextEncoder().encode(password).length;
      if(!/^[0-9a-f-]{36}$/i.test(id)||(!temporary&&(username.length<2||username.length>64||bytes<8||bytes>72))) return json({error:"Invalid directory ID, username or password."},400);
      const {data:entry,error:readError}=await admin.from("elleng_golfer_directory").select("id,name,player_user_id").eq("id",id).eq("owner_id",user.id).maybeSingle();
      if(readError) throw readError;
      if(!entry) return json({error:"Directory golfer not found."},404);
      if(entry.player_user_id) return json({error:"Golfer already has a login."},409);
      // Create only: never adopt or reset an existing Auth identity.
      if(temporary){
        const parts=String(entry.name||"").trim().split(/\s+/);
        username=(clean(parts.length>1?parts[0][0]+parts.at(-1):parts[0]).slice(0,55)||"player");
        if(username.length<2)username="player"+username;
        password="EG-"+crypto.randomUUID().replaceAll("-","")+"a1!";
      }
      const base=username;
      let newId="";
      for(let attempt=0;attempt<(temporary?25:1);attempt++){
        username=attempt===0?base:base+(attempt+1);
        const {data:created,error}=await admin.auth.admin.createUser({
          email:username+DOMAIN,password,email_confirm:true,
          ...(temporary?{app_metadata:{directory_password_pending:true}}:{})
        });
        if(created?.user&&!error){newId=created.user.id;break;}
        if(!temporary||!["email_exists","user_already_exists"].includes(error?.code||""))break;
      }
      if(!newId)return json({error:"Unable to create a new directory login."},409);
      const {data:linked,error:linkError}=await admin.from("elleng_golfer_directory").update({player_user_id:newId,updated_at:new Date().toISOString()}).eq("id",id).eq("owner_id",user.id).is("player_user_id",null).select("id").maybeSingle();
      if(linkError||!linked){
        // Do not delete on ambiguous database errors: the write may have succeeded.
        if(!linkError) await admin.auth.admin.deleteUser(newId);
        return json({error:"Login linking could not be confirmed. Commissioner review required."},409);
      }
      return json({ok:true,username,user_id:newId,...(temporary?{temporary_password:password}:{})});
    }

    if(["get_directory_account","update_directory_profile","reset_directory_password"].includes(action)){
      if(draftId!=="elleng-cup")return json({error:"Invalid directory scope."},400);
      const id=String(body?.directory_id||"");
      if(!/^[0-9a-f-]{36}$/i.test(id))return json({error:"Invalid golfer ID."},400);
      const {data:entry,error:entryError}=await admin.from("elleng_golfer_directory")
        .select("id,player_user_id").eq("owner_id",user.id).eq("id",id).maybeSingle();
      if(entryError)throw entryError;
      if(!entry)return json({error:"Directory golfer not found."},404);
      if(action==="update_directory_profile"){
        const name=String(body?.name||"").trim();
        const handicap=String(body?.handicap??"").trim();
        const photo_url=String(body?.photo_url??"").trim();
        const number=Number(handicap);
        const band=handicap&&Number.isFinite(number)?bandFromHandicap(number):String(body?.band||"");
        if(!name||name.length>160||!["","A","B","C","D"].includes(band)||
           (handicap&&(!Number.isFinite(number)||number<0||number>54))||
           photo_url.length>2048||(photo_url&&!/^https?:\/\//i.test(photo_url)))
          return json({error:"Check the name, handicap, band and photo URL."},400);
        const {error}=await admin.from("elleng_golfer_directory")
          .update({name,handicap,band,photo_url,updated_at:new Date().toISOString()})
          .eq("id",id).eq("owner_id",user.id);
        if(error?.code==="23505")return json({error:"A golfer with that name already exists."},409);
        if(error)throw error;
        return json({ok:true});
      }
      if(!entry.player_user_id)return json({error:"No login linked."},404);
      const {data:linked,error}=await admin.auth.admin.getUserById(entry.player_user_id);
      if(error||!linked?.user?.email?.endsWith(DOMAIN))return json({error:"Player login unavailable."},404);
      const username=linked.user.email.slice(0,-DOMAIN.length);
      if(action==="get_directory_account")return json({ok:true,username});
      // Legacy accounts retain their own password-management path.
      const {data:legacy,error:legacyError}=await admin.from("elleng_player_accounts")
        .select("user_id").eq("draft_id",draftId).eq("user_id",entry.player_user_id).maybeSingle();
      if(legacyError)throw legacyError;
      if(legacy)return json({error:"Use the existing player card to reset this login."},409);
      const temporary_password="golf01";
      const {error:resetError}=await admin.auth.admin.updateUserById(entry.player_user_id,{
        password:temporary_password,app_metadata:{directory_password_pending:true}
      });
      if(resetError)throw resetError;
      return json({ok:true,username,temporary_password});
    }

    if(action==="list"){
      const {data,error}=await admin.from("elleng_player_accounts").select("golfer_index,user_id,username,display_name,photo_url,must_change_password").eq("draft_id",draftId).order("golfer_index");
      if(error) throw error;
      return json({ok:true,accounts:(data||[]).map((r:any)=>({golfer_index:Number(r.golfer_index),user_id:r.user_id,username:String(r.username||""),display_name:String(r.display_name||""),photo_url:String(r.photo_url||""),must_change_password:!!r.must_change_password}))});
    }

    if(action==="patch_players"){
      const raw=Array.isArray(body?.patches)?body.patches:[];
      if(!raw.length) return json({error:"No player changes were supplied."},400);
      const patches:any[]=[];
      for(const item of raw){
        const index=Number(item?.index);
        if(!Number.isInteger(index)||index<0||index>=golfers.length) return json({error:"Invalid golfer index."},400);
        const src=item?.patch&&typeof item.patch==="object"?item.patch:{};
        const patch:any={};
        if("name" in src){const name=String(src.name||"").trim();if(!name)return json({error:`Player ${index+1} needs a name.`},400);patch.name=name;}
        if("hcp" in src){const h=String(src.hcp??"").trim();if(h!==""){const n=Number(h);if(!Number.isFinite(n)||n<0||n>54)return json({error:`Handicap for player ${index+1} must be 0–54.`},400);patch.hcp=h;patch.band=bandFromHandicap(n);}else patch.hcp="";}
        if("band" in src && !("hcp" in src && String(src.hcp??"").trim()!=="")){const b=String(src.band||"").toUpperCase();if(!["A","B","C","D"].includes(b))return json({error:`Invalid band for player ${index+1}.`},400);patch.band=b;}
        if("team" in src){const t=src.team;if(t===null||t===""||t===undefined)patch.team=null;else{const n=Number(t);const teamCount=Array.isArray(draft.state?.teams)?draft.state.teams.length:0;if(!Number.isInteger(n)||n<0||n>=teamCount)return json({error:`Invalid team for player ${index+1}.`},400);patch.team=n;}}
        if("photo_url" in src)patch.photo_url=String(src.photo_url||"").trim();
        patches.push({index,patch});
      }
      const {data,error}=await admin.rpc("elleng_patch_players_atomic",{p_draft_id:draftId,p_patches:patches});
      if(error) throw error;
      return json({ok:true,state:data});
    }

    if(action==="update_registered_name"){
      const index=Number(body?.golfer_index);
      const name=String(body?.display_name||"").trim().replace(/\\s+/g," ");
      if(!Number.isInteger(index)||index<0) return json({error:"Invalid account index."},400);
      if(name.length<2||name.length>100) return json({error:"Enter a full name (2–100 characters)."},400);
      const {data:updated,error}=await admin.from("elleng_player_accounts").update({display_name:name,updated_at:new Date().toISOString()}).eq("draft_id",draftId).eq("golfer_index",index).select("golfer_index").maybeSingle();
      if(error)throw error;
      if(!updated)return json({error:"Registered account not found."},404);
      return json({ok:true,display_name:name});
    }

    if(action==="update_registered_photo"){
      const index=Number(body?.golfer_index);
      const photoUrl=String(body?.photo_url||"").trim();
      if(!Number.isInteger(index)||index<0) return json({error:"Invalid account index."},400);
      if(photoUrl.length>2048||!/^https:\/\//i.test(photoUrl)) return json({error:"A valid HTTPS photo URL is required."},400);
      const {data:updated,error}=await admin.from("elleng_player_accounts").update({photo_url:photoUrl,updated_at:new Date().toISOString()}).eq("draft_id",draftId).eq("golfer_index",index).select("golfer_index").maybeSingle();
      if(error)throw error;
      if(!updated)return json({error:"Registered account not found."},404);
      return json({ok:true,photo_url:photoUrl});
    }

    if(action==="reset_registered_password"){
      const index=Number(body?.golfer_index);
      const password=String(body?.password||"");
      if(!Number.isInteger(index)||index<0) return json({error:"Invalid account index."},400);
      if(password.length<6) return json({error:"Password must be at least 6 characters."},400);
      const {data:account,error:accountError}=await admin.from("elleng_player_accounts").select("user_id,username").eq("draft_id",draftId).eq("golfer_index",index).maybeSingle();
      if(accountError) throw accountError;
      if(!account?.user_id) return json({error:"Registered account not found."},404);
      const {error:resetError}=await admin.auth.admin.updateUserById(account.user_id,{password});
      if(resetError) throw resetError;
      const {error:flagError}=await admin.from("elleng_player_accounts").update({must_change_password:true,updated_at:new Date().toISOString()}).eq("draft_id",draftId).eq("golfer_index",index).eq("user_id",account.user_id);
      if(flagError) throw flagError;
      return json({ok:true,username:account.username,must_change_password:true});
    }

    const golferIndex=Number(body?.golfer_index);
    if(!Number.isInteger(golferIndex)||golferIndex<0||!golfers[golferIndex]||!String(golfers[golferIndex].name||"").trim()) return json({error:"Choose a valid golfer."},400);
    const golfer=golfers[golferIndex];

    if(action==="unlink"){
      const {error}=await admin.from("elleng_player_accounts").delete().eq("draft_id",draftId).eq("golfer_index",golferIndex);
      if(error) throw error;
      return json({ok:true,message:"Player login link removed. The Auth user account was not deleted."});
    }

    if(draftId!=="elleng-cup"||golfer.directoryId)
      return json({error:"Use the golfer’s permanent directory login."},409);
    const createMissing=action==="create_missing_login";
    if(createMissing){
      const {data:existing,error:existingError}=await admin.from("elleng_player_accounts")
        .select("user_id").eq("draft_id",draftId).eq("golfer_index",golferIndex).maybeSingle();
      if(existingError)throw existingError;
      if(existing?.user_id)return json({error:"Golfer already has a login."},409);
    }

    const username=clean(body?.username);
    const password=String(body?.password||"");
    if(username.length<2) return json({error:"Username must be at least 2 letters or numbers."},400);
    if(password.length<6) return json({error:"Password must be at least 6 characters."},400);
    const {data:clash,error:clashError}=await admin.from("elleng_player_accounts").select("golfer_index").eq("draft_id",draftId).eq("username",username).maybeSingle();
    if(clashError) throw clashError;
    if(clash&&Number(clash.golfer_index)!==golferIndex) return json({error:"That username is already being used."},409);

    const email=`${username}${DOMAIN}`;
    let authUser:any=null;
    for(let page=1;page<=10&&!authUser;page++){
      const {data,error}=await admin.auth.admin.listUsers({page,perPage:1000});
      if(error) throw error;
      authUser=data.users.find((u:any)=>norm(u.email)===email)||null;
      if(data.users.length<1000) break;
    }
    if(authUser){
      if(createMissing)return json({error:"That login already exists. Use the existing account."},409);
      const {data,error}=await admin.auth.admin.updateUserById(authUser.id,{password,email_confirm:true});
      if(error) throw error;
      authUser=data.user;
    }else{
      const {data,error}=await admin.auth.admin.createUser({email,password,email_confirm:true});
      if(error) throw error;
      authUser=data.user;
    }

    const account={draft_id:draftId,golfer_index:golferIndex,user_id:authUser.id,email,username,must_change_password:true,updated_at:new Date().toISOString()};
    if(createMissing){
      const {data:filled,error:fillError}=await admin.from("elleng_player_accounts").update(account)
        .eq("draft_id",draftId).eq("golfer_index",golferIndex).is("user_id",null).select("golfer_index").maybeSingle();
      const insertError=!fillError&&!filled?(await admin.from("elleng_player_accounts").insert(account)).error:null;
      if(fillError||insertError){
        // Only this request's new Auth user can reach this branch.
        await admin.auth.admin.deleteUser(authUser.id);
        throw fillError||insertError;
      }
    }else{
      const {error:upsertError}=await admin.from("elleng_player_accounts")
        .upsert(account,{onConflict:"draft_id,golfer_index"});
      if(upsertError) throw upsertError;
    }
    return json({ok:true,username,user_id:authUser.id,golfer_name:String(golfer.name||""),must_change_password:true,message:"Player login is ready."});
  }catch(e){
    console.error(e);
    return json({error:e instanceof Error?e.message:"Unexpected error."},400);
  }
});