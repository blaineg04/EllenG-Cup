'use strict';
const assert = require('node:assert/strict');
const { chromium, devices } = require('../visual/node_modules/playwright');
const { createPreview } = require('./permanent-golfer-preview.cjs');

async function main() {
  const server = createPreview();
  await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const browser = await chromium.launch({executablePath:process.env.ELLENG_CHROMIUM_PATH||undefined,args:['--no-sandbox']});
  try {
    async function login(name, device='iPhone 13') {
      const context = await browser.newContext({...devices[device],serviceWorkers:'block'});
      await context.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
      const page=await context.newPage();
      page.on('pageerror',error=>console.error(name,error.message));
      page.setDefaultTimeout(10000);
      await page.goto(origin);
      await page.locator('#email').fill(name+'@example.test');
      await page.locator('#password').fill('EllenGPreview2026!');
      await page.locator('#loginBtn').click();
      await openHome(page);
      return page;
    }
    async function openHome(page){
      await page.locator('#hubScoring').click();
      await page.locator('#homeView').waitFor({state:'visible'});
    }
    async function more(page,selector){
      await page.locator('#mobileMoreBtn').click();
      await page.locator(selector).click();
    }
    const [reserve,commissioner,first,second]=await Promise.all([
      login('reserve'),login('commissioner','Pixel 7'),login('golfer1'),login('golfer2','Pixel 7')
    ]);
    await reserve.getByText('Preview Live Cup',{exact:true}).first().waitFor({state:'visible'});
    await more(reserve,'#moreMyProfileBtn');
    assert.equal(await reserve.locator('#selfBandSelect').inputValue(),'');
    await reserve.locator('#selfPhotoPreview img[src="/gator.png"]').waitFor({state:'visible'});
    const legacy=await login('legacy');
    await more(legacy,'#moreMyProfileBtn');
    assert.equal(await legacy.locator('#selfBandSelect').inputValue(),'C');
    assert.ok(await legacy.locator('#saveSelfHandicap').isDisabled());
    await legacy.locator('#selfPhotoPreview img[src="/gator.png"]').waitFor({state:'visible'});
    await reserve.locator('#selfHandicapInput').fill('24.2');
    await reserve.locator('#saveSelfHandicap').click();
    await reserve.locator('#selfHandicapMsg').getByText(/Saved/).waitFor({state:'attached'});
    assert.equal(await reserve.locator('#selfBandSelect').inputValue(),'C');
    assert.ok(await reserve.locator('#saveSelfScore').isDisabled());
    await more(commissioner,'#moreAdminBtn');
    await commissioner.locator("#futureEventRivalry").uncheck();
    await commissioner.locator('#futureEventTitle').fill('Mobile Preview Future Cup');
    await commissioner.locator('#createFutureEventBtn').click();
    await commissioner.getByText('Future event created. Select golfers to mark as playing.').waitFor({state:'visible'});
    await reserve.locator('[data-mobile-view="home"]').click();
    await reserve.locator('#additionalTournaments').getByText('Mobile Preview Future Cup').waitFor({timeout:30000});
    await reserve.locator('[data-mobile-view="leaderboard"]').click();
    await reserve.locator('#leaderboard').getByText('0 Total Points').first().waitFor({state:'visible'});
    await Promise.all([first,second].map(async(page,i)=>{
      await page.locator('[data-mobile-view="leaderboard"]').click();
      await page.locator('#selfScoreInput').fill(String(3+i));
      await page.locator('#saveSelfScore').click();
      await page.locator('#selfScoreMsg').getByText(/Saved/).waitFor({state:'attached'});
    }));
    await reserve.locator('#leaderboard').getByText('7 Total Points').waitFor({timeout:30000});
    await first.reload();
    await openHome(first);
    await first.locator('[data-mobile-view="leaderboard"]').click();
    assert.equal(await first.locator('#selfScoreInput').inputValue(),'3');
    await more(reserve,'[data-more-view="extras"]');
    await reserve.locator('#extrasView').waitFor({state:'visible'});
    await more(reserve,'[data-more-view="clubhouse"]');
    await reserve.locator('#clubhouseView').getByRole('heading',{name:'EllenG Trophy Room'}).waitFor({state:'visible'});
    await commissioner.locator('#statusSelect').selectOption('complete');
    await commissioner.locator('#saveAdmin').click();
    await commissioner.locator('#adminMsg').getByText(/Tournament controls saved/).waitFor({state:'attached'});
    await reserve.reload();
    await openHome(reserve);
    await reserve.locator('#nextEventName').getByText('Mobile Preview Future Cup').waitFor();
    await more(reserve,'[data-more-view="history"]');
    await reserve.getByRole('link',{name:/Preview Archived Cup/}).waitFor();
    await reserve.getByRole('link',{name:/Preview Live Cup/}).click();
    await reserve.locator('#historyResultPage').waitFor({state:'visible'});
    const finalRow=reserve.getByRole('table',{name:'Final leaderboard'}).getByRole('row').filter({hasText:'Preview Team 1'});
    await finalRow.getByRole('cell',{name:'7',exact:true}).waitFor();
    const returningReserve=await login('reserve');
    await more(returningReserve,'#moreMyProfileBtn');
    assert.equal(await returningReserve.locator('#selfHandicapInput').inputValue(),'24.2');
    console.log('PASS: mobile commissioner and golfer sign-in, reserve handicap, new event visibility, simultaneous scoring, leaderboard catch-up, tournament completion, Extras, Trophy Room and History');
  } finally {
    await browser.close();
    server.close();
  }
}
main().catch(error=>{console.error(error);process.exitCode=1});
