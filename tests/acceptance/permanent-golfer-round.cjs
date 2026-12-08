'use strict';
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { Pool } = require('pg');
const { summarize } = require('../../shamble-points.js');

const socket = process.env.ELLENG_QA_SOCKET;
assert.match(socket || '', /^\/tmp\/elleng-qa\.[A-Za-z0-9]+$/);
const pool = new Pool({host: socket, user: 'postgres', database: 'postgres', port: 55432, max: 22});
const owner = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const golfer = i => '11111111-1111-4111-8111-' + String(i + 1).padStart(12, '0');
const pars = Array.from({length: 18}, (_, i) => [3, 4, 5][i % 3]);
const bands = [...'AAABBBBBBCCCCCCCCCCCCCCCCCCDDDD', ...Array(14).fill('')];
const handicaps = bands.map(band => ({A:'0', B:'13.4', C:'21.2', D:'31.1'}[band] || ''));
const golfers = Array.from({length: 45}, (_, i) => ({
  name: 'Synthetic Golfer ' + (i + 1), band: bands[i], hcp: handicaps[i],
  participating: i < 20, team: i < 20 ? Math.floor(i / 10) : null
}));
const teams = Array.from({length: 2}, (_, team) => ({
  name: 'Synthetic Team ' + (team + 1),
  roster: Array.from({length: 10}, (_, i) => team * 10 + i)
}));
const state = { golfers, teams, playFormat:'shamble_points', teamCountConfirmed:true, playFormatConfirmed:true };
const score = (i, h) => h === 7 ? (i === 0 || i === 10 ? 2 : 4) : Math.max(1, pars[h-1] + (i + h) % 5 - 2);
const points = (i, h) => Math.min(5, Math.max(0, 3 + pars[h-1] - score(i,h)));
const sqlFile = file => pool.query(readFileSync(join(__dirname, '../..', file), 'utf8'));

async function as(user, sql, args = []) {
  const client = await pool.connect();
  try {
    await client.query('begin');
    await client.query('set local role authenticated');
    await client.query("select set_config('request.jwt.claim.sub',$1,true)", [user]);
    const result = await client.query(sql, args);
    await client.query('commit');
    return result.rows;
  } catch(error) {
    await client.query('rollback');
    throw error;
  } finally {
    client.release();
  }
}

