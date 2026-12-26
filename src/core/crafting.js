/* Crafting stat bonuses by quality band, from blueprint quality effects (sc-craft.tools). UMD: Node and renderer. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else { root.UEX = root.UEX || {}; root.UEX.crafting = factory(); }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /**
   * Snapshot stored on a listing as `l.craft`: { id, name, version, effects:[{stat, qmin, qmax, atMin, atMax, type}] }.
   * Built from a sc-craft.tools blueprint, where every ingredient slot lists the stats its material quality scales.
   */
  // The material an ingredient slot takes: sc-craft.tools lists it in options[] ({ name, quantity_scu, unit,
  // min_quality }; one entry in every blueprint seen, 2026-11-28) and copies the first to the ingredient's own name.
  function materialOf(g) {
    const o = Array.isArray(g.options) && g.options.length ? g.options[0] : null;
    const name = o && typeof o === 'object' ? o.name : typeof o === 'string' ? o : g.name;
    return name && name !== g.slot ? String(name) : '';
  }
  /** { quantity, unit } of an ingredient's first option ('scu' or 'unit', a count); quantity null when unknown. */
  function quantityOf(g) {
    const o = Array.isArray(g.options) && g.options.length && typeof g.options[0] === 'object' ? g.options[0] : g;
    const q = Number(o.quantity_scu != null ? o.quantity_scu : g.quantity_scu);
    return { quantity: isFinite(q) && q > 0 ? q : null, unit: String(o.unit || g.unit || 'scu') };
  }

  // sc-craft.tools `ranges`: the effect's curve in pieces, each linear from modifier_at_min to modifier_at_max over its
  // quality span. Ship components split at 500/501; Power Pips is a step function (both ends of every piece equal,
  // e.g. 0-399 -1, 400-899 0, 900-1000 +1), which the overall end points alone would turn into a slope.
  function rangesOf(list) {
    if (!Array.isArray(list)) return null;
    const out = list.map(function (r) {
      return { qmin: Number(r.quality_min), qmax: Number(r.quality_max), atMin: Number(r.modifier_at_min), atMax: Number(r.modifier_at_max) };
    }).filter(function (r) { return [r.qmin, r.qmax, r.atMin, r.atMax].every(isFinite); });
    out.sort(function (a, b) { return a.qmin - b.qmin; });
    return out.length ? out : null;
  }

  /** Snapshot of a blueprint: { id, name, version, slots: [{ name, material, quantity, unit }], effects: [{ stat, ..., slot }] } where
   *  slot indexes slots (the valuation weights slots by the stats they move). */
  function fromBlueprint(bp) {
    const effects = [], slots = [], materials = [];
    (bp.ingredients || []).forEach(function (g) {
      const mq = quantityOf(g);
      materials.push({ slot: String(g.slot || g.slot_name || ''), material: materialOf(g) || String(g.name || g.slot || ''), quantity: mq.quantity, unit: mq.unit });
      const before = effects.length, idx = slots.length;
      (g.quality_effects || []).forEach(function (e) {
        const atMin = Number(e.modifier_at_min), atMax = Number(e.modifier_at_max);
        if (!e.stat || !isFinite(atMin) || !isFinite(atMax)) return;
        const x = { stat: String(e.stat), qmin: Number(e.quality_min) || 0, qmax: e.quality_max != null ? Number(e.quality_max) : 1000,
          atMin: atMin, atMax: atMax, type: e.type === 'additive' ? 'additive' : 'multiplicative', slot: idx };
        const r = rangesOf(e.ranges);
        if (r) x.ranges = r;
        effects.push(x);
      });
      if (effects.length > before) {
        const qu = quantityOf(g);
        slots.push({ name: String(g.slot || g.slot_name || 'Slot ' + (idx + 1)), material: materialOf(g), quantity: qu.quantity, unit: qu.unit });
      }
    });
    const out = { id: bp.id, name: bp.name || '', version: bp.version || '', slots: slots, effects: effects, materials: materials };
    const tr = bp.item_stats && bp.item_stats.temperature_resistance;
    if (tr && isFinite(Number(tr.max)) && isFinite(Number(tr.min))) out.base = { 'Max Temp': Number(tr.max), 'Min Temp': Number(tr.min) };
    return out;
  }

  /** Armour temperature limits do not scale the shown degrees: the game scales their distance from 21 °C. Checked in
   *  game (Amr, 2026-12-19): a Tailwind helmet, -30 to +60 °C, crafted with Q889 Silicon (x1.1556) shows -37.94 and
   *  +66.07 °C, i.e. 21 + (t - 21) x 1.1556 for both, which is +10% on the max and +26% on the min, never +15.6% on
   *  either. So these stats are shown in °C from the blueprint's base limits (`craft.base`). */
  const TEMP_PIVOT = 21;
  /** Stats the game shows with the sign flipped: the blueprint lowers them (x1.4 at Q0 to x0.6 at Q1000) and the
   *  kiosk shows that drop as a gain. Checked in game (Amr, 2026-12-22): a Skarnov "Raider Camo" Rifle with Q904
   *  Corundum in the Frame (x0.677) shows Recoil Kick -32.32% but Recoil Smoothness and Recoil Handling +32.32%. */
  const SHOWN_NEGATED = /^recoil (smoothness|handling)$/i;
  function shownSign(stat) { return SHOWN_NEGATED.test(String(stat).trim()) ? -1 : 1; }
  function isTemp(stat) { return /^(max|min) temp/i.test(String(stat)); }
  /** Base value of a degree stat on this snapshot, or null when the stat is not one or the snapshot predates `base`. */
  function tempBase(craft, stat) {
    if (!isTemp(stat) || !craft || !craft.base) return null;
    const v = craft.base[stat];
    return isFinite(v) ? v : null;
  }
  // +6.07 -> "+6.1", -7.94 -> "-7.9", 0.04 -> "0"
  function fmtDeg(v) {
    const n = Math.round(v * 10) / 10;
    return n === 0 ? '0' : (n > 0 ? '+' : '') + n;
  }

  function linear(e, q) {
    const span = e.qmax - e.qmin;
    const t = span > 0 ? Math.min(1, Math.max(0, (q - e.qmin) / span)) : 1;
    return e.atMin + (e.atMax - e.atMin) * t;
  }
  /** One effect's modifier at quality q: from its `ranges` when it has them (the last piece starting at or below q;
   *  qualities are whole numbers, so 399/400 leave no gap), else linear between its quality bounds, clamped outside. */
  function effectAt(e, q) {
    if (e.ranges && e.ranges.length) {
      let r = e.ranges[0];
      e.ranges.forEach(function (x) { if (x.qmin <= q) r = x; });
      return linear(r, q);
    }
    return linear(e, q);
  }

  /** Stats counted in whole units rather than percent: { unit, one, points } where `points` is what one unit is worth
   *  in the bonus-weighted pricing (valuation.bonusValue counts percent stats as percent points). Power Pips are
   *  additive pips on the plant's base output (the only additive stat in sc-craft.tools, 2026-11-30); one pip counts
   *  as 10 points, like +10% on a stat, until the stat weight says otherwise. */
  const FLAT = [{ re: /\bpips?\b/i, unit: 'pips', one: 'pip', points: 10 }];
  function flatUnit(stat) {
    for (let i = 0; i < FLAT.length; i++) if (FLAT[i].re.test(stat)) return FLAT[i];
    return null;
  }
  /** A stat change (from bonusAt) in pricing points: percent points, or units x their points. */
  function points(stat, v) {
    const f = flatUnit(stat);
    return f ? v * f.points : v * 100;
  }

  /** True for snapshots taken before slots (v1.5.0) or before `ranges` were kept for flat stats (v1.9.1): the
   *  listing editor fetches the blueprint again. */
  function stale(craft) {
    if (!craft || !craft.effects) return false;
    return !(craft.slots && craft.slots.length) || craft.effects.some(function (e) {
      return (flatUnit(e.stat) && !(e.ranges && e.ranges.length)) || (isTemp(e.stat) && tempBase(craft, e.stat) == null);
    });
  }

  /** Stat names in blueprint order, each once. */
  function stats(craft) {
    const out = [];
    ((craft && craft.effects) || []).forEach(function (e) { if (out.indexOf(e.stat) < 0) out.push(e.stat); });
    return out;
  }

  /** Total change of one stat at quality q, assuming every material is at quality q: a fraction (0.02 = +2%), or for
   *  flat stats (flatUnit) a count of units (+2 pips). Several slots can scale the same stat: their deltas add (x1.047
   *  and x1.042 make +8.9%, not +9.1%). Checked in game on the Abrade Scraper Module (Amr, 2026-12-19): Radius 3.50
   *  with Case Q970, Wiring Q917, Ocular Enhancer Q778 shows 4.01, which adding gives and multiplying (4.03) does not;
   *  SC Blueprint Finder says the same. */
  function bonusAt(craft, stat, q) {
    let add = 0;
    craft.effects.forEach(function (e) {
      if (e.stat !== stat) return;
      add += e.type === 'additive' ? effectAt(e, q) : effectAt(e, q) - 1;
    });
    return add;
  }

  /** [{ stat, lo, hi }]: each stat's change at the band's lowest and highest quality. */
  function bandBonuses(craft, band) {
    if (!craft || !craft.effects || !craft.effects.length) return [];
    return stats(craft).map(function (s) { return { stat: s, lo: bonusAt(craft, s, band.min), hi: bonusAt(craft, s, band.max) }; });
  }

  // 0.0199 -> "+2", -0.1 -> "-10", 0.0004 -> "0"
  function fmtPct(f) {
    const v = Math.round(f * 1000) / 10;
    return v === 0 ? '0' : (v > 0 ? '+' : '') + v;
  }

  // 1 -> "+1", -2 -> "-2", 0.4 -> "0" (whole units)
  function fmtUnits(v) {
    const n = Math.round(v);
    return n === 0 ? '0' : (n > 0 ? '+' : '') + n;
  }
  /** One stat's change across a band: "0 to +2%", "+1 pip", "-1 to +1 pips"; '' when it is unchanged. */
  function changeText(stat, lo, hi) {
    const f = flatUnit(stat);
    const a = f ? fmtUnits(lo) : fmtPct(lo), b = f ? fmtUnits(hi) : fmtPct(hi);
    if (a === '0' && b === '0') return '';
    const range = a === b ? b : a + ' to ' + b;
    if (!f) return range + '%';
    return range + ' ' + (a === b && Math.abs(Math.round(hi)) === 1 ? f.one : f.unit);
  }
  function titleCase(x) { return String(x).toLowerCase().replace(/(^|\s)\S/g, function (c) { return c.toUpperCase(); }); }
  /** For a stat two or more slots move: " (Voltage Regulator +2, Stator Cores +1)" or " (Cycler +2 to +3%, Barrel +2 to
   *  +3%)", each slot's own change across the band, so the total lines up with per-slot tools like SCMDB (Amr,
   *  2026-11-30: pips, then ship guns' Impact Force from Cycler + Barrel). Slots that leave it unchanged in the band
   *  are left out. '' when one slot moves it. */
  function slotSplit(craft, stat, band) {
    const flat = flatUnit(stat);
    const bySlot = [];
    craft.effects.forEach(function (e) {
      if (e.stat !== stat) return;
      const k = e.slot != null ? e.slot : bySlot.length;
      let x = bySlot.filter(function (y) { return y.k === k; })[0];
      if (!x) { x = { k: k, add: [0, 0] }; bySlot.push(x); }
      [band.min, band.max].forEach(function (q, j) {
        x.add[j] += e.type === 'additive' ? effectAt(e, q) : effectAt(e, q) - 1;
      });
    });
    if (bySlot.length < 2) return '';
    const parts = bySlot.map(function (x) {
      const sg = shownSign(stat), lo = sg * x.add[0], hi = sg * x.add[1];
      const a = flat ? fmtUnits(lo) : fmtPct(lo), b = flat ? fmtUnits(hi) : fmtPct(hi);
      if (a === '0' && b === '0') return '';
      const slot = craft.slots && craft.slots[x.k] ? titleCase(craft.slots[x.k].name) : 'Slot ' + (x.k + 1);
      return slot + ' ' + (a === b ? b : a + ' to ' + b) + (flat ? '' : '%');
    }).filter(Boolean);
    return parts.length ? ' (' + parts.join(', ') + ')' : '';
  }
  /** "Integrity 0 to +2%, Power Pips +1 pip" for one band ('' without effects). Stats the band leaves unchanged
   *  are left out (some effects only start at a higher quality, e.g. armour temperature from Q500). */
  /** One entry per changed stat for a band, e.g. 'Impact Force +4 to +6.1% (Cycler +2 to +3%, Barrel +2 to +3%)'.
   *  opts.list (description layout): 'Stat: change', every stat on its own line, even when several share the same
   *  numbers (Amr, 2026-11-30: the three recoil stats each get a line). */
  /** A degree stat's change across a band: "+4.8 to +6.3 °C (64.8 to 66.3 °C)"; '' when it is unchanged. */
  function tempText(base, lo, hi) {
    const dl = (base - TEMP_PIVOT) * lo, dh = (base - TEMP_PIVOT) * hi;
    const a = fmtDeg(dl), b = fmtDeg(dh);
    if (a === '0' && b === '0') return '';
    const vl = String(Math.round((base + dl) * 10) / 10), vh = String(Math.round((base + dh) * 10) / 10);
    return (a === b ? b : a + ' to ' + b) + ' °C (' + (vl === vh ? vh : vl + ' to ' + vh) + ' °C)';
  }
  /** Stats a buyer orders by, for invoices (Amr 2026-12-25); the rest are secondary. An item with only secondary-type
   *  stats counts them all as primary. */
  const SECONDARY = /integrity|health|durab|mass|weight|signature|emission|recoil|fuel burn/i;
  function primaryStats(craft) {
    const all = stats(craft), main = all.filter(function (s) { return !SECONDARY.test(s); });
    return main.length ? main : all;
  }
  function secondaryStats(craft) { const main = primaryStats(craft); return stats(craft).filter(function (s) { return main.indexOf(s) < 0; }); }
  /** Per craft.slots entry: true when the slot only moves secondary stats, so its material follows the secondary tier. */
  function secondarySlots(craft) {
    const sec = secondaryStats(craft);
    return ((craft && craft.slots) || []).map(function (s, i) {
      const own = craft.effects.filter(function (e) { return e.slot === i; });
      return own.length > 0 && own.every(function (e) { return sec.indexOf(e.stat) >= 0; });
    });
  }

  // ---- Secondary upcharge (Amr 2026-12-25, mockup approved): % of the item's price per secondary tier (5xx, 6xx, 7xx,
  // 8xx, 90x-94x, 95x+). 5xx is always free. Defaults are module state like the band names (settings.upcharge, set by
  // app.js, the Settings card and main's prepare()); a listing's own l.upcharge wins.
  const TIER_MINS = [500, 600, 700, 800, 900, 950];
  const TIER_NAMES = ['5xx', '6xx', '7xx', '8xx', '90x-94x', '95x+'];
  const DEFAULT_UPCHARGE = [0, 5, 10, 20, 50, 100];
  function cleanUpcharge(own, base) {
    return base.map(function (d, i) {
      const v = own && own[i] != null && own[i] !== '' ? Number(own[i]) : NaN;
      return i === 0 ? 0 : isFinite(v) && v >= 0 ? v : d;
    });
  }
  let upchargeDefaults = DEFAULT_UPCHARGE.slice();
  function setUpcharges(own) { upchargeDefaults = cleanUpcharge(own, DEFAULT_UPCHARGE); }
  /** The six percentages for a listing's own list (or none). */
  function upcharges(own) { return cleanUpcharge(own, upchargeDefaults); }
  /** Tier index of a quality (0 = 5xx), -1 below 500. */
  function tierOf(q) { let k = -1; TIER_MINS.forEach(function (m, i) { if (Number(q) >= m) k = i; }); return k; }
  /** Splits a price that includes a pct upcharge: { base, up }. */
  function splitUpcharge(price, pct) { const base = Math.round((Number(price) || 0) / (1 + pct / 100)); return { base: base, up: (Number(price) || 0) - base }; }

  /** Amr's rule for secondary bonuses, shared by descriptions (naming the stats, with the upcharges) and invoices. */
  function secondaryNote(names, pcts) {
    const up = pcts ? 'Upgrades, as % of the item price: ' + pcts.slice(1).map(function (p, i) { return TIER_NAMES[i + 1] + ' +' + p + '%'; }).join(', ') + '.'
      : 'Higher secondary tiers cost extra.';
    return 'Secondary bonuses' + (names && names.length ? ' (' + names.join(', ') + ')' : '') + ' are guaranteed to be 500+ quality, free of charge. ' + up;
  }
  /** opts.only: just these stats; opts.noSplit: totals without the per-slot split. */
  function bandLines(craft, band, opts) {
    const list = opts && opts.list;
    const parts = [];
    bandBonuses(craft, band).forEach(function (b) {
      if (opts && opts.only && opts.only.indexOf(b.stat) < 0) return;
      const base = tempBase(craft, b.stat);
      if (base != null) {
        const tt = tempText(base, b.lo, b.hi);
        if (tt) parts.push(b.stat + (list ? ': ' : ' ') + tt);
        return;
      }
      const sg = shownSign(b.stat);
      const t = changeText(b.stat, sg * b.lo, sg * b.hi);
      if (t) parts.push(b.stat + (list ? ': ' : ' ') + t + (opts && opts.noSplit ? '' : slotSplit(craft, b.stat, band)));
    });
    return parts;
  }
  function bandText(craft, band) { return bandLines(craft, band).join(', '); }

  /** Materials an order needs: lines [{ craft, qty, q }] (q = the quality every material must reach, the band's
   *  minimum) -> [{ material, unit, quantity, q, items: [names] }], summed per material, unit and quality. Uses
   *  craft.materials (every ingredient, v1.9.22) and falls back to craft.slots (only the ones with quality effects)
   *  for older snapshots. Ingredients without a known amount are skipped. */
  function orderMaterials(lines) {
    // x.secQ: the quality for slots that only move secondary stats (500 unless the buyer pays for more)
    const out = {}, list = [];
    (lines || []).forEach(function (x) {
      const c = x.craft, n = Number(x.qty) || 0;
      if (!c || n <= 0) return;
      const mats = c.materials && c.materials.length ? c.materials : c.slots || [];
      const flags = x.secQ != null ? secondarySlots(c) : [], used = {};
      mats.forEach(function (m) {
        const si = flags.length ? c.slots.findIndex(function (s, i) { return !used[i] && s.name === (m.slot != null ? m.slot : m.name) && s.material === m.material; }) : -1;
        if (si >= 0) used[si] = true;
        if (!(m.quantity > 0)) return;
        const name = m.material || m.slot || 'Unknown', unit = m.unit || 'scu', q = Number(si >= 0 && flags[si] ? x.secQ : x.q) || 0;
        const k = name.toLowerCase() + '|' + unit + '|' + q;
        if (!out[k]) { out[k] = { material: name, unit: unit, quantity: 0, q: q, items: [] }; list.push(out[k]); }
        out[k].quantity += m.quantity * n;
        if (out[k].items.indexOf(x.name) < 0 && x.name) out[k].items.push(x.name);
      });
    });
    list.forEach(function (r) { r.quantity = Math.round(r.quantity * 1000) / 1000; });
    return list.sort(function (a, b) { return a.material.localeCompare(b.material) || a.q - b.q; });
  }

  return { secondaryStats, secondarySlots, TIER_MINS, TIER_NAMES, DEFAULT_UPCHARGE, setUpcharges, upcharges, tierOf, splitUpcharge, primaryStats, secondaryNote, shownSign, TEMP_PIVOT, isTemp, tempBase, tempText, orderMaterials, fromBlueprint, materialOf, quantityOf, rangesOf, effectAt, flatUnit, stale, points, stats, bonusAt, bandBonuses, fmtPct, fmtUnits, changeText, bandLines, bandText };
});
