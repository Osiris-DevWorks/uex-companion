/* Weighted pricing for crafted items. UMD: Node and renderer (needs crafting.js and minerals.js loaded first).
 *
 * Amr's model (2026-11-28):
 * - Band prices come from the stat BONUSES a band gives, each stat weighted by how much buyers value it (Impact
 *   Force fully, Integrity a quarter by default). A band's weighted bonus = sum over stats of weight x bonus %. The
 *   multiplier curve exp(a + k * (weighted bonus - listed band's)) is least-squares fitted to the listing's market
 *   (or preset) table, so the bonuses set the shape and UEX demand sets how steep it is.
 * - Production cost = the blueprint's materials: amount x what other players ask for that material at that quality on
 *   UEX (Amr 2026-12-25). Without such listings, or with a price of the user's own: price per SCU (UEX commodity price)
 *   divided by the odds of mining that mineral at the band's quality (CIG's roll from Data.p4k, see minerals.js).
 * - List price = the UEX scan's price for the listed band x the user's multiplier (default 1); markup = price / cost.
 * - Buyers' band = the weighted average of their materials' qualities, each slot weighted by the stats it moves
 *   (weight x how far it moves them); that rule goes in the description.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./crafting'), require('./minerals'));
  else { root.UEX = root.UEX || {}; root.UEX.valuation = factory(root.UEX.crafting, root.UEX.minerals); }
})(typeof self !== 'undefined' ? self : this, function (CR, M) {
  'use strict';

  const MINERALS = (M && M.minerals) || {};
  // A material that is not in the mineral data rolls like a common ship ore.
  const UNKNOWN = { tier: 'Common', dist: { min: 501, max: 1000, mean: 500, sd: 143 }, bands: null };
  const DEFAULT_COST_FLOOR = 1.5;        // a band priced under this x its production cost is flagged

  // ---------------------------------------------------------------- stat weights
  const WEIGHT_RULES = [
    [/integrity|health|durab|hit ?points|\bhp\b/i, 0.25],
    [/mass|weight|signature|emission/i, 0.25],
    [/temperature|thermal|radiation|resist|\btemp\b/i, 0.5],
  ];
  function defaultWeight(stat) {
    for (let i = 0; i < WEIGHT_RULES.length; i++) if (WEIGHT_RULES[i][0].test(stat)) return WEIGHT_RULES[i][1];
    return 1;
  }
  /** Weight of a stat: the listing's own, else the user's default, else the built-in rule. */
  function statWeight(stat, own, defaults) {
    const pick = function (o) { return o && o[stat] != null && isFinite(o[stat]) ? Math.max(0, Number(o[stat])) : null; };
    const a = pick(own); if (a != null) return a;
    const b = pick(defaults); if (b != null) return b;
    return defaultWeight(stat);
  }

  // ---------------------------------------------------------------- minerals
  const norm = function (s) { return String(s || '').toLowerCase().replace(/[^a-z]/g, ''); };
  /** Mineral record for a material name ("Agricium", "Raw Beryl", "Iron (Ore)"), or null. */
  function mineral(name) {
    const n = norm(name);
    if (!n) return null;
    if (MINERALS[name]) return MINERALS[name];
    const keys = Object.keys(MINERALS);
    let k = keys.find(function (x) { return norm(x) === n; });
    if (!k) k = keys.filter(function (x) { return norm(x).length > 2 && n.indexOf(norm(x)) >= 0; }).sort(function (a, b) { return b.length - a.length; })[0];
    return k ? MINERALS[k] : null;
  }
  function mineralName(name) {
    const m = mineral(name);
    return m ? Object.keys(MINERALS).find(function (k) { return MINERALS[k] === m; }) : '';
  }
  // Standard normal CDF (Abramowitz-Stegun 7.1.26 erf, error < 1.5e-7).
  function phi(x) {
    const z = Math.abs(x) / Math.SQRT2, t = 1 / (1 + 0.3275911 * z);
    const erf = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-z * z);
    return 0.5 * (1 + (x >= 0 ? erf : -erf));
  }
  /** P(a mined unit of this material has quality >= q). With quantization bands, a quality is reached by a roll in
   *  the first band whose mapped value is >= q. */
  function pAtLeast(materialName, q) {
    const m = mineral(materialName) || UNKNOWN, d = m.dist;
    let roll = q;
    if (m.bands) {
      const b = m.bands.find(function (x) { return x[2] >= q; });
      if (!b) return 0;
      roll = b[0];
    }
    if (roll <= d.min) return 1;
    if (roll > d.max) return 0;
    const lo = phi((d.min - d.mean) / d.sd), hi = phi((d.max - d.mean) / d.sd), at = phi((roll - d.mean) / d.sd);
    return Math.max(0, (hi - at) / (hi - lo));
  }

  // ---------------------------------------------------------------- slots (buyer's weighted band)
  function unique(a) { return a.filter(function (x, i) { return a.indexOf(x) === i; }); }
  /** The craft snapshot's slots: [{ name, material, quantity, unit, stats, effects }]. Snapshots from before slots
   *  were recorded give each effect its own slot. */
  function slots(craft) {
    if (!craft || !craft.effects) return [];
    if (craft.slots && craft.slots.length) {
      return craft.slots.map(function (s, i) {
        const effects = craft.effects.filter(function (e) { return e.slot === i; });
        return { name: s.name || 'Slot ' + (i + 1), material: s.material || '', quantity: s.quantity || null, unit: s.unit || 'scu',
          effects: effects, stats: unique(effects.map(function (e) { return e.stat; })) };
      }).filter(function (s) { return s.effects.length; });
    }
    return craft.effects.map(function (e, i) {
      return { name: e.stat + (craft.effects.length > 1 ? ' ' + (i + 1) : ''), material: '', quantity: null, unit: 'scu', effects: [e], stats: [e.stat] };
    });
  }
  /** How far an effect moves its stat from Q0 to Q1000, in pricing points (crafting.points), so a pip slot and a
   *  percent slot compare fairly. */
  function span(e) { return Math.abs(CR.points(e.stat, CR.effectAt(e, 1000) - CR.effectAt(e, 0))); }
  /** Slots with buyer weights summing to 1: a slot counts by sum(stat weight x span) of its effects.
   *  v = l.valuation ({ weights, materials }); defaults = the user's default stat weights. */
  function weightedSlots(craft, v, defaults) {
    v = v || {};
    const list = slots(craft).map(function (s) {
      const material = (v.materials && v.materials[s.name]) || s.material || '';
      const raw = s.effects.reduce(function (sum, e) { return sum + statWeight(e.stat, v.weights, defaults) * span(e); }, 0);
      return { name: s.name, material: material, known: !!mineral(material), fromBlueprint: !!s.material && material === s.material,
        quantity: s.quantity, unit: s.unit, stats: s.stats, raw: raw };
    });
    const total = list.reduce(function (a, s) { return a + s.raw; }, 0);
    list.forEach(function (s) { s.weight = total > 0 ? s.raw / total : 1 / list.length; delete s.raw; });
    return list;
  }
  /** Weighted quality from a buyer's slot qualities ({ slotName: q }), or null. */
  function weightedQuality(ws, qualities) {
    let sum = 0, w = 0;
    ws.forEach(function (s) { const q = Number(qualities[s.name]); if (isFinite(q)) { sum += s.weight * q; w += s.weight; } });
    return w > 0 ? Math.round(sum / w) : null;
  }
  function titleCase(s) { return String(s).toLowerCase().replace(/(^|\s)\S/g, function (c) { return c.toUpperCase(); }); }
  /** The description line that tells buyers the rule. */
  function ruleText(ws) {
    if (!ws.length) return '';
    const parts = ws.map(function (s) { return titleCase(s.name) + ' ' + Math.round(s.weight * 100) + '%' + (s.stats.length ? ' (' + s.stats.join(', ') + ')' : ''); });
    return 'Your quality band is the weighted average of your materials\' qualities: ' + parts.join(', ') + '.';
  }

  // ---------------------------------------------------------------- bonus-weighted bands
  /** +1 for a stat that rises with quality, -1 for one the blueprint lowers as quality rises (lower is better). */
  function direction(craft, stat) {
    return CR.bonusAt(craft, stat, 1000) < CR.bonusAt(craft, stat, 0) ? -1 : 1;
  }
  /** Weighted bonus in points at quality q: sum over stats of weight x bonus (percent points, or pips x
   *  crafting.flatUnit's points), every material at q. */
  function bonusValue(craft, q, weights, defaults) {
    // A stat the blueprint lowers as quality rises (recoil kick/smoothness/handling, quantum fuel burn: x1.2 -> x0.8) is
    // one where lower is better, so its drop counts as a bonus. Counted as a loss, it outweighed fire rate on FPS
    // weapons, the weighted bonus fell with quality and every band above the listed one was clamped to x1 (Amr,
    // 2026-11-30).
    return CR.stats(craft).reduce(function (sum, st) { return sum + statWeight(st, weights, defaults) * direction(craft, st) * CR.points(st, CR.bonusAt(craft, st, q)); }, 0);
  }
  /** Least-squares fit of log(mult / listed mult) = a + k * (bonus - listed bonus) over the market table's bands above
   *  the listed one. One usable band: a = 0. Nothing to fit: a = 0, k = 0.1 (about +10% per weighted bonus point). */
  function fitCurve(table, craft, weights, defaults) {
    const ref = table.bands[table.refBand], v0 = bonusValue(craft, ref.min, weights, defaults);
    const pts = [];
    table.bands.forEach(function (b, i) {
      if (i === table.refBand || b.min <= ref.min || b.negotiable || !(b.mult > 0)) return;
      const x = bonusValue(craft, b.min, weights, defaults) - v0;
      if (x > 0) pts.push([x, Math.log(b.mult / (ref.mult || 1))]);
    });
    const n = pts.length;
    if (!n) return { a: 0, k: 0.1, points: 0 };
    if (n === 1) return { a: 0, k: Math.max(0, pts[0][1] / pts[0][0]), points: 1 };
    const mx = pts.reduce(function (t, p) { return t + p[0]; }, 0) / n, my = pts.reduce(function (t, p) { return t + p[1]; }, 0) / n;
    const sxx = pts.reduce(function (t, p) { return t + (p[0] - mx) * (p[0] - mx); }, 0);
    const k = Math.max(0, sxx > 0 ? pts.reduce(function (t, p) { return t + (p[0] - mx) * (p[1] - my); }, 0) / sxx : 0.1);
    return { a: my - k * mx, k: k, points: n };
  }
  /**
   * The bonus-weighted table: a copy of `table` (the market or preset table it is fitted to) whose bands above the
   * listed one are priced by weighted bonus. Bands at or below the listed one, and negotiable ones, are kept; the
   * result never decreases. Returns { table, fit, rows: [{ label, min, max, vLo, vHi, oldMult, mult, negotiable }] }.
   */
  function modelTable(table, craft, weights, defaults) {
    const fit = fitCurve(table, craft, weights, defaults);
    const ref = table.bands[table.refBand], base = ref.mult || 1, v0 = bonusValue(craft, ref.min, weights, defaults);
    const out = JSON.parse(JSON.stringify(table));
    let prev = base;
    const rows = out.bands.map(function (b, i) {
      if (b.min > ref.min && !b.negotiable) {
        b.mult = Math.max(prev, Math.round(Math.exp(fit.a + fit.k * (bonusValue(craft, b.min, weights, defaults) - v0)) * base * 100) / 100);
      }
      if (!b.negotiable && b.mult > 0) prev = Math.max(prev, b.mult);
      return { label: b.label || (b.min + '-' + b.max), min: b.min, max: b.max, negotiable: !!b.negotiable, oldMult: table.bands[i].mult, mult: b.mult,
        vLo: bonusValue(craft, b.min, weights, defaults), vHi: bonusValue(craft, b.max, weights, defaults) };
    });
    delete out.thin;
    return { table: out, fit: fit, rows: rows };
  }

  // ---------------------------------------------------------------- production cost
  /** Price per unit (SCU, or per item for count-based ingredients) of a material: the user's own price, else UEX's
   *  (SCU ingredients only). prices = { uex: { name: price }, own: { name: price } }. Returns
   *  { price, source: 'own'|'uex'|'' }. */
  function materialPrice(material, prices, unit) {
    prices = prices || {};
    const look = function (map) {
      if (!map) return null;
      if (map[material] > 0) return Number(map[material]);
      const n = mineralName(material) || material, key = Object.keys(map).find(function (k) { return norm(k) === norm(n); });
      return key && map[key] > 0 ? Number(map[key]) : null;
    };
    const own = look(prices.own); if (own != null) return { price: own, source: 'own' };
    // UEX commodity prices are per SCU, so a count-based ingredient (unit 'unit', e.g. 58 Feynmaline) needs your own
    const uex = unit && unit !== 'scu' ? null : look(prices.uex); if (uex != null) return { price: uex, source: 'uex' };
    return { price: null, source: '' };
  }
  /** What one SCU (or piece) of a material costs at quality q or better: { each, price, source, est, note }.
   *  source 'own': the user's base price / roll odds; 'player': the average of other players' UEX listings at that
   *  quality (prices.player(material, q, unit) -> a deals.matPrice result; est = read off its price curve);
   *  'uex': commodity price / roll odds, SCU only; 'pending': the listings are still loading; '' = no price. */
  function unitCost(material, prices, q, unit) {
    const p = materialPrice(material, prices, unit), odds = Math.max(pAtLeast(material, q), 1e-6);
    if (p.source === 'own') return { each: p.price / odds, price: p.price, source: 'own', est: false, note: '' };
    const m = prices && prices.player ? prices.player(material, q, unit || 'scu') : null;
    if (m && m.pending) return { each: null, price: null, source: 'pending', est: false, note: 'reading UEX listings' };
    if (m && m.avg > 0) return { each: m.avg, price: m.avg, source: 'player', est: m.basis === 'curve', note: m.note || '' };
    if (p.price != null) return { each: p.price / odds, price: p.price, source: 'uex', est: false, note: (m && m.none) || '' };
    return { each: null, price: null, source: '', est: false, note: (m && m.none) || '' };
  }
  /** UEX /commodities rows -> { name: sell price per SCU }: the refined record where there is one ("Gold", not
   *  "Gold (Ore)", whose price is 0), its sell price (what the material fetches), else its buy price. */
  function commodityPrices(rows) {
    const out = {}, refined = {};
    (rows || []).forEach(function (r) {
      const price = Number(r.price_sell) > 0 ? Number(r.price_sell) : Number(r.price_buy) > 0 ? Number(r.price_buy) : 0;
      if (!price) return;
      const name = String(r.name || '').replace(/\s*\((ore|raw|pure)\)\s*$/i, '').trim();
      if (!name) return;
      const isRef = Number(r.is_refined) === 1;
      if (out[name] == null || (isRef && !refined[name])) { out[name] = price; refined[name] = isRef; }
    });
    return out;
  }

  /** Production cost of an item at quality q: sum of amount x unitCost. Slots that only move secondary stats are at
   *  secQ (default Q500, the free guarantee, as in an order's Materials needed), the others at q. Returns { total,
   *  complete, missing: [materials], slots: [{ name, material, quantity, unit, q, price, source, est, note, cost }] };
   *  slots without an amount or a price have cost null and make the total incomplete: it is then only a lower bound. */
  function productionCost(craft, prices, q, v, secQ) {
    const flags = CR.secondarySlots(craft), secNames = ((craft && craft.slots) || []).filter(function (s, i) { return flags[i]; }).map(function (s) { return s.name; });
    const list = weightedSlots(craft, v, null).map(function (s) {
      const at = secNames.indexOf(s.name) >= 0 ? (secQ != null ? secQ : Math.min(q, 500)) : q;
      const p = unitCost(s.material, prices, at, s.unit);
      const cost = s.quantity > 0 && p.each != null ? s.quantity * p.each : null;
      return { name: s.name, material: s.material, quantity: s.quantity, unit: s.unit, q: at, price: p.price, source: p.source, est: p.est, note: p.note, cost: cost };
    });
    const known = list.filter(function (s) { return s.cost != null; });
    return { total: known.reduce(function (t, s) { return t + s.cost; }, 0), complete: list.length > 0 && known.length === list.length,
      missing: unique(list.filter(function (s) { return s.cost == null; }).map(function (s) { return s.material || s.name; })), slots: list };
  }
  /** Extra production cost of the secondary-only slots at quality q instead of the free 500: null when an amount or
   *  price is missing, or there are none. */
  function secondaryExtraCost(craft, prices, q, v) {
    const flags = CR.secondarySlots(craft);
    if (!flags.some(Boolean)) return null;
    const names = craft.slots.filter(function (s, i) { return flags[i]; }).map(function (s) { return s.name; });
    const at = function (x) {
      return productionCost(craft, prices, x, v, x).slots.filter(function (s) { return names.indexOf(s.name) >= 0; })
        .reduce(function (t, s) { return t == null || s.cost == null ? null : t + s.cost; }, 0);
    };
    const hi = at(q), lo = at(500);
    return hi == null || lo == null ? null : Math.max(0, hi - lo);
  }
  /** Cost per band (at each band's lowest quality) beside its price: [{ label, cost, price, markup, belowFloor }].
   *  basePrice = the list price; floor = warn when price < floor x cost. */
  function bandCosts(table, craft, prices, v, basePrice, step, floor) {
    floor = floor > 0 ? floor : DEFAULT_COST_FLOOR;
    const roundTo = function (x, s) { return s > 0 ? Math.round(x / s) * s : Math.round(x); };
    return table.bands.map(function (b) {
      const c = productionCost(craft, prices, b.min, v);
      const price = b.negotiable || !(basePrice > 0) ? null : roundTo(basePrice * b.mult, step);
      const cost = c.total > 0 ? c.total : null;
      return { label: b.label || (b.min + '-' + b.max), min: b.min, cost: cost, complete: c.complete, price: price,
        markup: price && cost && c.complete ? price / cost : null, belowFloor: !!(price && cost && price < floor * cost) };
    });
  }

  // ---------------------------------------------------------------- the listing's weighted pricing state
  /** True when a listing is priced this way by default: it has a blueprint with quality effects and a band table. */
  function isCrafted(l) {
    return !!(l && l.craft && l.craft.effects && l.craft.effects.length && l.table && l.table.kind !== 'pips' && l.table.bands && l.table.bands.length);
  }
  /** List price from the UEX price and the user's multiplier: to the nearest 1,000 UEC from 10,000 up. */
  function listPrice(uexPrice, multiplier) {
    const x = Number(uexPrice) * (Number(multiplier) > 0 ? Number(multiplier) : 1);
    return x >= 10000 ? Math.round(x / 1000) * 1000 : Math.round(x);
  }
  /**
   * Starts weighted pricing on a crafted listing that has none yet: l.valuation = { baseTable (the market or preset
   * table the curve is fitted to: the current table), weights, materials (kept from v1.5), multiplier 1, uexPrice
   * (the current list price), manual false, rule }. Returns true when it started.
   */
  function setup(l) {
    if (!isCrafted(l) || (l.valuation && l.valuation.baseTable)) return false;
    const old = l.valuation || {};
    l.valuation = { baseTable: JSON.parse(JSON.stringify(l.table)), weights: old.weights || {}, materials: old.materials || {},
      multiplier: 1, uexPrice: Number(l.price) > 0 ? Number(l.price) : null, manual: false, rule: '' };
    return true;
  }
  /** Re-prices a crafted listing from its weighted state: the bonus-weighted table (unless the user edits the table by
   *  hand), the description's weighting rule, and list price = UEX price x multiplier. Returns the model or null. */
  function apply(l, defaults) {
    const v = l.valuation;
    if (!isCrafted(l) || !v || !v.baseTable) return null;
    const model = modelTable(v.baseTable, l.craft, v.weights, defaults);
    if (!v.manual) { model.table.name = l.table.name || model.table.name; l.table = model.table; }
    v.rule = ruleText(weightedSlots(l.craft, v, defaults));
    if (v.uexPrice > 0) l.price = listPrice(v.uexPrice, v.multiplier);
    return model;
  }

  return { MINERALS, DEFAULT_COST_FLOOR, isCrafted, listPrice, setup, apply, defaultWeight, statWeight, mineral, mineralName, phi, pAtLeast, slots, weightedSlots,
    weightedQuality, ruleText, direction, bonusValue, fitCurve, modelTable, materialPrice, unitCost, commodityPrices, productionCost, secondaryExtraCost, bandCosts };
});
