'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readFileSync } = require('node:fs');
const { stripTypeScriptTypes } = require('node:module');
const source = stripTypeScriptTypes(readFileSync('supabase/functions/player-admin/index.ts','utf8').replace(/^import .*;\n/,''));

test('automatic legacy login creation cannot reset a preexisting Auth identity', async () => {
  let handler;
  const owner = {id:'owner'};
  const admin = {
    from(table){
      const query = {
        select:()=>query, eq:()=>query,
        single:async()=>({data:{owner_id:owner.id,state:{golfers:[{name:'Test Golfer'}]}}}),
        maybeSingle:async()=>({data:null}),
        upsert:()=>assert.fail('Existing identity must not be reassigned')
      };
      assert.ok(['elleng_drafts','elleng_player_accounts'].includes(table));
      return query;
    },
    auth:{admin:{
      listUsers:async()=>({data:{users:[{id:'existing',email:'testgolfer@players.ellengcup.app'}]}}),
      updateUserById:()=>assert.fail('Existing password must not be changed'),
      createUser:()=>assert.fail('Existing login must not be recreated')
    }}
  };
  vm.runInNewContext(source,{
    Request,Response,console,TextEncoder,
    createClient:(_url,_key,opts)=>opts.global ? {auth:{getUser:async()=>({data:{user:owner}})}} : admin,
    Deno:{env:{get:()=> 'fixture'},serve:fn=>{handler=fn;}}
  });
  async function request(draft_id){
    return handler(new Request('https://isolated.invalid',{method:'POST',body:JSON.stringify({
      action:'create_missing_login',draft_id,golfer_index:0,username:'testgolfer',password:'SyntheticPass123!'
    })}));
  }
  assert.equal((await request('elleng-cup')).status,409);
  assert.equal((await request('event-synthetic')).status,409);
});
