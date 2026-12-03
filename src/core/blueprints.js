/* Owned crafting blueprints from Smart Citizen, and which of them have no listing yet.
 * UMD: Node and renderer (needs listing.js loaded first).
 *
 * Smart Citizen (the sibling desktop app) keeps the player's owned blueprints as a JSON list of display names
 * (registry value `owned_items`, filled by its Game.log scan). Its LIVE cache holds `crafting_index.json`
 * (every blueprint: key `bp_craft_<item>`, name, crude category) and the localization `base.ini`, whose item
 * descriptions start with a header like `Item Type: Power Plant\nManufacturer: …\nSize: 1\nGrade: A\nClass: Military`
 * (a literal backslash-n separator). Ship components carry a grade there; weapons and armour mostly do not.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./listing'));
  else { root.UEX = root.UEX || {}; root.UEX.blueprints = factory(root.UEX.listing); }
})(typeof self !== 'undefined' ? self : this, function (L) {
  'use strict';

  /** Loc or blueprint key reduced to the item part: item_Desc_RADR_CHCO_S02_BroadSpec / bp_craft_radr_chco_s02_broadspec -> radr_chco_s02_broadspec. */
  function normKey(k) {
    return String(k || '').toLowerCase().replace(/^(item_desc|item_name|bp_craft_)/, '').replace(/^_+/, '').replace(/_scitem$/, '');
  }

  const FACTS = { 'item type': 'type', manufacturer: 'manufacturer', size: 'size', grade: 'grade', class: 'cls' };
  /** The header facts of an item description (stops at the first blank line). */
  function parseFacts(desc) {
    const out = {};
    const lines = String(desc || '').split(/\\n|\n/);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim();
      if (!line) { if (Object.keys(out).length) break; continue; }
      const m = /^([A-Za-z ]+):\s*(.*)$/.exec(line);
      if (!m) { if (Object.keys(out).length) break; continue; }
      const f = FACTS[m[1].trim().toLowerCase()];
      if (f && out[f] == null) out[f] = m[2].trim();
    }
    if (out.grade != null) { const g = /^[A-D]$/i.exec(out.grade); if (g) out.grade = g[0].toUpperCase(); else delete out.grade; }
    if (out.size != null) out.size = out.size.replace(/^S(?=\d)/i, '');
    return out;
  }

  /** Index of item facts from one or more .ini texts: { byKey: {normKey: facts}, byName: {lower name: [normKey]} }. Later texts win. */
  function descIndex(texts) {
    const byKey = {}, byName = {};
    (texts || []).forEach(function (text) {
      String(text || '').split(/\r?\n/).forEach(function (line) {
        const eq = line.indexOf('=');
        if (eq < 1) return;
        const k = line.slice(0, eq).replace(/^﻿/, ''), lk = k.toLowerCase();
        if (lk.startsWith('item_desc')) {
          const f = parseFacts(line.slice(eq + 1));
          if (Object.keys(f).length) byKey[normKey(k)] = f;
        } else if (lk.startsWith('item_name')) {
          const n = line.slice(eq + 1).trim().toLowerCase();
          if (!n) return;
          (byName[n] = byName[n] || []).push(normKey(k));
        }
      });
    });
    return { byKey: byKey, byName: byName };
  }

  // crafting_index.json's category ("c") is the record's folder name; these read better.
  const CATEGORY = {
    Heavy: 'Heavy armour', Medium: 'Medium armour', Light: 'Light armour', Flightsuit: 'Flight suit', Undersuit: 'Undersuit',
    Size1: 'Quantum drive', Size2: 'Quantum drive', Size3: 'Quantum drive', Size4: 'Quantum drive',
    'Power Plants': 'Power plant', Coolers: 'Cooler', Shields: 'Shield generator', Radars: 'Radar',
    Mininglaser: 'Mining laser', vehiclegear: 'Vehicle gear', 'Refuel Nozzles': 'Refuel nozzle', Missionitems: 'Mission item',
    Ballistic: 'Magazine', Laser: 'Battery', Electron: 'Battery', Plasma: 'Battery',
    Lmg: 'LMG', Smg: 'SMG', Sniper: 'Sniper rifle', Scatter: 'Scattergun', Medic: 'Medical', Tractorbeam: 'Tractor beam',
    Massdriver: 'Mass driver', Racer: 'Racing suit',
  };
  const typeOf = function (c) { return c ? (CATEGORY[c] || c) : ''; };

  /** Ship components: the items that carry an A-D grade. */
  const COMPONENT = /^(Power plant|Cooler|Shield generator|Radar|Quantum drive)$/i;

  /**
   * One row per owned blueprint name: { name, blueprint, category, type, size, grade, cls, manufacturer, component }.
   * Facts come from the blueprint key's description, else from a description whose item name matches.
   */
  function rows(owned, blueprints, idx) {
    idx = idx || { byKey: {}, byName: {} };
    const byName = {};
    (blueprints || []).forEach(function (b) { if (b && b.n) byName[b.n.toLowerCase()] = byName[b.n.toLowerCase()] || b; });
    const seen = {};
    return (owned || []).filter(function (n) {
      const k = String(n || '').trim().toLowerCase();
      if (!k || seen[k]) return false;
      return (seen[k] = true);
    }).map(function (n) {
      const name = String(n).trim(), b = byName[name.toLowerCase()];
      let f = b && idx.byKey[normKey(b.k)];
      if (!f) {
        const keys = idx.byName[name.toLowerCase()] || [];
        for (let i = 0; i < keys.length && !f; i++) f = idx.byKey[keys[i]];
      }
      f = f || {};
      const type = typeOf(b && b.c) || f.type || '';
      return { name: name, blueprint: b ? b.k : '', category: b ? b.c : '', type: type, size: f.size || '', grade: f.grade || '',
        cls: f.cls || '', manufacturer: f.manufacturer || '', component: COMPONENT.test(type) || COMPONENT.test(f.type || '') };
    }).sort(function (a, b) { return a.name.localeCompare(b.name); });
  }

  const key = function (t) { return String(t || '').toLowerCase().replace(/[^a-z0-9]/g, ''); };

  /** The UEX catalog item for a blueprint name: exact (case-insensitive), else equal once punctuation is ignored. */
  function catalogItem(name, catalog) {
    const items = (catalog && catalog.items) || [], low = String(name || '').toLowerCase();
    return items.find(function (i) { return String(i.name).toLowerCase() === low; }) ||
      items.find(function (i) { return key(i.name) === key(name); }) || null;
  }

  /** Text starts with the name as a whole word: "JS-300 - Q500-599 price…" is JS-300, "JS-3000" is not. */
  function startsWithName(text, name) {
    const t = String(L.stripQualitySuffix(text || '')).trim().toLowerCase(), n = String(name || '').trim().toLowerCase();
    return !!n && t.startsWith(n) && !/[a-z0-9]/.test(t.charAt(n.length));
  }

  // Set and bundle listings ("Testudo Purgatory Camo Set", "Novian Crossbows - All Variants") cover several pieces.
  // A piece is covered when its model (first word) and every distinguishing word of its name appear in the title.
  // Piece words and fluff don't count, and a piece with no distinguishing word left ("Testudo Core", "Morozov-SH
  // Core") is never covered by a set, because the set is usually one colourway.
  const PIECE = /^(arms?|core|legs?|helmet|backpack|armou?r|flight|suit|set|camo|edition)$/;
  const words = function (t) { return String(t || '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).map(function (w) { return w.length > 3 ? w.replace(/s$/, '') : w; }); };
  function coveredBy(text, name) {
    const title = String(text || ''), t = words(title);
    let n = String(name || '');
    if (/\bvariants?\b/i.test(title)) n = n.replace(/"[^"]*"/g, ' '); // "All Variants" covers the "Nighthunter" etc. versions
    const model = words(n.trim().split(/\s+/)[0]);
    const rest = words(n.trim().split(/\s+/).slice(1).join(' ')).filter(function (w) { return !PIECE.test(w); });
    const has = function (w) { return t.indexOf(w) >= 0; };
    return model.length > 0 && rest.length > 0 && model.every(has) && rest.every(has);
  }

  /** The listing (any tab, posted or not) already selling this blueprint's item, or null. */
  function listingFor(name, listings, item) {
    const all = listings || [];
    return all.find(function (l) { return (item && l.id_item === item.id) || startsWithName(l.title, name) || startsWithName(l.label, name); }) ||
      all.find(function (l) { return coveredBy(l.title, name) || coveredBy(l.label, name); }) || null;
  }

  /** Rows with their catalog item and existing listing: [{ ...row, item, listing }]. */
  function match(list, listings, catalog) {
    return (list || []).map(function (r) {
      const item = catalogItem(r.name, catalog);
      return Object.assign({}, r, { item: item, listing: listingFor(r.name, listings, item) });
    });
  }

  return { normKey, parseFacts, descIndex, typeOf, COMPONENT, rows, catalogItem, listingFor, match };
});