async function main() {
  await sqlFile('tests/acceptance/disposable-integrated-migration-schema.sql');
  await sqlFile('tests/acceptance/player-score-base-install.sql');
  await sqlFile('tests/acceptance/player-score-seed.sql');
  await sqlFile('db/releases/player-score-atomic/install.sql');
  await sqlFile('db/releases/shamble-points/install.sql');
  await pool.query(`
    create table auth.users(id uuid primary key, credential_fixture text not null default 'original');
    alter table elleng_drafts add column tournament_name text, add column tournament_date date;
    alter table elleng_tournaments add column name text;
    grant usage on schema auth to authenticated;
    insert into elleng_tournaments values('elleng-cup-live','elleng-cup','archived',2,'Legacy Archive');
  `);
  await pool.query("insert into elleng_drafts(id,owner_id,state) values('elleng-cup',$1,$2)", [owner,{...state,playFormat:'standard'}]);
  await pool.query("insert into elleng_team_scores(tournament_id,team_index,hole,score) values('elleng-cup-live',0,1,4)");
  for (const file of [
    '20261123000000_independent_golfer_directory', '20261123000001_future_event_enrollments',
    '20261123000002_directory_self_read', '20261203000001_completed_event_history'
  ]) await sqlFile('supabase/migrations/' + file + '.sql');

  await pool.query('insert into auth.users(id) select unnest($1::uuid[])', [[owner,...golfers.map((_, i)=>golfer(i))]]);
  for (const [i, g] of golfers.entries()) {
    if (i < 20) await pool.query("insert into elleng_player_accounts values('elleng-cup',$1,$2)", [i,golfer(i)]);
    if (i !== 0) await pool.query('insert into elleng_golfer_directory(owner_id,name,band,handicap,player_user_id) values($1,$2,$3,$4,$5)',
      [owner,g.name,g.band,g.hcp,i < 20 ? null : golfer(i)]);
  }
  await sqlFile('supabase/migrations/20261208000000_permanent_golfer_access.sql');
  const profiles = await pool.query('select player_user_id,name,band,handicap from elleng_golfer_directory order by player_user_id');
  assert.deepEqual(profiles.rows, golfers.map((g,i)=>({player_user_id:golfer(i),name:g.name,band:g.band,handicap:g.hcp})));
  assert.deepEqual(Object.fromEntries((await pool.query('select band,count(*)::int from elleng_golfer_directory group by band')).rows.map(r=>[r.band,r.count])), {'':14,A:3,B:6,C:18,D:4});

  const legacyBefore = (await pool.query("select * from elleng_drafts where id='elleng-cup'")).rows;
  const create = async title => (await as(owner,'select elleng_create_future_event($1,current_date+7) as id',[title]))[0].id;
  const first = await create('Full Round');
  const scope = 'event-' + first;
  // The existing deployment provisions scoring scope when an event is created.
  await pool.query('insert into elleng_drafts(id,owner_id,state) values($1,$2,$3)',[scope,owner,state]);
  await pool.query("insert into elleng_tournaments values($1,$1,'live',2,'Full Round')",[scope]);
  for (let i=0;i<20;i++) await pool.query('insert into elleng_player_accounts values($1,$2,$3)',[scope,i,golfer(i)]);
  for (let i=0;i<45;i++) {
    assert.deepEqual(await as(golfer(i),'select name,band,handicap from elleng_golfer_directory'),
      [{name:golfers[i].name,band:bands[i],handicap:handicaps[i]}]);
    assert.equal((await as(golfer(i),'select * from elleng_tournament_announcements()'))[0].scoring_id,scope);
  }
  assert.deepEqual(await as('ffffffff-ffff-4fff-8fff-ffffffffffff','select * from elleng_tournament_announcements()'),[]);
  const save = (user,h,strokes) => as(user,'select elleng_save_own_score_atomic($1,$1,$2,$3)',[scope,h,strokes]);
  await assert.rejects(save(golfer(21),1,4), {code:'42501'});
  await assert.rejects(save(golfer(0),19,4), {code:'22023'});
  await assert.rejects(as(golfer(0),'insert into elleng_player_hole_scores(tournament_id,team_index,hole,golfer_index,score) values($1,1,1,12,4)',[scope]), {code:'42501'});
  await assert.rejects(as(golfer(0),'select elleng_test_authorized_shamble($1,1,7,10,4)',[scope]), {code:'42501'});
  for(let h=1;h<=18;h++) await Promise.all(Array.from({length:20},(_,i)=>save(golfer(i),h,score(i,h))));
  const readScores = async () => (await pool.query(
    'select golfer_index,team_index,hole,score from elleng_player_hole_scores where tournament_id=$1 order by hole,golfer_index',[scope])).rows;
  const rows = await readScores();
  assert.equal(rows.length,360);
  for(const row of rows) assert.equal(row.score,score(row.golfer_index,row.hole));
  const summary = summarize(state, rows, pars, 7, true);
  assert.equal(summary.completeHoles,18);
  assert.deepEqual(summary.gatorBonus,[2,2]);
  for(let i=0;i<20;i++) assert.equal(summary.players[i].points,pars.reduce((sum,_,h)=>sum+points(i,h+1),0)+(i===0||i===10?2:0));
  for(let team=0;team<2;team++){
    assert.equal(summary.totals[team].rawPoints,teams[team].roster.reduce((sum,i)=>sum+summary.players[i].points-summary.players[i].gatorBonus,0));
  }
  assert.deepEqual(summarize(state,rows.filter(row=>row.golfer_index!==10||row.hole!==7),pars,7,true).gatorBonus,[0,0]);
  assert.deepEqual(summarize(state,rows.map(row=>row.golfer_index===10&&row.hole===7?{...row,score:3}:row),pars,7,true).gatorBonus,[4,0]);
  await pool.query("update elleng_tournaments set status='complete' where id=$1",[scope]);
  await assert.rejects(save(golfer(0),1,5), {code:'42501'});
  await create('Next Cup');
  assert.deepEqual((await as(golfer(44),'select title from elleng_tournament_announcements()')).map(row=>row.title),['Next Cup']);
  assert.ok((await as(golfer(44),'select tournament_id from elleng_completed_tournaments()')).some(row=>row.tournament_id===scope));
  assert.deepEqual(await readScores(),rows);
  assert.deepEqual((await pool.query('select player_user_id,name,band,handicap from elleng_golfer_directory order by player_user_id')).rows,profiles.rows);
  assert.equal((await pool.query("select count(*)::int from auth.users where credential_fixture='original'")).rows[0].count,46);
  assert.equal((await pool.query("select score from elleng_team_scores where tournament_id='elleng-cup-live'")).rows[0].score,4);
  assert.deepEqual((await pool.query("select * from elleng_drafts where id='elleng-cup'")).rows,legacyBefore);
  const newcomer=golfer(45);
  await pool.query('insert into auth.users(id) values($1)',[newcomer]);
  const [registered]=await as(owner,"select elleng_register_directory_golfer('New Synthetic Golfer','B','13.4','') as id");
  // Model the existing account provisioning handler linking a newly created Auth user.
  await pool.query('update elleng_golfer_directory set player_user_id=$1 where id=$2',[newcomer,registered.id]);
  assert.deepEqual(await as(newcomer,'select title from elleng_tournament_announcements()'),[{title:'Next Cup'}]);
  assert.deepEqual(await as(newcomer,'select name,band,handicap from elleng_golfer_directory'),
    [{name:'New Synthetic Golfer',band:'B',handicap:'13.4'}]);
  console.log('PASS: 45 permanent profiles, membership-wide discovery, 360 concurrent individual scores, team totals, Gator ties, permissions, completion and history');
}
main().catch(error=>{console.error(error);process.exitCode=1}).finally(()=>pool.end());
