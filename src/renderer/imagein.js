/* More ways to add images, next to every "Add image(s)…" button (Amr, 2026-11-30): paste from the clipboard (Ctrl+V),
 * drag and drop files onto the image area, and "Fetch from starcitizen.tools". Pasted and dropped files go through
 * bridge.importImages (same checks as the file picker); wiki images through bridge.wikiImageFetch, with the file's
 * licence and author returned as a credit that callers draw into the image (composer.drawCredit). */
(function () {
  'use strict';
  const h = ui.h;
  const zones = []; // { el, opts }; the paste target is the zone the pointer was last over, else the only one on screen
  let lastZone = null;

  function readFile(file) {
    return new Promise(function (resolve, reject) {
      const r = new FileReader();
      r.onload = function () { resolve({ name: (file.name || 'pasted').replace(/\.[^.]+$/, ''), dataUrl: r.result }); };
      r.onerror = function () { reject(r.error); };
      r.readAsDataURL(file);
    });
  }
  async function importFiles(z, files) {
    files = files.filter(function (f) { return /^image\//.test(f.type); });
    if (!files.length) return ui.toast('Nothing to add: paste or drop PNG, JPG or WebP images.', 'err');
    const data = await Promise.all(files.map(readFile));
    const r = await bridge.importImages({ folder: z.opts.folder(), sub: z.opts.sub, source: !!z.opts.source, files: data });
    if (!r.ok) return ui.toast(r.error, 'err');
    z.opts.onAdded(r.data, null);
    ui.toast('Added ' + r.data.length + ' image' + (r.data.length === 1 ? '' : 's') + '.', 'ok');
  }
  function liveZones() {
    for (let i = zones.length - 1; i >= 0; i--) if (!document.body.contains(zones[i].el)) zones.splice(i, 1);
    return zones;
  }

  /** Makes `el` accept dropped and pasted images. opts = { folder() -> asset folder, sub?, source?, onAdded(entries,
   *  credit) } where entries are { path, bytes, thumb } like bridge.pickImage's. */
  function zone(el, opts) {
    const z = { el: el, opts: opts };
    zones.push(z);
    el.classList.add('dropzone');
    el.title = (el.title ? el.title + ' ' : '') + 'Drop images here, or press Ctrl+V to paste one.';
    el.addEventListener('mouseenter', function () { lastZone = z; });
    el.addEventListener('dragover', function (e) { e.preventDefault(); e.stopPropagation(); el.classList.add('dragging'); lastZone = z; });
    el.addEventListener('dragleave', function (e) { if (!el.contains(e.relatedTarget)) el.classList.remove('dragging'); });
    el.addEventListener('drop', function (e) {
      e.preventDefault(); e.stopPropagation(); el.classList.remove('dragging');
      importFiles(z, Array.from((e.dataTransfer && e.dataTransfer.files) || []));
    });
    return el;
  }

  // One paste handler for the page: images go to the active zone; text pastes into inputs are left alone.
  document.addEventListener('paste', function (e) {
    const items = Array.from((e.clipboardData && e.clipboardData.items) || []).filter(function (i) { return i.kind === 'file' && /^image\//.test(i.type); });
    if (!items.length) return;
    const live = liveZones();
    const z = lastZone && live.indexOf(lastZone) >= 0 ? lastZone : live.length === 1 ? live[0] : null;
    if (!z) { if (live.length) ui.toast('Point at the image area you want the picture in, then paste again.', 'err'); return; }
    e.preventDefault();
    importFiles(z, items.map(function (i) { return i.getAsFile(); }).filter(Boolean));
  });
  // Files dropped anywhere else must not navigate the window away from the app.
  document.addEventListener('dragover', function (e) { e.preventDefault(); });
  document.addEventListener('drop', function (e) { e.preventDefault(); });

  /** Credit for a wiki file: "Image: starcitizen.tools / <author or licence>". */
  function creditText(x) {
    const who = x.artist || x.license;
    return 'Image: starcitizen.tools' + (who ? ' / ' + who : '');
  }

  /** "Fetch from starcitizen.tools…" button. opts as for zone(), plus query() -> the item name to search for. */
  function wikiButton(opts, label) {
    return h('button', { class: 'b sm', text: label || 'Fetch from starcitizen.tools…', title: 'Search the Star Citizen Wiki for the item and add its picture. The image is credited to the wiki and the file\'s author or licence, drawn into the picture.',
      onclick: function () { wikiDialog(opts); } });
  }
  function wikiDialog(opts) {
    const q = h('input', { type: 'text', value: (opts.query && opts.query()) || '', placeholder: 'Item name' });
    const status = h('div', { class: 'small muted' });
    const grid = h('div', { class: 'wikigrid' });
    let close = null;
    async function run() {
      const term = q.value.trim(); if (!term) return;
      grid.textContent = ''; status.textContent = 'Searching starcitizen.tools…';
      const r = await bridge.wikiImageSearch({ query: term });
      if (!r.ok) { status.textContent = ''; return ui.toast(r.error, 'err'); }
      status.textContent = r.data.length ? 'Pick a picture. Each shows its licence; non-commercial ones should not go on a sales listing.' : 'No pages with a picture matched "' + term + '".';
      r.data.forEach(function (x) {
        const use = h('button', { class: 'b sm primary', text: 'Use', onclick: async function () {
          use.disabled = true; status.textContent = 'Downloading ' + x.file + '…';
          const f = await bridge.wikiImageFetch({ url: x.url, file: x.file, folder: opts.folder(), sub: opts.sub, source: !!opts.source });
          use.disabled = false;
          if (!f.ok) { status.textContent = ''; return ui.toast(f.error, 'err'); }
          const credit = { path: f.data.path, file: x.file, descUrl: x.descUrl, license: x.license, artist: x.artist, text: creditText(x) };
          close(); opts.onAdded([f.data], credit);
          ui.toast('Added ' + x.file + ' (' + credit.text + ').', 'ok');
        } });
        grid.appendChild(h('div', { class: 'wikihit' + (x.nonCommercial ? ' warnrow' : '') },
          x.preview ? h('img', { src: x.preview, alt: x.file }) : h('div', { class: 'muted small', text: 'no preview' }),
          h('div', { class: 'small', text: x.page }),
          h('div', { class: 'small muted', text: x.file }),
          h('div', {}, h('span', { class: 'badge ' + (x.nonCommercial ? 'warn' : 'ok'), text: (x.nonCommercial ? '⚠ ' : '') + (x.license || 'licence not stated') })),
          x.artist ? h('div', { class: 'small muted', text: 'By ' + x.artist }) : null,
          h('div', { class: 'row' }, use)));
      });
    }
    q.addEventListener('keydown', function (e) { if (e.key === 'Enter') run(); });
    close = ui.modal(h('div', { class: 'wide' },
      h('h1', { text: 'Fetch from starcitizen.tools' }),
      h('div', { class: 'row' }, q, h('button', { class: 'b sm primary', text: 'Search', onclick: run })),
      status, grid,
      h('div', { class: 'small muted', text: 'Wiki text is CC BY-SA; game images belong to Cloud Imperium and are shared by fansites under its fan rules; some files have their own licence. The credit is drawn into every image made from the picture.' }),
      h('div', { class: 'row' }, h('div', { class: 'spacer' }), h('button', { class: 'b', text: 'Close', onclick: function () { close(); } }))));
    run();
  }

  window.imagein = { zone: zone, wikiButton: wikiButton, creditText: creditText };
})();
