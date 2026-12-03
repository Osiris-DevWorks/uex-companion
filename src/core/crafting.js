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
    return { id: bp.id, name: bp.name || '', version: bp.version || '', slots: slots, effects: effects, materials: materials };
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
    return !(craft.slots && craft.slots.length) || craft.effects.some(function (e) { return flatUnit(e.stat) && !(e.ranges && e.ranges.length); });
  }

  /** Stat names in blueprint order, each once. */
  function stats(craft) {
    const out = [];
    ((craft && craft.effects) || []).forEach(function (e) { if (out.indexOf(e.stat) < 0) out.push(e.stat); });
    return out;
  }

  /** Total change of one stat at quality q, assuming every material is at quality q: a fraction (0.02 = +2%), or for
   *  flat stats (flatUnit) a count of units (+2 pips). Several slots can scale the same stat: multiplicative modifiers
   *  multiply, additive ones add. */
  function bonusAt(craft, stat, q) {
    let mult = 1, add = 0;
    craft.effects.forEach(function (e) {
      if (e.stat !== stat) return;
      if (e.type === 'additive') add += effectAt(e, q); else mult *= effectAt(e, q);
    });
    return mult - 1 + add;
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
      if (!x) { x = { k: k, mult: [1, 1], add: [0, 0] }; bySlot.push(x); }
      [band.min, band.max].forEach(function (q, j) {
        if (e.type === 'additive') x.add[j] += effectAt(e, q); else x.mult[j] *= effectAt(e, q);
      });
    });
    if (bySlot.length < 2) return '';
    const parts = bySlot.map(function (x) {
      const lo = x.mult[0] - 1 + x.add[0], hi = x.mult[1] - 1 + x.add[1];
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
  function bandLines(craft, band, opts) {
    const list = opts && opts.list;
    const parts = [];
    bandBonuses(craft, band).forEach(function (b) {
      const t = changeText(b.stat, b.lo, b.hi);
      if (t) parts.push(b.stat + (list ? ': ' : ' ') + t + slotSplit(craft, b.stat, band));
    });
    return parts;
  }
  function bandText(craft, band) { return bandLines(craft, band).join(', '); }

  /** Materials an order needs: lines [{ craft, qty, q }] (q = the quality every material must reach, the band's
   *  minimum) -> [{ material, unit, quantity, q, items: [names] }], summed per material, unit and quality. Uses
   *  craft.materials (every ingredient, v1.9.22) and falls back to craft.slots (only the ones with quality effects)
   *  for older snapshots. Ingredients without a known amount are skipped. */
  function orderMaterials(lines) {
    const out = {}, list = [];
    (lines || []).forEach(function (x) {
      const c = x.craft, n = Number(x.qty) || 0;
      if (!c || n <= 0) return;
      const mats = c.materials && c.materials.length ? c.materials : c.slots || [];
      mats.forEach(function (m) {
        if (!(m.quantity > 0)) return;
        const name = m.material || m.slot || 'Unknown', unit = m.unit || 'scu', q = Number(x.q) || 0;
        const k = name.toLowerCase() + '|' + unit + '|' + q;
        if (!out[k]) { out[k] = { material: name, unit: unit, quantity: 0, q: q, items: [] }; list.push(out[k]); }
        out[k].quantity += m.quantity * n;
        if (out[k].items.indexOf(x.name) < 0 && x.name) out[k].items.push(x.name);
      });
    });
    list.forEach(function (r) { r.quantity = Math.round(r.quantity * 1000) / 1000; });
    return list.sort(function (a, b) { return a.material.localeCompare(b.material) || a.q - b.q; });
  }

  return { orderMaterials, fromBlueprint, materialOf, quantityOf, rangesOf, effectAt, flatUnit, stale, points, stats, bonusAt, bandBonuses, fmtPct, fmtUnits, changeText, bandLines, bandText };
});
