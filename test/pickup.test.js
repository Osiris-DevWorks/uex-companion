'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const K = require('../src/core/pickup');
const WINTER = Date.parse('2026-12-27T15:00:00Z'), SUMMER = Date.parse('2027-07-05T15:00:00Z');

test('pickup: default is Mon-Fri noon to 1 PM Eastern in three zones', () => {
  const p = K.fresh(); p.location = ' Area18 ';
  assert.equal(K.text(p, WINTER), 'Pickup: Area18\nAvailable:\n* Mon-Fri: 9-10 AM PST / 12-1 PM EST / 5-6 PM GMT');
});

test('pickup: noon stays noon Eastern in summer', () => {
  assert.equal(K.text(K.fresh(), SUMMER), 'Available:\n* Mon-Fri: 9-10 AM PDT / 12-1 PM EDT / 4-5 PM GMT');
});

test('pickup: day changes, minutes and ranges over midnight', () => {
  assert.equal(K.zoneText('2027-01-02', '21:00', '22:30'), '6-7:30 PM PST / 9-10:30 PM EST / 2-3:30 AM GMT (next day)');
  assert.equal(K.zoneText('2027-01-02', '01:00', '02:00'), '10-11 PM PST (day before) / 1-2 AM EST / 6-7 AM GMT');
  assert.equal(K.zoneText('2027-01-02', '23:00', '01:00'), '8-10 PM PST / 11 PM-1 AM EST / 4-6 AM GMT (next day)');
  assert.equal(K.zoneText('2027-01-02', '12:00', '12:00'), '');
  assert.equal(K.zoneText('2027-01-02', '', '12:00'), '');
  // Clocks go forward at 2 AM on March 14, 2027.
  assert.equal(K.zoneText('2027-03-14', '12:00', '13:00'), '9-10 AM PDT / 12-1 PM EDT / 4-5 PM GMT');
});

test('pickup: one-off dates use their own offset, sort by date and drop once passed', () => {
  const p = K.fresh(); p.days = [];
  p.extra = [{ date: '2027-07-10', from: '12:00', to: '13:00' }, { date: '2027-01-02', from: '14:00', to: '16:00' }, { date: '2026-12-26', from: '12:00', to: '13:00' }];
  assert.equal(K.text(p, WINTER), 'Available:\n* Sat, Jan 2: 11 AM-1 PM PST / 2-4 PM EST / 7-9 PM GMT\n* Sat, Jul 10: 9-10 AM PDT / 12-1 PM EDT / 4-5 PM GMT');
});

test('pickup: day names, next weekend, off and empty', () => {
  assert.equal(K.daysText([5, 1, 3, 2]), 'Mon-Wed, Fri');
  assert.equal(K.daysText([6, 0]), 'Sat, Sun');
  assert.equal(K.daysText([0, 1, 2, 3, 4, 5, 6]), 'Every day');
  assert.equal(K.nextWeekend([], WINTER), '2027-01-02');
  assert.equal(K.nextWeekend([{ date: '2027-01-02' }], WINTER), '2027-01-03');
  assert.equal(K.nextWeekend([{ date: '2027-01-03' }], WINTER), '2027-01-09');
  assert.equal(K.text(Object.assign(K.fresh(), { on: false }), WINTER), '');
  assert.equal(K.text(Object.assign(K.fresh(), { days: [] }), WINTER), '');
});

test('pickup: saved defaults and suggested locations', () => {
  const saved = { location: 'Orison', days: [2], from: '18:00', to: '19:00' };
  const p = K.fresh(saved); p.days.push(3);
  assert.deepEqual(saved.days, [2]);
  assert.deepEqual([p.location, p.from, p.extra], ['Orison', '18:00', []]);
  assert.deepEqual(K.defaults({ days: [] }).days, []);
  assert.deepEqual(K.remember(['Orison', 'Area18'], 'area18 '), ['area18', 'Orison']);
  assert.deepEqual(K.remember(['Orison'], ' '), ['Orison']);
});

test('pickup: available now for N hours ends at a fixed time and drops when over', () => {
  const now = Date.parse('2026-12-27T23:41:00Z'), p = K.fresh(); // 6:41 PM EST
  p.now = K.startNow(2, now);
  assert.equal(K.text(p, now), 'Available:\n* Sun, Dec 27: now until 5:40 PM PST / 8:40 PM EST / 1:40 AM GMT (next day)\n* Mon-Fri: 9-10 AM PST / 12-1 PM EST / 5-6 PM GMT');
  assert.match(K.text(p, now + 3600000), /now until 5:40 PM PST/);
  assert.doesNotMatch(K.text(p, now + 2 * 3600000), /now until/);
  assert.match(K.untilText(K.startNow(8, now), now), /^11:40 PM PST \/ 2:40 AM EST \(next day\)/);
  assert.equal(K.untilText(K.startNow(0.5, SUMMER), SUMMER), '8:30 AM PDT / 11:30 AM EDT / 3:30 PM GMT');
  for (const bad of ['', 0, -1, 'x', null]) assert.equal(K.startNow(bad, now), null);
  assert.equal(K.startNow(99, now).hours, 24);
  assert.equal(K.fresh(K.defaults(p)).now, null);
  assert.equal(K.untilText(undefined, now), ''); // orders saved before this existed
});
