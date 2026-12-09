const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const source = fs.readFileSync('scoring.html', 'utf8');
const implementation = source.slice(source.indexOf('const centralOffsetFormat='), source.indexOf('function renderNextEvent(){'));

test('tournament clock uses Central midnight, handles daylight saving, and switches on tournament day', () => {
  const label = {};
  const badge = { querySelector: () => label };
  const clock = {};
  const state = {
    $: id => id === 'nextEventCountdown' ? badge : clock,
    document: { addEventListener() {} },
    setInterval() {}
  };
  vm.runInNewContext(implementation, state);
  const run = expression => vm.runInNewContext(expression, state);

  assert.equal(run('centralTournamentMidnight("2027-01-16")'), Date.parse('2027-01-16T06:00:00Z'));
  assert.equal(run('centralTournamentMidnight("2027-03-14")'), Date.parse('2027-03-14T06:00:00Z'));
  assert.equal(run('centralTournamentMidnight("2027-03-14",1)'), Date.parse('2027-03-15T05:00:00Z'));
  assert.equal(run('centralTournamentMidnight("2027-11-07")'), Date.parse('2027-11-07T05:00:00Z'));

  run('setNextEventClock("2027-01-16"); renderEventClock(Date.parse("2027-01-15T04:57:56Z"))');
  assert.equal(clock.textContent, '1 d · 01 h · 02 m · 04 s');
  run('renderEventClock(Date.parse("2027-01-16T05:59:59Z"))');
  assert.equal(clock.textContent, '0 d · 00 h · 00 m · 01 s');
  run('renderEventClock(Date.parse("2027-01-16T06:00:00Z"))');
  assert.equal(clock.textContent, 'Tournament Day');
  assert.equal(label.hidden, true);
  run('renderEventClock(Date.parse("2027-01-17T06:00:00Z"))');
  assert.equal(badge.hidden, true);
  run('setNextEventClock(null)');
  assert.equal(badge.hidden, true);
});
