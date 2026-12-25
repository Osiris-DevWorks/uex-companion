/* Pricing-table logic. UMD: works in Node (tests, main process) and the browser (renderer). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else { root.UEX = root.UEX || {}; root.UEX.pricing = factory(); }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // UEX quality tiers (0 = unspecified, not a band)
  const UEX_TIERS = [
    { tier: 1, min: 1, max: 499 }, { tier: 2, min: 500, max: 599 }, { tier: 3, min: 600, max: 699 },
    { tier: 4, min: 700, max: 799 }, { tier: 5, min: 800, max: 899 }, { tier: 6, min: 900, max: 949 },
    { tier: 7, min: 950, max: 1000 },
  ];

  // Band names buyers see next to the quality range (Amr, 2026-11-29; settings.bandNames). The tiers are UEX's own
  // quality tiers 2-7, so 900-949 and 950-1000 get different names. 'numbers' shows ranges only. The scheme is
  // module state: the renderer (app.js) and main (prepare) set it from the setting before building text.
  const BAND_TIERS = [[500, 599], [600, 699], [700, 799], [800, 899], [900, 949], [950, 1000]];
  const BAND_NAMES = {
    rarity: ['Common', 'Uncommon', 'Rare', 'Epic', 'Legendary', 'Mythic'],
    letters: ['Standard', 'Tier C', 'Tier B', 'Tier A', 'Tier S', 'Tier S+'], // 5xx is store stock, not a grade (Amr)
  };
  const DEFAULT_BAND_NAMES = 'rarity';
  let bandNames = DEFAULT_BAND_NAMES;
  function setBandNames(scheme) { bandNames = BAND_NAMES[scheme] || scheme === 'numbers' ? scheme : DEFAULT_BAND_NAMES; }
  function getBandNames() { return bandNames; }
  function bandRange(b) { return b.min === b.max ? String(b.min) : b.min + '-' + b.max; }
  /** The tier name of a band (a band spanning several tiers joins the first and last, e.g. "Legendary-Mythic"),
   *  or '' for numbers only, quality below 500 and upgrade-pip tables. */
  function bandName(b, scheme) {
    const names = BAND_NAMES[scheme || bandNames];
    if (!names || !b || !(b.min >= 500) || b.max > 1000) return '';
    const first = BAND_TIERS.findIndex(function (t) { return b.min <= t[1]; });
    const last = BAND_TIERS.findIndex(function (t) { return b.max <= t[1]; });
    if (first < 0 || last < 0) return '';
    return first === last ? names[first] : names[first] + '-' + names[last];
  }
  /** "Rare (700-799)", the range alone without a name, or the band's own custom label. */
  function bandLabel(b, scheme) {
    if (b.label) return b.label;
    const n = bandName(b, scheme);
    return n ? n + ' (' + bandRange(b) + ')' : bandRange(b);
  }

  /** A band's quality range as buyers see it (Amr, 2026-12-19): crafting gives a tier, not an exact number, so
   *  listings say "5xx" instead of "500-599". 500-599 -> "5xx", 500-699 -> "5xx-6xx", 900-949 -> "90x-94x",
   *  950-1000 -> "95x+", 0-499 -> "Below 5xx"; ranges that do not fall on tens keep their numbers. */
  function tierRange(b) {
    const lo = Number(b.min), top = Number(b.max) >= 999, hi = top ? 999 : Number(b.max);
    if (!isFinite(lo) || !isFinite(hi) || hi < lo) return bandRange(b);
    if (lo === 0 && (hi + 1) % 100 === 0) return 'Below ' + (hi + 1) / 100 + 'xx';
    if (lo % 100 === 0 && (hi + 1) % 100 === 0) {
      const a = lo / 100, z = (hi + 1) / 100 - 1;
      return a === z ? a + 'xx' : a + 'xx-' + z + 'xx';
    }
    if (lo % 10 === 0 && (hi + 1) % 10 === 0) {
      if (top) return lo / 10 + 'x+';
      const a = lo / 10, z = (hi + 1) / 10 - 1;
      return a === z ? a + 'x' : a + 'x-' + z + 'x';
    }
    return bandRange(b);
  }
  /** bandLabel for buyers: "Rare (7xx)", the tier range alone without a name, or the band's own custom label. */
  function tierLabel(b, scheme) {
    if (b.label) return b.label;
    const n = bandName(b, scheme);
    return n ? n + ' (' + tierRange(b) + ')' : tierRange(b);
  }
  /** Rewrites exact ranges in a label made by bandLabel ("Rare (700-799)") as tiers ("Rare (7xx)"), for text that
   *  stored the label, e.g. order lines in an invoice. */
  function tierText(label) {
    return String(label || '').replace(/\b(\d{1,4})-(\d{1,4})\b/g, function (m, a, z) { return tierRange({ min: Number(a), max: Number(z) }); });
  }
  const TIER_NOTE = 'Every item in a tier is the same price.';

  // Excel-style half-up rounding to a step (step 0/1 = nearest UEC)
  function roundTo(value, step) {
    const s = step > 0 ? step : 1;
    return Math.round(value / s + 1e-9) * s;
  }

  function fmtMult(m) {
    // 1.0 -> "1", 2.25 -> "2.25", 0.15 -> "0.15"
    return String(Math.round(m * 1000) / 1000);
  }

  function fmtUEC(n) {
    if (n == null || isNaN(n)) return '';
    if (n >= 1e6) { const v = n / 1e6; return (Math.round(v * 100) / 100) + 'M'; }
    if (n >= 1e3) { const v = n / 1e3; return (Math.round(v * 10) / 10) + 'K'; }
    return String(n);
  }

  /**
   * table = { name, bands:[{min,max,label?,mult,negotiable?}], refBand: index of the listed-price band,
   *           negotiableFrom?: number, notes? }
   * Returns rows with computed price for the given base (list) price.
   */
  function computeRows(table, basePrice, step) {
    const prices = bandPrices(table, basePrice, step);
    return table.bands.map(function (b, i) {
      const price = prices[i];
      return { index: i, label: bandLabel(b), min: b.min, max: b.max, mult: b.mult, price: price, negotiable: !!b.negotiable };
    });
  }

  function bandForQuality(table, q) {
    for (let i = 0; i < table.bands.length; i++) if (q >= table.bands[i].min && q <= table.bands[i].max) return i;
    return -1;
  }

  /**
   * Builds the listing description. The list price is for the reference band; the text tells buyers
   * the multiplier for each band so only the list price ever needs editing.
   */
  function buildDescription(table, opts) {
    opts = opts || {};
    const noun = opts.itemNoun || 'item';
    const ref = table.bands[table.refBand != null ? table.refBand : 0];
    // one band per line, in table order (negotiable bands say so instead of a multiplier); opts.bandExtra(band) adds
    // bracketed text to a band's line (crafting stat bonuses) and opts.bandNote explains it after the lines
    // With opts.price (the list price) each line shows the band's price instead of its multiplier (Amr, 2026-11-30:
    // buyers should not have to calculate); bandPrices gives the same numbers the app and the pricing image show.
    const prices = opts.price > 0 ? bandPrices(table, opts.price, opts.step) : null;
    // opts.tiers: quality as tiers ("Rare (7xx)") instead of exact ranges, for listing text buyers read
    const lab = opts.tiers ? tierLabel : bandLabel, rng = opts.tiers ? tierRange : bandRange, word = opts.tiers ? 'tier' : 'band';
    // opts.bandStats(band) returns one line per changed stat; each band then gets its own block (price line, "- stat"
    // lines, blank line) so long crafted descriptions stay readable (Amr, 2026-11-30: "good spacing for readability").
    const blocks = table.bands.map(function (b, i) {
      const v = b.negotiable ? 'negotiable' : prices ? fmtPrice(prices[i]) + ' ' + (opts.currency || 'aUEC') : 'x' + fmtMult(b.mult);
      if (opts.bandStats) {
        const st = opts.bandStats(b) || [];
        return [lab(b) + ': ' + v].concat(st.map(function (t) { return '- ' + t; })).join('\n');
      }
      const extra = opts.bandExtra ? opts.bandExtra(b) : '';
      return lab(b) + ': ' + v + (extra ? ' (' + extra + ')' : '');
    });
    const refName = ref.label ? '' : bandName(ref);
    const refText = refName ? refName + ', ' + rng(ref) : 'quality ' + lab(ref);
    const head = prices ? 'Price by quality ' + word + ' (listed price is for ' + refText + '):'
      : 'Listed price is for ' + refText + '. Multiply it by your ' + noun + "'s quality " + word + ':';
    let text = head + '\n\n' + blocks.join(opts.bandStats ? '\n\n' : '\n');
    if (opts.tiers) text += '\n\n' + TIER_NOTE;
    const note = (opts.bandStats || opts.bandExtra) && opts.bandNote ? opts.bandNote : '';
    const tail = [note, opts.rule].filter(Boolean).join('\n');
    if (tail) text += '\n\n' + tail;
    if (opts.link) text += '\n\n' + opts.link;
    if (opts.footer) text += '\n\n' + opts.footer;
    if (opts.extra) text += '\n' + opts.extra;
    return text;
  }

  /** Each band's price from the list price: the listed band is the list price itself, the others list price x
   *  multiplier rounded to `step` (null for negotiable bands). */
  function bandPrices(table, price, step) {
    const refIdx = table.refBand != null ? table.refBand : 0;
    return table.bands.map(function (b, i) {
      if (b.negotiable) return null;
      // a price typed into the band (b.exact, table editor) is kept to the unit instead of rounded to the step
      return i === refIdx ? Number(price) : roundTo(Number(price) * b.mult, b.exact || step == null ? 0 : step);
    });
  }
  function fmtPrice(v) { return Math.round(Number(v)).toLocaleString('en-US'); }

  /** Multiple-line table version (optional, uses real prices) for descriptions that want explicit UEC. */
  function buildPriceListText(table, basePrice, step) {
    return computeRows(table, basePrice, step).map(function (r) {
      return r.label + ': ' + (r.negotiable ? 'negotiable' : r.price.toLocaleString('en-US') + ' UEC (x' + fmtMult(r.mult) + ')');
    }).join('\n');
  }

  /** Linear table: price(band k) = base + k*stepUp, as multipliers of base. */
  function linearMultipliers(bandCount, refIndex, basePrice, perBandIncrease) {
    const out = [];
    for (let i = 0; i < bandCount; i++) out.push(i < refIndex ? null : (basePrice + (i - refIndex) * perBandIncrease) / basePrice);
    return out;
  }

  /** Geometric table: each band is `factor` times the previous (pure 1.5x curve etc.). */
  function geometricMultipliers(bandCount, refIndex, factor) {
    const out = [];
    for (let i = 0; i < bandCount; i++) out.push(Math.pow(factor, i - refIndex));
    return out;
  }

  function median(a) {
    const s = a.slice().sort(function (x, y) { return x - y; });
    const m = Math.floor(s.length / 2);
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  }
  function mean(a) { return a.reduce(function (x, y) { return x + y; }, 0) / a.length; }

  // "Fit curve to:" (Amr 2026-12-09): which centre of the market prices a band's multiplier follows. 'median' (the
  // default, and what every fit used before), 'mean' (the average) or 'mid' (halfway between the two).
  const FIT_STATS = [{ value: 'median', label: 'Market median' }, { value: 'mean', label: 'Market average' },
    { value: 'mid', label: 'Midpoint of median and average' }];
  /** Centre of positive numbers `a` by `stat` (see FIT_STATS); null for an empty list. */
  function center(a, stat) {
    if (!a.length) return null;
    if (stat === 'mean') return mean(a);
    if (stat === 'mid') return (median(a) + mean(a)) / 2;
    return median(a);
  }

  /**
   * Fits multipliers from marketplace observations.
   * obs: [{ item: 'id or name', quality: 0..1000, price: number }]  (quality 0/blank ignored)
   * bands: [{min,max}] ; refIndex: band whose price is the base.
   * Method: per item, reference = median price inside the ref band; each observation -> log(price/ref);
   * per band, median of those logs across all items; exponentiate; force non-decreasing above the ref band.
   * With `prior` (multipliers per band, as from priorCurve), an item with nothing in the ref band is still used: its
   * reference is placed where the prior puts it (median of price / prior over its observations), so its bands add
   * their shape relative to each other. Crafted parts rarely list below 800 (V801-11: 15 listings, all 788+, and
   * no 500-599 anywhere in its category), and without this every one of them was dropped (Amr, 2026-11-30).
   * `stat` (FIT_STATS: 'median' default, 'mean', 'mid') picks the centre used for each item's reference price and for
   * each band's multiplier (the median of the log-ratios is the median ratio; the average is of the ratios themselves).
   * Returns [{ mult, n, items, thin }]  (mult null if no data)
   */
  function fitMultipliers(obs, bands, refIndex, prior, stat) {
    const byItem = {};
    obs.forEach(function (o) {
      if (!(o.quality > 0) || !(o.price > 0)) return;
      (byItem[o.item] = byItem[o.item] || []).push(o);
    });
    const ref = bands[refIndex];
    const logsByBand = bands.map(function () { return []; });
    const itemsByBand = bands.map(function () { return {}; });
    Object.keys(byItem).forEach(function (k) {
      const list = byItem[k];
      const refPrices = list.filter(function (o) { return o.quality >= ref.min && o.quality <= ref.max; }).map(function (o) { return o.price; });
      let r;
      if (refPrices.length) r = center(refPrices, stat);
      else {
        if (!prior) return;
        const anchors = [];
        list.forEach(function (o) {
          const i = bands.findIndex(function (b) { return o.quality >= b.min && o.quality <= b.max; });
          if (i >= 0 && prior[i] > 0) anchors.push(Math.log(o.price / prior[i]));
        });
        // one populated band carries no shape: its observations would only echo the prior
        const used = {}; list.forEach(function (o) { const i = bands.findIndex(function (b) { return o.quality >= b.min && o.quality <= b.max; }); if (i >= 0 && prior[i] > 0) used[i] = 1; });
        if (Object.keys(used).length < 2) return;
        r = Math.exp(median(anchors));
      }
      list.forEach(function (o) {
        for (let i = 0; i < bands.length; i++) {
          if (o.quality >= bands[i].min && o.quality <= bands[i].max) {
            logsByBand[i].push(Math.log(o.price / r));
            itemsByBand[i][k] = 1;
            break;
          }
        }
      });
    });
    const res = bands.map(function (b, i) {
      const L = logsByBand[i];
      const m = !L.length ? null : stat === 'mean' || stat === 'mid' ? center(L.map(Math.exp), stat) : Math.exp(median(L));
      return { mult: m, n: L.length, items: Object.keys(itemsByBand[i]).length, thin: L.length < 5 };
    });
    res[refIndex].mult = 1;
    // enforce monotone non-decreasing above the reference band
    let prev = 1;
    for (let i = refIndex + 1; i < res.length; i++) {
      if (res[i].mult == null) continue;
      if (res[i].mult < prev) res[i].mult = prev;
      prev = res[i].mult;
    }
    return res;
  }

  // ---------------------------------------------------------------- pricing methods (Amr 2026-12-10)
  const FIB = [1, 2, 3, 5, 8, 13, 21, 34, 55, 89, 144, 233, 377, 610, 987];
  const FIB_STARTS = [1, 2, 3, 5, 8];
  /**
   * Fibonacci scaling: the listed band is Fibonacci number `start` (1, 2, 3, 5 or 8) and each priced band above it
   * takes the next number, so its multiplier is F(next) / start: start 2 gives x1.5, x2.5, x4, x6.5 ...; start 1 gives
   * x2, x3, x5, x8. Bands at or below the listed one and negotiable ones keep their multipliers. Returns the
   * multipliers (one per band).
   */
  function fibonacciMultipliers(table, start) {
    let i = FIB.indexOf(Number(start)); if (i < 0) i = 1;
    const s = FIB[i];
    let k = 0;
    return table.bands.map(function (b, j) {
      if (j <= table.refBand || b.negotiable) return b.mult;
      k++;
      return FIB[Math.min(i + k, FIB.length - 1)] / s;
    });
  }
  /** Fixed markup over production cost: each band's price = markup x its cost (costs[i], at the band's lowest
   *  quality), rounded to `step`; null where there is no cost or the band is negotiable. */
  function markupPrices(table, costs, markup, step) {
    return table.bands.map(function (b, i) {
      const c = Number(costs[i]);
      return b.negotiable || !(c > 0) || !(markup > 0) ? null : Math.max(roundTo(c * markup, step), step > 0 ? step : 1);
    });
  }
  /**
   * Sets every band from UEC prices, in place: the listed band's price becomes the list price (returned; the current
   * `base` when prices has none for it), every other band with a price gets multiplier price / list price. A price
   * that is not a multiple of `step` is kept to the unit (b.exact). Bands without a price keep their multiplier.
   */
  function setBandPrices(table, prices, base, step) {
    const nb = prices[table.refBand] > 0 ? Number(prices[table.refBand]) : Number(base);
    if (!(nb > 0)) return 0;
    table.bands.forEach(function (b, j) {
      const p = Number(prices[j]);
      if (j === table.refBand) { b.mult = 1; delete b.exact; return; }
      if (b.negotiable || !(p > 0)) return;
      const onStep = step > 0 && roundTo(p, step) === p;
      b.mult = onStep ? Math.round(p / nb * 10000) / 10000 : p / nb;
      if (onStep && roundTo(nb * b.mult, step) !== p) b.mult = p / nb; // 4 decimals not enough at this size
      if (onStep) delete b.exact; else b.exact = true;
    });
    return nb;
  }

  /** Round multipliers to something readable (2 sig figs-ish). */
  function tidyMultiplier(m) {
    if (m == null) return null;
    if (m < 1) return Math.round(m * 100) / 100;
    if (m < 10) return Math.round(m * 20) / 20;
    return Math.round(m * 2) / 2;
  }

  /**
   * Copy of `table` that starts at the band containing quality q, for items whose lower qualities sell in in-game
   * stores (e.g. q = 600 when 500-599 is shop stock): lower bands are dropped and that band becomes the listed one at
   * x1, the rest rebased to it. null when q falls in no band, or in a negotiable or unpriced one.
   */
  /** New tables start at 500-599 (Amr 2026-12-10: "the 0-499 band should be off by default"): a copy without the
   *  bands that end below 500, unless one of them is the listed band or nothing would be left. */
  const LOW_OFF_BELOW = 500;
  function dropLow(table) {
    if (!table || !Array.isArray(table.bands)) return table;
    const t = JSON.parse(JSON.stringify(table)), ref = t.bands[t.refBand];
    if (ref && ref.max < LOW_OFF_BELOW) return t;
    const keep = t.bands.filter(function (b) { return !(b.max < LOW_OFF_BELOW); });
    if (!keep.length || keep.length === t.bands.length) return t;
    t.bands = keep; t.refBand = Math.max(0, keep.indexOf(ref));
    return t;
  }
  function startAt(table, q) {
    const i = bandForQuality(table, q);
    if (i < 0 || table.bands[i].negotiable || !(table.bands[i].mult > 0)) return null;
    const first = table.bands[i], base = first.mult;
    const t = JSON.parse(JSON.stringify(table));
    t.bands = t.bands.filter(function (b) { return b.min >= first.min; }).sort(function (a, b) { return a.min - b.min; });
    t.bands.forEach(function (b) { b.mult = b.min === first.min ? 1 : tidyMultiplier(b.mult / base); });
    t.refBand = 0;
    t.name = fromName(table, first);
    return t;
  }
  function fromName(table, band) { return String(table.name || 'Table').replace(/ \(from [^)]*\)$/, '') + ' (from ' + bandLabel(band) + ')'; }

  /**
   * Makes band i the listed one (x1), in place, without changing any band's price at list price `base`: the new list
   * price is band i's price, and every multiplier is re-derived from the band prices (rescaling the ratios alone would
   * drift by the rounding of the new list price). Returns the new list price. Without a base (0/null) only the ratios
   * are rescaled and 0 is returned.
   */
  function relist(table, i, base, step) {
    const b = table.bands[i], f = b.mult || 1;
    const shown = base > 0 ? computeRows(table, base, step) : null;
    const nb = shown ? roundTo(base * f, step) : 0;
    table.bands.forEach(function (x, j) {
      const keep = nb > 0 && shown[j].price > 0;
      const m = keep ? shown[j].price / nb : x.mult / f;
      x.mult = x.exact && keep ? m : Math.round(m * 10000) / 10000; // a typed price stays to the unit
    });
    table.refBand = i; b.mult = 1; delete b.negotiable;
    return nb;
  }

  /** startAt for a table that already has a list price: the same bands are dropped, but every remaining band keeps its
   *  price at `base` (see relist). Returns { table, base } (base = the new list price), or null like startAt. */
  function startAtPrice(table, q, base, step) {
    const i = bandForQuality(table, q);
    if (i < 0 || table.bands[i].negotiable || !(table.bands[i].mult > 0) || !(base > 0)) return null;
    const t = JSON.parse(JSON.stringify(table)), first = t.bands[i];
    const nb = relist(t, i, base, step);
    t.bands = t.bands.filter(function (b) { return b.min >= first.min; }).sort(function (a, b) { return a.min - b.min; });
    t.refBand = t.bands.indexOf(first);
    t.name = fromName(table, first);
    return { table: t, base: nb };
  }

  // ---------------------------------------------------------------- market-built tables
  // UEX tier bands; the list price is for 500-599.
  const STD_BANDS = [{ min: 0, max: 499 }, { min: 500, max: 599 }, { min: 600, max: 699 }, { min: 700, max: 799 },
    { min: 800, max: 899 }, { min: 900, max: 949 }, { min: 950, max: 1000 }];
  const STD_REF = 1;
  const MIN_BAND_OBS = 3; // a band needs this many observations before its fitted multiplier is trusted

  /** Quality written in listing text: "Q860", "860Q", "760quality", "Q 963"; a range like "Q500-599" gives its midpoint. */
  function parseQuality(text) {
    const s = String(text || '');
    // tiers as this app writes them since v1.9.43: "Q5xx" -> 550, "Q90x-94x" -> 925, "Q95x+" -> 975
    let t = /\bq\s?(\d)(\d)?x(x)?(?:-(\d)(\d)?x(x)?|(\+))?/i.exec(s);
    if (t) {
      const lo = t[3] || !t[2] ? Number(t[1]) * 100 : Number(t[1] + t[2]) * 10;
      const hi = t[7] ? 1000 : t[4] ? (t[6] || !t[5] ? Number(t[4]) * 100 + 99 : Number(t[4] + t[5]) * 10 + 9) : t[3] || !t[2] ? lo + 99 : lo + 9;
      if (hi >= lo && hi <= 1000) return Math.round((lo + hi) / 2);
    }
    let m = /\bq\s?(\d{3,4})\s?-\s?(\d{3,4})\b/i.exec(s);
    if (m) { const a = Number(m[1]), b = Number(m[2]); return b >= a && b <= 1000 ? Math.round((a + b) / 2) : null; }
    m = /\bq\s?(\d{3,4})\b/i.exec(s) || /\b(\d{3,4})\s?(?:q|qual|quality)\b/i.exec(s);
    const q = m ? Number(m[1]) : NaN;
    return q >= 1 && q <= 1000 ? q : null;
  }

  /** Rows from GET /marketplace_prices_averages -> observations. UEX quality_tier 1..7 are exactly STD_BANDS
   *  (tier 0 = no quality stated, skipped); each row stands at its band's midpoint, priced at the monthly average. */
  function averagesToObs(rows) {
    return (rows || []).filter(function (r) {
      return Number(r.quality_tier) >= 1 && Number(r.quality_tier) <= STD_BANDS.length && (!r.operation || r.operation === 'sell') && (!r.currency || r.currency === 'UEC');
    }).map(function (r) {
      const b = STD_BANDS[Number(r.quality_tier) - 1];
      return { item: String(r.id_item), quality: Math.round((b.min + b.max) / 2), price: Number(r.price_avg_month || r.price_avg) };
    }).filter(function (o) { return o.price > 0; });
  }

  /** Reference curve: per band, the median multiplier (relative to each table's listed band) across `tables`. */
  function priorCurve(tables, bands) {
    return bands.map(function (b) {
      const mid = (b.min + b.max) / 2;
      const vals = tables.filter(function (t) { return t.kind !== 'pips'; }).map(function (t) {
        const i = bandForQuality(t, mid);
        return i < 0 || t.bands[i].negotiable ? null : t.bands[i].mult / t.bands[t.refBand].mult;
      }).filter(function (v) { return v != null; });
      return vals.length ? median(vals) : null;
    });
  }

  /** Weighted isotonic regression (pool-adjacent-violators): the non-decreasing sequence closest to y. */
  function isotonic(y, w) {
    const blocks = [];
    y.forEach(function (v, i) {
      blocks.push({ s: v * w[i], w: w[i], n: 1 });
      while (blocks.length > 1 && blocks[blocks.length - 2].s / blocks[blocks.length - 2].w > blocks[blocks.length - 1].s / blocks[blocks.length - 1].w) {
        const b = blocks.pop(), a = blocks[blocks.length - 1]; a.s += b.s; a.w += b.w; a.n += b.n;
      }
    });
    const out = [];
    blocks.forEach(function (b) { for (let k = 0; k < b.n; k++) out.push(b.s / b.w); });
    return out;
  }

  const SHRINK = 3; // a band's estimate counts as SHRINK observations of the reference curve (empirical-Bayes style)

  /**
   * Best-effort multiplier table for an item from asking prices.
   * target: observations for the item itself; peers: observations for other items in its category, each
   * { item, quality, price }. opts = { prior: multipliers per band (priorCurve), name, itemNoun }.
   * 1. Per band, the item's own fit if it has MIN_BAND_OBS observations there, else the pooled (item + category) fit.
   * 2. Shrink each estimate toward the prior in log space by its sample size: n / (n + SHRINK) data, the rest prior.
   * 3. Bands with no data: geometric interpolation between neighbours, the prior's shape beyond them.
   * 4. Weighted isotonic fit so price never falls as quality rises; the listed band is pinned at exactly x1.
   * Returns { table, report: [{ label, mult, n, source: 'item'|'category'|'blended'|'filled'|'reference' }], marketBands }.
   */
  function marketTable(target, peers, opts) {
    opts = opts || {};
    const bands = STD_BANDS, ref = STD_REF, prior = opts.prior || bands.map(function (b, i) { return Math.pow(1.5, i - ref); });
    const own = fitMultipliers(target, bands, ref, prior, opts.stat);
    const pooled = fitMultipliers(target.concat(peers || []), bands, ref, prior, opts.stat);
    const logm = [], src = [], n = [];
    bands.forEach(function (b, i) {
      if (i === ref) { logm[i] = 0; src[i] = 'reference'; n[i] = own[i].n || pooled[i].n; return; }
      const est = own[i].n >= MIN_BAND_OBS ? { m: own[i].mult, n: own[i].n, s: 'item' }
        : pooled[i].n > 0 && pooled[i].mult != null ? { m: pooled[i].mult, n: pooled[i].n, s: pooled[i].n >= MIN_BAND_OBS ? 'category' : 'blended' } : null;
      if (!est) { logm[i] = null; src[i] = 'filled'; n[i] = 0; return; }
      logm[i] = (est.n * Math.log(est.m) + SHRINK * Math.log(prior[i])) / (est.n + SHRINK);
      src[i] = est.s; n[i] = est.n;
    });
    const known = logm.map(function (v, i) { return v != null ? i : -1; }).filter(function (i) { return i >= 0; });
    bands.forEach(function (b, i) {
      if (logm[i] != null) return;
      const lo = known.filter(function (k) { return k < i; }).pop(), hi = known.find(function (k) { return k > i; });
      if (lo != null && hi != null) logm[i] = logm[lo] + (logm[hi] - logm[lo]) * (i - lo) / (hi - lo);
      else if (lo != null) logm[i] = logm[lo] + Math.log(prior[i] / prior[lo]);
      else logm[i] = logm[hi] + Math.log(prior[i] / prior[hi]);
    });
    const w = bands.map(function (b, i) { return i === ref ? 1e9 : src[i] === 'filled' ? 1 : n[i] + SHRINK; });
    const fitted = isotonic(logm, w);
    const mult = fitted.map(function (v, i) { return i === ref ? 1 : i < ref ? Math.min(1, Math.exp(v)) : Math.max(1, Math.exp(v)); });
    const marketBands = src.filter(function (s) { return s === 'item' || s === 'category'; }).length;
    const table = {
      name: opts.name || 'Market fit', itemNoun: opts.itemNoun || 'item', refBand: ref,
      bands: bands.map(function (b, i) { return { min: b.min, max: b.max, mult: i === ref ? 1 : tidyMultiplier(mult[i]) }; }),
      thin: marketBands < 4 || src.some(function (s) { return s === 'filled' || s === 'blended'; }),
      notes: 'Built ' + new Date().toISOString().slice(0, 10) + ' from ' + target.length + ' price point(s) for this item and ' + (peers || []).length +
        ' for its category (asking prices and tier averages). Bands: ' + bands.map(function (b, i) { return bandLabel(b) + ' ' + src[i] + (n[i] ? ' (' + n[i] + ')' : ''); }).join(', ') + '.',
    };
    return {
      table: table, marketBands: marketBands,
      report: bands.map(function (b, i) { return { label: bandLabel(b), mult: table.bands[i].mult, n: n[i] || 0, source: src[i] }; }),
    };
  }

  return { dropLow, LOW_OFF_BELOW, UEX_TIERS, BAND_TIERS, BAND_NAMES, DEFAULT_BAND_NAMES, setBandNames, getBandNames, bandRange, bandName, bandLabel, tierRange, tierLabel, tierText, TIER_NOTE, roundTo, fmtMult, fmtUEC, computeRows, bandPrices, fmtPrice, bandForQuality, buildDescription,
    buildPriceListText, linearMultipliers, geometricMultipliers, fitMultipliers, tidyMultiplier, startAt, relist, startAtPrice, median, mean, center, FIT_STATS, FIB_STARTS, fibonacciMultipliers, markupPrices, setBandPrices,
    STD_BANDS, STD_REF, parseQuality, averagesToObs, priorCurve, isotonic, marketTable };
});
