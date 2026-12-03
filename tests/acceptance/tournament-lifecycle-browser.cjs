const assert = require('node:assert/strict');
const { chromium, devices } = require('playwright');
const { readFileSync } = require('node:fs');
const path = require('node:path');

const origin = 'http://127.0.0.1:8765';
const api = 'http://127.0.0.1:8766';
const legacy = 'elleng-cup-live';
const first = 'event-12345678-1111-4111-8111-123456789012';
const next = 'event-12345678-1111-4111-8111-123456789013';
const userId = '11111111-1111-4111-8111-111111111111';
const token = [Buffer.from('{"alg":"HS256","typ":"JWT"}').toString('base64url'),Buffer.from(JSON.stringify({
  sub:userId,role:'authenticated',aud:'authenticated',exp:Math.floor(Date.now()/1000)+3600
})).toString('base64url'),'fixture'].join('.');
const golfer = {id:userId,email:'golfer@example.test',aud:'authenticated',role:'authenticated',app_metadata:{},user_metadata:{}};
const title = {[legacy]:'Legacy Event',[first]:'Completed Example Cup',[next]:'Next Example Cup'};
let phase = 'live';
const seen = [];

function eventStatus(id) {
  if (id === legacy || (id === first && phase !== 'live')) return 'archived';
  return id === first ? 'live' : 'setup';
}

async function main() {
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({...devices['iPhone 13'],serviceWorkers:'block'});
    await context.route('**/*', async route => {
      const url = new URL(route.request().url());
      const headers = {'access-control-allow-origin':origin,'access-control-allow-methods':'GET,POST,PATCH,OPTIONS',
        'access-control-allow-headers':route.request().headers()['access-control-request-headers']||'*'};
      const json = body => route.fulfill({contentType:'application/json',body:JSON.stringify(body),headers});
      if(url.origin===origin && url.pathname.endsWith('/config.js'))
        return route.fulfill({contentType:'application/javascript',body:'window.ELLENG_CONFIG='+JSON.stringify({supabaseUrl:api,supabaseAnonKey:'fixture',draftId:'elleng-cup'})});
      if(url.hostname==='cdn.jsdelivr.net'&&url.pathname.includes('supabase-js'))
        return route.fulfill({contentType:'application/javascript',body:readFileSync(path.join(__dirname,'node_modules/@supabase/supabase-js/dist/umd/supabase.js'))});
      if(url.origin===origin)return route.continue();
      if(url.origin!==api)return route.abort();
      if(route.request().method()==='OPTIONS')return route.fulfill({status:204,headers});
      if(url.pathname.includes('/auth/v1/token'))return json({user:golfer,access_token:token,refresh_token:'fixture',expires_in:3600,token_type:'bearer'});
      if(url.pathname==='/auth/v1/user')return json(golfer);
      if(url.pathname.endsWith('elleng_current_tournament'))return json(phase==='complete'?null:{scoring_id:phase==='live'?first:next});
      if(url.pathname.endsWith('elleng_completed_tournaments'))return json(phase==='live'?[]:[{tournament_id:first,draft_id:first,name:title[first],event_date:'2026-12-04'}]);
      if(url.pathname.endsWith('/elleng_tournaments')){
        const id=(url.searchParams.get('id')||url.searchParams.get('draft_id')||'').replace(/^eq\./,'');
        const scope=id==='elleng-cup'?legacy:id;
        seen.push(['tournament',scope]);
        const row={id:scope,draft_id:scope===legacy?'elleng-cup':scope,name:title[scope],status:eventStatus(scope),
          team_count:2,hole_pars:Array(18).fill(4),gator_revealed:false,updated_at:'2026-12-04T00:00:00Z'};
        return json(row);
      }
      if(url.pathname.endsWith('/elleng_drafts')){
        const id=(url.searchParams.get('id')||'').replace(/^eq\./,'');
        const scope=id==='elleng-cup'?legacy:id;
        seen.push(['draft',scope]);
        const state={golfers:scope===first?[{name:'Historical Test Golfer',team:0,participating:true}]:[],
          teams:scope===next?[]:[{name:'Historical Test Team',roster:[0]},{name:'Historical Team Two',roster:[]}],
          picks:[],teamCountConfirmed:scope===first,playFormatConfirmed:scope===first};
        return json({id,owner_id:'different-owner',state,tournament_name:title[scope],tournament_date:'2026-12-04',updated_at:'2026-12-04T00:00:00Z'});
      }
      if(url.pathname.endsWith('/elleng_team_scores')){
        const scope=(url.searchParams.get('tournament_id')||'').replace(/^eq\./,'');
        seen.push(['scores',scope]);
        return json(scope===first?[{hole:1,team_index:0,score:4},{hole:1,team_index:1,score:5}]:[]);
      }
      if(url.pathname.endsWith('/player-profile'))return json({linked:false});
      if(url.pathname.endsWith('/player-public-roster'))return json({players:[]});
      if(url.pathname.endsWith('/elleng_golfer_directory'))return json(null);
      return json([]);
    });
    const page = await context.newPage();
    page.on('pageerror', error => console.error(error.message));
    await page.goto(origin+'/scoring.html');
    await page.locator('#email').fill('golfer@example.test');
    await page.locator('#password').fill('SyntheticLogin123!');
    await page.locator('#loginBtn').click();
    async function openHome() {
      await page.locator('#hubScoring').waitFor({state:'visible',timeout:15000}).catch(async error => {
        console.error('Page failed to reach the menu:',await page.locator('#loginMsg').textContent());throw error;
      });
      await page.locator('#hubScoring').click();
      await page.locator('#homeView').waitFor({state:'visible'});
    }
    await openHome();
    assert.ok(seen.some(([key,id])=>key==='scores'&&id===first));
    phase='complete';
    await page.reload();
    await openHome();
    assert.equal((await page.locator('#homeHolesComplete').textContent()).trim(),'0 / 18');
    assert.equal((await page.locator('#homeTeamCount').textContent()).trim(),'0');
    phase='next';
    await page.reload();
    await openHome();
    assert.ok(seen.some(([key,id])=>key==='scores'&&id===next));
    await page.locator('#mobileMoreBtn').click();
    await page.locator('[data-more-view="history"]').click();
    await page.getByRole('link',{name:/Completed Example Cup/}).click();
    await page.locator('#historyResultContent h3').waitFor({state:'visible'});
    const history=await page.locator('#historyResultContent').textContent();
    assert.match(history,/Historical Test Golfer/);
    assert.match(history,/4 strokes/);
    assert.equal(await page.locator('#app').isVisible(),false);
    console.log('Mobile sign-in, live scope, empty slate, next event and completed History passed with fixture responses.');
  } finally { await browser.close(); }
}
main().catch(e=>{console.error(e);process.exitCode=1;});
