/* Pickup location and availability on invoices (Amr 2026-12-27). UMD: Node and renderer.
 *
 * A pickup is { on, location, days: [0-6, 0 = Sunday], from, to, extra: [{ date, from, to }],
 * now: { hours, until } or null }. Times are 'HH:MM' on an
 * Eastern clock (Amr's) and are shown in Pacific, Eastern and GMT. They follow daylight saving: noon stays noon in New
 * York all year, the labels turn to PDT / EDT in summer and the GMT time moves. Weekly times use the offsets of the day
 * the invoice is written, one-off dates those of their own day. An end at or before the start is on the next day.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else { root.UEX = root.UEX || {}; root.UEX.pickup = factory(); }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const HOME = 'America/New_York', DAY = 86400000, HOUR = 3600000;
  const ZONES = [{ tz: 'America/Los_Angeles', std: 'PST', dst: 'PDT', offset: -8 }, { tz: HOME, std: 'EST', dst: 'EDT', offset: -5 }, { tz: 'UTC', std: 'GMT', dst: 'GMT', offset: 0 }];
  const WEEK = [1, 2, 3, 4, 5, 6, 0], DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const DEFAULTS = { location: '', days: [1, 2, 3, 4, 5], from: '12:00', to: '13:00' };
  const isTime = function (t) { return /^([01]\d|2[0-3]):[0-5]\d$/.test(t || ''); };
  const isDate = function (d) { return /^\d{4}-\d\d-\d\d$/.test(d || '') && !isNaN(Date.parse(d + 'T00:00:00Z')); };
  const pad = function (n) { return String(n).padStart(2, '0'); };

  const formats = {};
  function parts(ms, tz) {
    const f = formats[tz] = formats[tz] || new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' });
    const o = {}; f.formatToParts(ms).forEach(function (p) { o[p.type] = Number(p.value); });
    return o;
  }
  const dayOf = function (p) { return Date.UTC(p.year, p.month - 1, p.day); };
  function offset(ms, tz) { const p = parts(ms, tz); return dayOf(p) + p.hour * HOUR + p.minute * 60000 - Math.floor(ms / 60000) * 60000; }
  /** The moment an Eastern clock shows `time` on `date`. */
  function moment(date, time) {
    const wall = Date.parse(date + 'T' + time + ':00Z');
    return wall - offset(wall - offset(wall, HOME), HOME);
  }
  /** Today on an Eastern calendar, 'YYYY-MM-DD'. */
  function today(now) { const p = parts(now == null ? Date.now() : now, HOME); return p.year + '-' + pad(p.month) + '-' + pad(p.day); }
  const addDays = function (date, n) { return new Date(Date.parse(date + 'T00:00:00Z') + n * DAY).toISOString().slice(0, 10); };
  function span(date, from, to) { return { start: moment(date, from), end: moment(to <= from ? addDays(date, 1) : date, to) }; }

  function clock(p, half) { return (p.hour % 12 || 12) + (p.minute ? ':' + pad(p.minute) : '') + (half ? (p.hour < 12 ? ' AM' : ' PM') : ''); }
  const zoneName = function (ms, z) { return offset(ms, z.tz) === z.offset * HOUR ? z.std : z.dst; };
  /** "Available now for N hours": counts from `now`, ends on a 5-minute mark. Null when hours is not over 0. */
  function startNow(hours, now) {
    const n = Math.min(24, Number(hours));
    return n > 0 ? { hours: n, until: Math.round(((now == null ? Date.now() : now) + n * HOUR) / 300000) * 300000 } : null;
  }
  /** '5:40 PM PST / 8:40 PM EST / 1:40 AM GMT (next day)', days counted from today in Eastern; '' once it is over. */
  function untilText(x, now) {
    const at = now == null ? Date.now() : now;
    if (!x || !(x.until > at)) return '';
    const home = dayOf(parts(at, HOME));
    return ZONES.map(function (z) {
      const p = parts(x.until, z.tz), shift = Math.round((dayOf(p) - home) / DAY);
      return clock(p, true) + ' ' + zoneName(x.until, z) + (shift > 0 ? ' (next day)' : shift < 0 ? ' (day before)' : '');
    }).join(' / ');
  }
  /** '9-10 AM PST / 12-1 PM EST / 5-6 PM GMT'; '' when a time is missing or both are the same. */
  function zoneText(date, from, to) {
    if (!isDate(date) || !isTime(from) || !isTime(to) || from === to) return '';
    const s = span(date, from, to), home = Date.parse(date + 'T00:00:00Z');
    return ZONES.map(function (z) {
      const a = parts(s.start, z.tz), b = parts(s.end, z.tz), shift = Math.round((dayOf(a) - home) / DAY);
      return clock(a, (a.hour < 12) !== (b.hour < 12)) + '-' + clock(b, true) + ' ' + zoneName(s.start, z) +
        (shift > 0 ? ' (next day)' : shift < 0 ? ' (day before)' : '');
    }).join(' / ');
  }
  /** 'Mon-Fri', 'Mon, Wed', 'Every day'; '' for none. */
  function daysText(days) {
    const on = WEEK.filter(function (d) { return (days || []).indexOf(d) >= 0; });
    if (on.length === 7) return 'Every day';
    const runs = [];
    on.forEach(function (d) { const r = runs[runs.length - 1]; if (r && WEEK.indexOf(d) === WEEK.indexOf(r[r.length - 1]) + 1) r.push(d); else runs.push([d]); });
    return runs.map(function (r) { const n = r.map(function (d) { return DAY_NAMES[d]; }); return n.length > 2 ? n[0] + '-' + n[n.length - 1] : n.join(', '); }).join(', ');
  }
  function dateText(date) { const d = new Date(date + 'T00:00:00Z'); return DAY_NAMES[d.getUTCDay()] + ', ' + MONTHS[d.getUTCMonth()] + ' ' + d.getUTCDate(); }
  /** Has a one-off time ended? */
  function passed(x, now) { return isDate(x.date) && isTime(x.from) && isTime(x.to) && span(x.date, x.from, x.to).end <= (now == null ? Date.now() : now); }

  /** The user's saved defaults over the built-in ones. */
  function defaults(saved) {
    const s = saved || {};
    return { location: String(s.location || ''), days: (Array.isArray(s.days) ? s.days : DEFAULTS.days).slice(), from: isTime(s.from) ? s.from : DEFAULTS.from, to: isTime(s.to) ? s.to : DEFAULTS.to };
  }
  /** A new invoice's pickup: the defaults, no one-off times, not available now. */
  function fresh(saved) { return Object.assign({ on: true }, defaults(saved), { extra: [], now: null }); }
  /** The next Saturday or Sunday after today and after any one-off date already there. */
  function nextWeekend(extra, now) {
    let d = (extra || []).reduce(function (a, x) { return isDate(x.date) && x.date > a ? x.date : a; }, today(now));
    do d = addDays(d, 1); while ([0, 6].indexOf(new Date(d + 'T00:00:00Z').getUTCDay()) < 0);
    return d;
  }
  /** The lines an invoice gets, '' when off or empty. One-off times that have passed are left out. */
  function text(p, now) {
    if (!p || !p.on) return '';
    const out = [], loc = String(p.location || '').trim(), times = [];
    if (loc) out.push('Pickup: ' + loc);
    const until = untilText(p.now, now);
    if (until) times.push('* ' + dateText(today(now)) + ': now until ' + until);
    const days = daysText(p.days), week = zoneText(today(now), p.from, p.to);
    if (days && week) times.push('* ' + days + ': ' + week);
    (p.extra || []).filter(function (x) { return zoneText(x.date, x.from, x.to) && !passed(x, now); })
      .sort(function (a, b) { return (a.date + a.from).localeCompare(b.date + b.from); })
      .forEach(function (x) { times.push('* ' + dateText(x.date) + ': ' + zoneText(x.date, x.from, x.to)); });
    return out.concat(times.length ? ['Available:'] : [], times).join('\n');
  }
  /** Locations to suggest, newest first, with `location` put on top. */
  function remember(list, location) {
    const loc = String(location || '').trim(), old = list || [];
    if (!loc) return old;
    return [loc].concat(old.filter(function (x) { return x.toLowerCase() !== loc.toLowerCase(); })).slice(0, 20);
  }

  return { DEFAULTS, WEEK, DAY_NAMES, startNow, untilText, zoneText, daysText, dateText, passed, defaults, fresh, nextWeekend, text, remember, today };
});
