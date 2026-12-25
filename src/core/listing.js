/* Listing model: defaults, validation, and conversion to the UEX marketplace_advertise payload. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./pricing'), require('./presets'), require('./crafting'));
  else { root.UEX = root.UEX || {}; root.UEX.listing = factory(root.UEX.pricing, root.UEX.presets, root.UEX.crafting); }
})(typeof self !== 'undefined' ? self : this, function (pricing, presets, crafting) {
  'use strict';
  // Rounding of computed band prices for new listings (Amr, 2026-11-30: 50,000; was 10,000). Listings keep their own l.priceStep.
  const DEFAULT_PRICE_STEP = 50000;
  // Default line under the band prices; listings still carrying the multiplier-era text are switched in normalize.
  const DEFAULT_FOOTER = 'Prices are based on current UEX marketplace trends.';
  const OLD_FOOTER = 'Multipliers are based on current UEX marketplace trends.';

  const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

  /** Pricing a listing starts with when it is created by hand or in the wizard (Amr 2026-12-11): Market fit, Match
   *  market prices. `autoMatch` makes the Pricing card look UEX up once and apply the market prices; it is dropped
   *  after that (or when no data comes back, which falls back to the old default). Never set on load or import. */
  function newPricing() { return { method: 'market', marketMode: 'match', autoMatch: true }; }

  function newListing(over) {
    return Object.assign({
      id: 'L' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      lowOffSet: 1,              // tables start at 500-599 from the start; normalize won't strip bands added later
      label: '',                 // local nickname
      presetKey: '',
      id_category: null, id_item: null, id_star_system: null, id_terminal: null,
      operation: 'sell', type: 'item', unit: 'unit', currency: 'UEC', language: 'en_US',
      price: null,               // list price at the reference band
      priceStep: DEFAULT_PRICE_STEP, // rounding step for computed prices
      title: '', titleQuality: true,   // append "Q500-599" to title (API has no quality field)
      source: 'crafted', availability: 'immediate', in_stock: 1, durability: null,
      hours_expiration: 720, location: '', video_url: '',
      is_hidden: 0, is_tv_allowed: 0,  // public after UEX staff approval (user's choice); tick hidden per listing
      tableKey: '', table: null,       // custom/edited table object (copy)
      autoDescription: true, descriptionFooter: DEFAULT_FOOTER,
      descriptionExtra: '', descriptionManual: '',
      craft: null,               // crafting blueprint snapshot (core/crafting.js): stat bonuses on each band's line
      valuation: null,           // weighted pricing of crafted items (core/valuation.js): { baseTable, weights, materials, multiplier, uexPrice, manual, rule }
      compareItem: undefined,    // part name for the Battlestations compare link ('' = none; undefined = not decided yet)
      images: [],               // gallery; images[0] is the cover, the only one the API accepts
      assetFolder: '',           // folder under the assets root holding this listing's images
      composer: null,            // template composition (see core/compose.js), created on first use
      // posting history (local)
      posted: [],                // [{id_listing,url,date,production,price}]
    }, over || {});
  }

  /** Upgrades listings saved before the gallery existed (single imagePath). Mutates and returns l. */
  /** Craftable items (a blueprint attached) are listed as crafted and made on demand (Amr, 2026-11-30). Called when
   *  a blueprint is attached (editor picker, wizard, Add stat bonuses, anything that creates listings) and once on
   *  load for listings that already had one. Returns l. */
  function craftDefaults(l) {
    if (!l || !l.craft) return l;
    l.source = 'crafted'; l.availability = 'on_demand';
    // Made to order, so the quantity is 99 (Amr, 2026-12-09); 0 (marked out of stock) is a deliberate choice and kept.
    const n = l.in_stock == null || l.in_stock === '' ? null : Number(l.in_stock);
    if (n == null || (n > 0 && n < CRAFT_STOCK)) l.in_stock = CRAFT_STOCK;
    return l;
  }
  const CRAFT_STOCK = 99;

  function normalize(l) {
    if (!Array.isArray(l.images)) l.images = l.imagePath ? [l.imagePath] : [];
    delete l.imagePath;
    if (l.assetFolder == null) l.assetFolder = '';
    if (l.composer === undefined) l.composer = null;
    if (l.craft === undefined) l.craft = null;
    if (l.valuation === undefined) l.valuation = null;
    if (!Array.isArray(l.imageCredits)) l.imageCredits = [];
    if (l.descriptionFooter === OLD_FOOTER) l.descriptionFooter = DEFAULT_FOOTER;
    if (l.craft && !l.craftDefaultsSet) { craftDefaults(l); l.craftDefaultsSet = 1; } // once: later choices stick
    // once (v1.9.33): craftable listings saved with a quantity under 99 get 99. Live ones are left alone: their stock
    // is on UEX and changes only through Stock / Bulk edit (no repost), so the local value keeps matching UEX.
    if (l.craft && !l.stockDefaultsSet && !isLive(l)) {
      const n = l.in_stock == null || l.in_stock === '' ? null : Number(l.in_stock);
      if (n == null || (n > 0 && n < CRAFT_STOCK)) l.in_stock = CRAFT_STOCK;
      l.stockDefaultsSet = 1;
    }
    // once: armor listings made before v1.9.11 switch from 'unit' to 'set' (Amr sells armor only as full sets)
    if (!l.unitDefaultsSet) { applyDefaultUnit(l); l.unitDefaultsSet = 1; }
    // 0-499 off on existing listings too, once (Amr 2026-12-10, live ones included: they show as changed until replaced)
    if (!l.lowOffSet) {
      if (l.table) l.table = pricing.dropLow(l.table);
      if (l.valuation && l.valuation.baseTable) l.valuation.baseTable = pricing.dropLow(l.valuation.baseTable);
      l.lowOffSet = 1;
    }
    // Listings imported before importDefaults 2 were set to repost their posted text verbatim; give them the same
    // defaults as listings made in the app (quality suffix + generated description). Runs once per listing.
    if ((l.posted || []).some(function (p) { return p.imported; }) && l.importDefaults !== 2) {
      l.titleQuality = true; l.autoDescription = true;
      l.title = stripQualitySuffix(l.title); l.label = stripQualitySuffix(l.label) || l.label;
      l.importDefaults = 2;
    }
    // UEX's create response gives id_listing as a string, its listing search as a number: store numbers only
    (l.posted || []).forEach(function (p) { if (p.id_listing != null && p.id_listing !== '') p.id_listing = Number(p.id_listing); });
    return l;
  }

  /** When a post made at `now` expires on UEX (hours_expiration, default 720 h), as epoch ms. */
  function expiresAt(l, now) { return (now || Date.now()) + (Number(l.hours_expiration) || 720) * 3600000; }

  /** Live = has a production post that has not expired (posts recorded before expiry tracking count as live).
   *  Live listings show under "Live posts" instead of "Listings". */
  function isLive(l, now) {
    const t = now || Date.now();
    return (l.posted || []).some(function (p) { return p.production && !(p.expires && t > p.expires); });
  }

  // ---- backfill from UEX: rows from GET /marketplace_listings?username=<me> (active, public listings only)
  const LISTING_URL = 'https://uexcorp.space/marketplace/item/info/';
  /** UEX marketplace filtered to everyone's WTB (buy) listings for one item (Amr 2026-12-04). The page's own filter
   *  fields (operation, id_item, type) work as query parameters; checked on the site for NDB-30 (47). */
  function wtbUrl(idItem) { return 'https://uexcorp.space/marketplace/home/?type=item&operation=buy&id_item=' + encodeURIComponent(Number(idItem)); }

  function remoteEntry(r) {
    return {
      id_listing: Number(r.id), slug: r.slug || '', url: r.slug ? LISTING_URL + r.slug + '/' : '',
      date: r.date_added ? new Date(r.date_added * 1000).toISOString() : new Date().toISOString(),
      production: true, price: r.price != null ? Number(r.price) : null,
      expires: r.date_expiration ? r.date_expiration * 1000 : null, imported: true, sig: postSig(r.title, r.description, r.price),
    };
  }

  // ---- what is live: each posted[] entry keeps `sig`, a fingerprint of the title, description and price it went up
  // with, so "Replace on UEX" in bulk can tell which live listings have changed here since. Entries recorded before
  // signatures existed have none until "Sync from UEX" reads the live text back.

  /** FNV-1a of title, description and price. Whitespace and the HTML entities UEX may send back are normalised, so
   *  text read from UEX matches what was posted. */
  function postSig(title, description, price) {
    const norm = function (s) {
      return String(s || '').replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>')
        .replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
    };
    const s = norm(title) + '\u0000' + norm(description) + '\u0000' + (price == null || price === '' ? '' : Number(price));
    let h = 0x811c9dc5;
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
    return h.toString(16);
  }

  /** Signature of the listing as it would be posted now (opts.storeFooter as for buildDescription). */
  function currentSig(l, opts) { return postSig(buildTitle(l), buildDescription(l, opts), l.price); }

  /** The posted[] entry for a post just made from l. created = { id_listing, url }; o = { production, storeFooter }. */
  function postEntry(l, created, o) {
    return { id_listing: Number(created.id_listing), url: created.url, date: new Date().toISOString(), production: !!o.production,
      price: l.price, expires: expiresAt(l), sig: currentSig(l, o) };
  }

  /** 'changed' or 'same' against what entry p went live with, 'unknown' when p has no signature. */
  function liveState(l, p, opts) { return !p || !p.sig ? 'unknown' : p.sig === currentSig(l, opts) ? 'same' : 'changed'; }

  /** photos is documented as "urls in array": accept a real array, a JSON string, or a comma list. https only. */
  function remotePhotos(r) {
    let p = r.photos;
    if (typeof p === 'string') { try { p = JSON.parse(p); } catch (e) { p = p.split(','); } }
    return (Array.isArray(p) ? p : []).map(function (u) { return String(u).trim(); }).filter(function (u) { return /^https:\/\//.test(u); });
  }

  /** A local listing from a live UEX one. Like listings made in the app it gets the quality suffix and a description
   *  generated from its multiplier table (the posted text is kept in descriptionManual and used while there is no
   *  table). A suffix already in the posted title is stripped so it is not added twice. */
  function fromRemote(r) {
    const num = function (v) { return v == null || v === '' ? null : Number(v); };
    const l = newListing({
      label: stripQualitySuffix(r.title) || ('UEX #' + r.id), title: stripQualitySuffix(r.title), titleQuality: true,
      id_category: num(r.id_category), id_item: num(r.id_item) || null, id_star_system: num(r.id_star_system) || null, id_terminal: num(r.id_terminal) || null,
      operation: r.operation || 'sell', type: r.type || 'item', unit: r.unit || 'unit', currency: r.currency || 'UEC', language: r.language || 'en_US',
      price: num(r.price), source: r.source || 'crafted', availability: r.availability || 'immediate',
      in_stock: r.in_stock != null ? Number(r.in_stock) : 1, durability: num(r.durability),
      hours_expiration: Number(r.hours_expiration) || 720, location: r.location || '', video_url: r.video_url || '',
      autoDescription: true, descriptionManual: r.description || '', is_hidden: 0, importDefaults: 2,
    });
    const preset = l.id_item && presets.items.find(function (i) { return i.itemId === l.id_item; });
    if (preset) { l.presetKey = preset.key; l.tableKey = preset.table; l.table = pricing.dropLow(presets.tables[preset.table]); }
    l.posted = [remoteEntry(r)];
    return l;
  }

  /** Matches rows to local listings by UEX id. Known ones get their entry refreshed (price, expiry);
   *  unknown ones become new local listings. A price changed on UEX itself is copied to the post entry and, when that
   *  post is the listing's current live one, to the listing's list price too (and weighted pricing's UEX price, which
   *  would otherwise re-derive the old one). A price edited here but not reposted yet stays (UEX still has the price the
   *  post went up with). Returns { created: [listing], updated: n, repriced: [listing] }. */
  function mergeRemote(listings, rows) {
    const created = [], repriced = []; let updated = 0;
    rows.forEach(function (r) {
      const id = Number(r.id);
      const owner = listings.find(function (l) { return (l.posted || []).some(function (p) { return Number(p.id_listing) === id; }); });
      if (!owner) { created.push(fromRemote(r)); return; }
      const p = owner.posted.find(function (x) { return Number(x.id_listing) === id; });
      const price = r.price != null && r.price !== '' && Number(r.price) >= 0 ? Number(r.price) : null;
      Object.assign(p, { production: true, expires: r.date_expiration ? r.date_expiration * 1000 : p.expires, sig: postSig(r.title, r.description, r.price) });
      if (price != null) {
        const before = p.price == null || p.price === '' ? null : Number(p.price); // what this post last had on UEX
        p.price = price;
        const current = owner.posted.filter(function (x) { return x.production; })[0] === p;
        if (current && before !== price && Number(owner.price) !== price) {
          owner.price = price;
          if (owner.valuation) owner.valuation.uexPrice = price / (owner.valuation.multiplier || 1);
          repriced.push(owner);
        }
      }
      if (r.slug && !p.url) { p.slug = r.slug; p.url = LISTING_URL + r.slug + '/'; }
      updated++;
    });
    return { created: created, updated: updated, repriced: repriced };
  }

  /** Repairs duplicates where one UEX post is tracked by two local listings (a Sync before ids were compared as numbers
   *  re-imported posts made from the app). The listing made in the app keeps the post (and gains its expiry/URL);
   *  the imported copy loses it and is removed if that was all it had. Returns the removed listings. */
  function dedupePosts(listings) {
    const removed = [];
    const isImportedOnly = function (l) { return (l.posted || []).length > 0 && l.posted.every(function (p) { return p.imported; }); };
    listings.slice().forEach(function (dup) {
      if (!isImportedOnly(dup)) return;
      dup.posted = dup.posted.filter(function (p) {
        const keeper = listings.find(function (l) {
          return l !== dup && (l.posted || []).some(function (q) { return !q.imported && Number(q.id_listing) === Number(p.id_listing) && q.production === p.production; });
        });
        if (!keeper) return true;
        const q = keeper.posted.find(function (x) { return Number(x.id_listing) === Number(p.id_listing); });
        if (!q.expires && p.expires) q.expires = p.expires;
        return false;
      });
      if (!dup.posted.length) { listings.splice(listings.indexOf(dup), 1); removed.push(dup); }
    });
    return removed;
  }

  function coverImage(l) { return (l.images && l.images[0]) || l.imagePath || ''; }

  /** Lower-case, digits and dashes: safe as a single path segment. */
  function slug(s) { return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60); }

  /** Suggested asset folder name, made unique against `taken`. */
  function assetFolderName(l, taken) {
    const base = slug(l.presetKey || l.label || l.title) || 'listing';
    const used = taken || [];
    let name = base, i = 2;
    while (used.indexOf(name) >= 0) name = base + '-' + i++;
    return name;
  }

  /** Title rule from the API docs: max 140, alphanumeric and dashes. We keep letters, digits, spaces and dashes. */
  function sanitizeTitle(s) {
    return String(s || '').replace(/[^A-Za-z0-9 \-]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 140);
  }

  function effectiveTable(l) {
    if (l.table) return l.table;
    return l.tableKey && presets.tables[l.tableKey] ? presets.tables[l.tableKey] : null;
  }

  // " - Q500-599 price - band prices in description" as appended by buildTitle (any band label; "multipliers in
  // description" before v1.9.4), and since the band names " - Uncommon Q600-699 price - …" / " - Tier C Q600-699 …"
  const TITLE_TAIL = ' price - band prices in description';
  // and since v1.9.43 tiers: " - Common Q5xx price - …", " - Legendary Q90x-94x …", " - Mythic Q95x …" (sanitizeTitle drops '+')
  const QUALITY_SUFFIX = /\s*-\s*(?:[A-Za-z+]+(?: [A-Za-z+]+)?\s+)?Q[\dx+]+(?:-[\dx]+)? price - (?:multipliers|band prices) in description\s*$/i;
  /** Title without the quality suffix, e.g. for titles imported from listings this app posted. */
  function stripQualitySuffix(t) { return String(t || '').replace(QUALITY_SUFFIX, ''); }

  function buildTitle(l) {
    let t = l.title || l.label || '';
    const tbl = effectiveTable(l);
    if (l.titleQuality && tbl && tbl.kind !== 'pips') {
      t = stripQualitySuffix(t); // never twice
      const ref = tbl.bands[tbl.refBand];
      const name = ref.label ? '' : pricing.bandName(ref);
      // quality as a tier ("Q5xx"), not an exact range (Amr, 2026-12-19); "Below 5xx" reads badly after Q
      const tier = pricing.tierRange(ref), range = /^Below/.test(tier) ? pricing.bandRange(ref) : tier;
      const suffix = ' - ' + (name ? name + ' Q' + range : 'Q' + (ref.label || range)) + TITLE_TAIL;
      // keep the suffix whole within UEX's 140 characters: shorten the item text at a word boundary instead
      const room = 140 - suffix.length;
      let base = sanitizeTitle(t);
      if (base.length > room) base = base.slice(0, room + 1).replace(/\s+\S*$/, '').replace(/[\s-]+$/, '');
      t = base + suffix;
    }
    return sanitizeTitle(t);
  }

  // Appended to every listing's description (Settings > Store footer; empty turns it off).
  const STORE_FOOTER = "Check out Osiris's Arsenal Store here: https://uexcorp.space/marketplace/@osiris_x";

  // Battlestations component compare link (its /components deep link): the listed part at every band's lowest
  // quality, side by side, with the listed band as the baseline. Ship components only: the browser covers shields,
  // power plants, coolers, quantum drives, radars and utilities, not weapons or armour.
  const COMPARE_URL = 'https://battlestations.osiris-devworks.com/components';
  const COMPONENT_CATEGORY = /\b(coolers?|power ?plants?|quantum ?drives?|shields?|shield generators?|radars?|jump ?modules?)\b/i;
  // UEX names some parts "FR-76 Shield" where the game says "FR-76".
  const TYPE_SUFFIX = /\s+(shield generator|shield|power ?plant|cooler|quantum ?drive|radar|jump ?module)$/i;

  /** The name to put in a compare link for a UEX catalog item, or '' when its category is not a ship component.
   *  category = the UEX category row ({ name, section }). */
  function compareItemFor(item, category) {
    if (!item || !item.name || !category) return '';
    if (!COMPONENT_CATEGORY.test((category.section || '') + ' ' + (category.name || ''))) return '';
    return String(item.name).replace(TYPE_SUFFIX, '').trim();
  }

  /** Sets l.compareItem from the catalog ({ items, categories }) for listings that have not decided it yet, or always
   *  with force (a new item was picked). Returns true when it changed. A listing without a catalogued item is left
   *  undecided, so a later catalog sync can still fill it. */
  function fillCompareItem(l, catalog, force) {
    if (!force && l.compareItem !== undefined) return false;
    const item = l.id_item && catalog && (catalog.items || []).find(function (i) { return i.id === Number(l.id_item); });
    if (!item) { if (force && l.compareItem !== '') { l.compareItem = ''; return true; } return false; }
    const cat = (catalog.categories || []).find(function (c) { return c.id === item.id_category; });
    if (!cat) return false;
    const name = compareItemFor(item, cat);
    if (l.compareItem === name) return false;
    l.compareItem = name;
    return true;
  }

  /** The listing's compare link ('' without l.compareItem or a quality table). */
  function compareUrl(l) {
    const name = l && l.compareItem ? String(l.compareItem).trim() : '';
    const tbl = name ? effectiveTable(l) : null;
    if (!tbl || tbl.kind === 'pips' || !tbl.bands || !tbl.bands.length) return '';
    const q = [];
    tbl.bands.forEach(function (b) {
      const v = Math.max(0, Math.min(1000, Math.round(Number(b.min))));
      // below 500 is not worth comparing (Amr, 2026-11-30): the link starts at the 500 band
      if (isFinite(v) && v >= 500 && q.indexOf(v) < 0 && q.length < 11) q.push(v);
    });
    const ref = tbl.bands[tbl.refBand != null ? tbl.refBand : 0];
    return COMPARE_URL + '?item=' + encodeURIComponent(name) + '&q=' + q.join(',') + (ref ? '&base=' + Math.round(ref.min) : '');
  }

  const COMPARE_TEXT = "Compare this part's stats at every quality band: ";

  const CRAFT_NOTE = 'Stats: change from base across the band, with the materials for them at that quality.';

  /** The listing's own text: generated from its table, or written by hand (imported listings keep the posted text). */
  function baseDescription(l) {
    if (!l.autoDescription) return l.descriptionManual || '';
    const tbl = effectiveTable(l);
    if (!tbl) return l.descriptionManual || '';
    const craft = l.craft && l.craft.effects && l.craft.effects.length ? l.craft : null;
    const link = compareUrl(l);
    // The tier applies to the primary bonuses; secondary ones are 500+ for free (Amr 2026-12-25). The weighted-average
    // rule would promise buyers otherwise, so it only stays when every stat is primary.
    const main = craft ? crafting.primaryStats(craft) : [];
    const secondary = craft ? crafting.secondaryStats(craft) : [];
    return pricing.buildDescription(tbl, { tiers: true, itemNoun: tbl.itemNoun, footer: l.descriptionFooter, extra: l.descriptionExtra,
      price: Number(l.price) > 0 ? Number(l.price) : 0, step: l.priceStep == null ? DEFAULT_PRICE_STEP : l.priceStep, currency: 'aUEC',
      bandStats: craft ? function (b) { return crafting.bandLines(craft, b, { list: true, only: main }); } : null, bandNote: CRAFT_NOTE,
      rule: secondary.length ? crafting.secondaryNote(secondary, crafting.upcharges(l.upcharge)) : craft && l.valuation && l.valuation.rule ? l.valuation.rule : '',
      link: link ? COMPARE_TEXT + link : '' });
  }

  /** Description as posted: the listing's text plus the store footer (opts.storeFooter overrides the default; ''
   *  disables it). Never added twice, e.g. for imported listings whose posted text already ends with it. */
  /** Credit drawn into images fetched from the Star Citizen Wiki (Amr: attribution inside the image). l.imageCredits:
   *  [{ path, file, descUrl, license, artist }], recorded by "Fetch from starcitizen.tools". '' when there are none. */
  function creditText(l) {
    const c = (l && l.imageCredits) || [];
    if (!c.length) return '';
    const who = [];
    c.forEach(function (x) { const w = x.artist || x.license; if (w && who.indexOf(w) < 0) who.push(w); });
    return 'Image: starcitizen.tools' + (who.length ? ' / ' + who.join(', ') : '');
  }

  function buildDescription(l, opts) {
    const base = baseDescription(l);
    const footer = opts && opts.storeFooter != null ? String(opts.storeFooter).trim() : STORE_FOOTER;
    if (!footer || base.indexOf(footer) >= 0) return base;
    return base ? base.replace(/\s+$/, '') + '\n\n' + footer : footer;
  }

  /** Returns { errors:[], warnings:[] } */
  function validate(l, opts) {
    opts = opts || {};
    const errors = [], warnings = [];
    if (!l.id_category) errors.push('Category is required.');
    if (l.type === 'item' && !l.id_item) warnings.push('No item selected (id_item is optional but strongly recommended for item listings).');
    if (!presets.enums.operation.includes(l.operation)) errors.push('Invalid operation.');
    if (!presets.enums.type.includes(l.type)) errors.push('Invalid type.');
    if (!presets.enums.currency.includes(l.currency)) errors.push('Invalid currency.');
    if (!presets.enums.language.includes(l.language)) errors.push('Invalid language.');
    if (!l.unit) errors.push('Unit is required.');
    if (l.source && !presets.enums.source.includes(l.source)) errors.push('Invalid source.');
    if (l.availability && !presets.enums.availability.includes(l.availability)) errors.push('Invalid availability.');
    if (l.hours_expiration && !presets.enums.hours_expiration.includes(Number(l.hours_expiration))) errors.push('Expiration must be one of ' + presets.enums.hours_expiration.join(', ') + ' hours.');
    if (l.durability != null && l.durability !== '' && (l.durability < 0 || l.durability > 100)) errors.push('Durability must be 0-100.');
    if (l.price != null && l.price !== '' && !(Number(l.price) >= 0)) errors.push('Price must be a number.');
    if (l.price == null || l.price === '') warnings.push('No price set (listing will be posted without a price).');
    const title = buildTitle(l);
    if (!title) warnings.push('Title is empty.');
    // What the user sees in the description box is what is checked: the store footer counts as a description.
    const desc = buildDescription(l, opts);
    if (!desc) errors.push('Description is required.');
    else if (!baseDescription(l)) {
      warnings.push('The description is only the store footer: ' + (!effectiveTable(l) ? 'this listing has no multiplier table'
        : 'generating the description from the table is turned off') + ', so buyers get no pricing text. Add a table or write a description if you want one.');
    }
    if (desc.length > 65535) errors.push('Description exceeds 65,535 characters.');
    if (opts.imageBytes != null && opts.imageBytes > MAX_IMAGE_BYTES) errors.push('Image exceeds 10 MB.');
    const imgs = l.images || (l.imagePath ? [l.imagePath] : []);
    if (imgs[0] && !/\.(jpe?g|png)$/i.test(imgs[0])) errors.push('Cover image must be JPG or PNG.');
    if (imgs.length > 1) warnings.push('Only the cover image goes through the UEX API. Add the other ' + (imgs.length - 1) + ' on the UEX website after posting.');
    if (l.tableKey || l.table) {
      const tbl = effectiveTable(l);
      if (tbl && tbl.thin) warnings.push('This pricing table is based on thin data (few listings). Review the multipliers.');
    }
    warnings.push('The UEX API has no quality field: the quality band is conveyed in the title and description only.');
    return { errors, warnings };
  }

  /** Payload for POST /marketplace_advertise. imageBase64 is passed separately (read by the main process). */
  function buildPayload(l, o) {
    o = o || {};
    const p = {
      id_category: Number(l.id_category),
      operation: l.operation, language: l.language, type: l.type, unit: l.unit, currency: l.currency,
      description: buildDescription(l, o),
      is_production: o.production ? 1 : 0,
    };
    const set = function (k, v) { if (v !== null && v !== undefined && v !== '') p[k] = v; };
    set('id_item', l.id_item ? Number(l.id_item) : null);
    set('id_star_system', l.id_star_system ? Number(l.id_star_system) : null);
    set('id_terminal', l.id_terminal ? Number(l.id_terminal) : null);
    set('price', l.price != null && l.price !== '' ? Number(l.price) : null);
    set('location', l.location);
    set('title', buildTitle(l));
    set('source', l.source);
    set('in_stock', l.in_stock != null && l.in_stock !== '' ? Number(l.in_stock) : null);
    set('availability', l.availability);
    set('durability', l.durability != null && l.durability !== '' ? Number(l.durability) : null);
    set('hours_expiration', l.hours_expiration ? Number(l.hours_expiration) : null);
    set('video_url', l.video_url);
    p.is_hidden = l.is_hidden ? 1 : 0;
    p.is_tv_allowed = l.is_tv_allowed ? 1 : 0;
    if (o.imageBase64) p.image_data = o.imageBase64;
    return p;
  }

  /** Redacted copy for logs/preview (never print the image blob or secrets). */
  function redact(payload) {
    const c = Object.assign({}, payload);
    if (c.image_data) c.image_data = '<base64 image, ' + Math.round(c.image_data.length * 0.75 / 1024) + ' KB>';
    return c;
  }

  /** Item search for the wizard. Every word of the query must appear in the name (any order, quotes ignored). With
   *  no hit, trailing words are dropped until something matches: UEX has no item for skins such as the Skarnov
   *  "Raider Camo" (sellers attach those to the base Skarnov Rifle, id 8323), so "skarnov raider camo" offers the
   *  Skarnov items and `dropped` ("raider camo", as typed) can go into the title (Amr, 2026-11-30).
   *  Returns { hits, dropped } (dropped '' for an exact match). */
  /** UEX item categories in the Armor section (Arms, Backpacks, Helmets, Legs, Torso, Full Set). Amr sells armor only
   *  as full sets (2026-11-30), so picking an armor item sets the unit to 'set' (other sellers use 'unit' or 'set').
   *  Only a listing still on the default 'unit' changes; a unit typed by hand stays. */
  const ARMOR_CATEGORIES = [1, 2, 3, 4, 5, 7];
  function applyDefaultUnit(l) {
    if (!l) return l;
    const armor = ARMOR_CATEGORIES.indexOf(Number(l.id_category)) >= 0;
    if (armor && (!l.unit || l.unit === 'unit')) l.unit = 'set';
    else if (!armor && l.unit === 'set' && l.unitAuto) l.unit = 'unit';
    l.unitAuto = armor && l.unit === 'set' ? 1 : 0;
    return l;
  }

  function searchItems(items, query, limit) {
    const words = String(query || '').replace(/["\u201c\u201d]/g, ' ').trim().split(/\s+/).filter(Boolean);
    const norm = function (t) { return t.toLowerCase().replace(/["\u201c\u201d]/g, ''); };
    for (let n = words.length; n >= 1; n--) {
      const ws = words.slice(0, n).map(norm);
      if (ws.join(' ').length < 2) break;
      const hits = (items || []).filter(function (i) { const nm = norm(i.name || ''); return ws.every(function (w) { return nm.indexOf(w) >= 0; }); });
      if (hits.length) return { hits: hits.slice(0, limit || 40), dropped: words.slice(n).join(' ') };
    }
    return { hits: [], dropped: '' };
  }

  return { newPricing, wtbUrl, ARMOR_CATEGORIES, applyDefaultUnit, searchItems, MAX_IMAGE_BYTES, DEFAULT_PRICE_STEP, DEFAULT_FOOTER, STORE_FOOTER, craftDefaults, creditText, COMPARE_URL, compareItemFor, fillCompareItem, compareUrl, newListing, normalize, expiresAt, isLive, postSig, currentSig, postEntry, liveState, fromRemote, remotePhotos, mergeRemote, dedupePosts, coverImage, slug, assetFolderName, sanitizeTitle, stripQualitySuffix, effectiveTable, buildTitle, buildDescription, validate, buildPayload, redact };
});
