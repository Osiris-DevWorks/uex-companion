/* Built-in multiplier tables and item presets, from the UEX research done for this project.
 * Multipliers are relative to the 500-599 band price (the listed price). Based on ASKING prices (UEX exposes no
 * completed-sale data), so edit freely. Thin-data tables are flagged. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else { root.UEX = root.UEX || {}; root.UEX.presets = factory(); }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  function mk(name, noun, refBand, rows, extra) {
    return Object.assign({
      name: name, itemNoun: noun, refBand: refBand,
      bands: rows.map(function (r) {
        const b = { min: r[0], max: r[1], mult: r[2] };
        if (r[3]) b.negotiable = true;
        if (r[4]) b.label = r[4];
        return b;
      }),
    }, extra || {});
  }

  const tables = {
    crossbow: mk('Crossbow (100-point bands)', 'crossbow', 5, [
      [0, 99, 0.15], [100, 199, 0.2], [200, 299, 0.3], [300, 399, 0.5], [400, 499, 0.7], [500, 599, 1.0],
      [600, 699, 1.5], [700, 799, 2.25], [800, 899, 3.0], [900, 1000, 5.0], [980, 1000, 5.0, true, '980+'],
    ], { notes: 'Same curve for Novian, Nighthunter, Wildshot, Ghostmaker. 980+ is negotiable.' }),

    ndb30: mk('NDB-30 Repeater (UEX tiers)', 'repeater', 1, [
      [0, 499, 0.7], [500, 599, 1.0], [600, 699, 5.7], [700, 799, 10.3], [800, 899, 15.0], [900, 949, 19.7],
      [950, 1000, 19.7, true],
    ], { notes: 'Linear scale anchored 350K at 500-599 to 5.25M at 800-899 (+1.633M per band). 950+ negotiable.' }),

    js300: mk('JS-300 power plant', 'power plant', 1, [
      [0, 499, 0.7], [500, 599, 1.0], [600, 699, 1.5], [700, 799, 2.3], [800, 899, 3.4], [900, 949, 4.6], [950, 1000, 5.6],
    ], { thin: true }),
    js400: mk('JS-400 power plant', 'power plant', 1, [
      [0, 499, 0.7], [500, 599, 1.0], [600, 699, 2.0], [700, 799, 4.0], [800, 899, 8.0], [900, 949, 13.5], [950, 1000, 19.0],
    ], { thin: true }),
    js500: mk('JS-500 power plant', 'power plant', 1, [
      [0, 499, 0.7], [500, 599, 1.0], [600, 699, 2.0], [700, 799, 4.0], [800, 899, 8.0], [900, 949, 13.5], [950, 1000, 19.0],
    ], { thin: true }),

    fr66: mk('FR-66 shield', 'shield', 1, [
      [0, 499, 0.7], [500, 599, 1.0], [600, 699, 2.3], [700, 799, 5.3], [800, 899, 12.2], [900, 949, 22.7], [950, 1000, 34.5],
    ], { thin: true }),
    fr76: mk('FR-76 shield', 'shield', 1, [
      [0, 499, 0.7], [500, 599, 1.0], [600, 699, 1.6], [700, 799, 2.6], [800, 899, 4.1], [900, 949, 5.8], [950, 1000, 7.4],
    ], { thin: true }),
    fr86: mk('FR-86 shield', 'shield', 1, [
      [0, 499, 0.7], [500, 599, 1.0], [600, 699, 1.6], [700, 799, 2.4], [800, 899, 3.7], [900, 949, 5.2], [950, 1000, 6.4],
    ], { thin: true }),

    defiance: mk('Defiance Tactical armor set', 'armor piece', 1, [
      [0, 499, 0.7], [500, 599, 1.0], [600, 699, 1.7], [700, 799, 2.9], [800, 899, 5.0], [900, 949, 8.0], [950, 999, 15.0],
      [1000, 1000, 15.0, true],
    ], { thin: true, notes: 'Weak data. 1000Q is negotiable (asks run to 50M). 0-499 factor is a placeholder.' }),

    // Power-pip priced items: bands are pip counts, not quality.
    quadracell_mt: mk('QuadraCell MT (by pips)', 'QuadraCell', 0, [
      [0, 0, 1.0, false, 'base'], [1, 1, 0.9, false, '+1 pip'], [2, 2, 1.12, false, '+2 pips'], [4, 4, 8.0, false, '+4 pips'],
    ], { kind: 'pips', thin: true, notes: 'Priced by extra power pips, not quality. Base = 5.0M (600Q). Very thin and noisy.' }),
    quadracell_mx: mk('QuadraCell MX (by pips)', 'QuadraCell', 0, [
      [1, 1, 1.0, false, '+1 pip'], [4, 4, 3.0, false, '+4 pips'], [5, 5, 5.6, false, '+5 pips'],
    ], { kind: 'pips', thin: true, notes: 'Priced by extra power pips. Base = 8.0M at +1 pip. A 950Q example asked 48M. Very thin.' }),
  };

  // Item presets: base = suggested list price at 500-599 (edit freely). itemId is the UEX item id.
  const items = [
    { key: 'novian', name: 'Novian Crossbow', itemId: 5819, table: 'crossbow', base: 850000 },
    { key: 'nighthunter', name: 'Nighthunter Crossbow', itemId: 6842, table: 'crossbow', base: 850000 },
    { key: 'wildshot', name: 'Wildshot Crossbow', itemId: 6867, table: 'crossbow', base: 850000 },
    { key: 'ghostmaker', name: 'Ghostmaker Crossbow', itemId: 6880, table: 'crossbow', base: 850000 },
    { key: 'ndb30', name: 'NDB-30 Repeater', itemId: 47, table: 'ndb30', base: 350000 },
    { key: 'js300', name: 'JS-300 Power Plant', itemId: 1774, table: 'js300', base: 1500000 },
    { key: 'js400', name: 'JS-400 Power Plant', itemId: 1775, table: 'js400', base: 1650000 },
    { key: 'js500', name: 'JS-500 Power Plant', itemId: 1770, table: 'js500', base: 1900000 },
    { key: 'fr66', name: 'FR-66 Shield', itemId: 1748, table: 'fr66', base: 450000 },
    { key: 'fr76', name: 'FR-76 Shield', itemId: 1750, table: 'fr76', base: 1600000 },
    { key: 'fr86', name: 'FR-86 Shield', itemId: 158, table: 'fr86', base: 5250000 },
    { key: 'defiance', name: 'Defiance Tactical Set', itemId: 8037, table: 'defiance', base: 1000000 },
    { key: 'qcmt', name: 'QuadraCell MT', itemId: 1772, table: 'quadracell_mt', base: 5000000 },
    { key: 'qcmx', name: 'QuadraCell MX', itemId: 1773, table: 'quadracell_mx', base: 8000000 },
  ];

  const enums = {
    operation: ['sell', 'buy', 'rent', 'trade'],
    type: ['item', 'service', 'contract'],
    currency: ['UEC', 'WIF', 'MGS'],
    language: ['en_US', 'fr_FR', 'de_DE', 'es_ES', 'it_IT', 'pt_BR', 'ru_RU', 'zh_CN', 'ja_JP', 'ko_KR'],
    source: ['crafted', 'looted', 'pledged', 'purchased_in_game', 'pirated', 'gifted'],
    availability: ['immediate', 'ready_pickup', 'on_demand', 'pre_order', 'work_order', 'reserve_only', 'scheduled', 'in_progress', 'negotiable'],
    hours_expiration: [1, 2, 3, 5, 12, 24, 48, 72, 120, 168, 336, 720],
  };

  return { tables, items, enums };
});
