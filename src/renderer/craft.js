/* Crafting stat bonuses: picks the sc-craft.tools blueprint whose quality effects go on each band's line of a
 * listing's description (l.craft, see core/crafting.js). Used by the listing editor and the wizard. */
(function () {
  'use strict';
  const h = ui.h, CR = UEX.crafting, L = UEX.listing;

  /** What to search for: the catalog item name, else the title without its quality suffix. */
  function defaultQuery(l) {
    const it = l.id_item && S.catalog.items.find(function (i) { return i.id === l.id_item; });
    return it ? it.name : L.stripQualitySuffix(l.title || '');
  }

  function summary(l) {
    if (!l.craft) return 'No blueprint: the description lists multipliers only.';
    const s = CR.stats(l.craft);
    return 'Blueprint: ' + l.craft.name + (l.craft.version ? ' (' + l.craft.version + ')' : '') + '  ·  '
      + (s.length ? 'stats: ' + s.join(', ') : 'no quality effects, so nothing is added');
  }

  async function attach(l, id) {
    const r = await bridge.craftBlueprint({ id: id });
    if (!r.ok) { ui.toast('Could not load the blueprint: ' + r.error, 'err'); return false; }
    l.craft = r.data; L.craftDefaults(l); l.craftDefaultsSet = 1;
    return true;
  }

  /** Attaches the blueprint named exactly like the item (case-insensitive) when there is exactly one.
   *  Resolves to { attached, query, why } where `why` says why nothing was attached ('' when attached). Never toasts:
   *  callers decide what to show (the wizard stays quiet, the bulk "Add stat bonuses" lists it). */
  async function autoMatch(l) {
    const q = defaultQuery(l).trim();
    if (!q) return { attached: false, query: q, why: 'no item name to search for' };
    const r = await bridge.craftSearch({ query: q });
    if (!r.ok) return { attached: false, query: q, why: 'search failed: ' + r.error };
    const exact = r.data.filter(function (b) { return b.name.toLowerCase() === q.toLowerCase(); });
    if (exact.length !== 1) {
      return { attached: false, query: q, why: exact.length ? exact.length + ' blueprints share this name'
        : r.data.length ? 'no exact name match (' + r.data.length + ' similar)' : 'no blueprint found' };
    }
    const b = await bridge.craftBlueprint({ id: exact[0].id });
    if (!b.ok) return { attached: false, query: q, why: 'blueprint failed to load: ' + b.error };
    l.craft = b.data; L.craftDefaults(l); l.craftDefaultsSet = 1;
    return { attached: true, query: q, why: '' };
  }

  /** Blueprint search + current choice. onChange runs after l.craft changes. */
  function picker(l, onChange) {
    const status = h('div', { class: 'small muted', text: summary(l) });
    const results = h('div', { class: 'results hidden' });
    const q = h('input', { type: 'text', value: defaultQuery(l), placeholder: 'Blueprint name' });
    const removeBtn = h('button', { class: 'b sm', text: 'Remove', onclick: function () { l.craft = null; paint(); onChange(); } });
    function paint() { status.textContent = summary(l); removeBtn.disabled = !l.craft; }
    async function find() {
      results.textContent = ''; results.classList.remove('hidden');
      results.appendChild(h('div', { class: 'muted', text: 'Searching sc-craft.tools…' }));
      const r = await bridge.craftSearch({ query: q.value });
      results.textContent = '';
      if (!r.ok) { results.appendChild(h('div', { class: 'muted', text: 'Search failed: ' + r.error })); return; }
      if (!r.data.length) { results.appendChild(h('div', { class: 'muted', text: 'No blueprint matches.' })); return; }
      r.data.forEach(function (b) {
        results.appendChild(h('div', { text: b.name + (b.category ? '  ·  ' + b.category : ''), onclick: async function () {
          results.classList.add('hidden');
          if (await attach(l, b.id)) { paint(); onChange(); }
        } }));
      });
    }
    q.addEventListener('keydown', function (e) { if (e.key === 'Enter') find(); });
    paint();
    return h('div', {},
      h('div', { class: 'row' }, ui.field('Crafting blueprint (stat bonuses per band, from sc-craft.tools)', q),
        h('button', { class: 'b sm', text: 'Find blueprint', onclick: find }), removeBtn),
      results, status);
  }

  window.craftUI = { picker, autoMatch, defaultQuery };
})();
