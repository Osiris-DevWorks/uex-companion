// New version on GitHub Releases: release notes and Update now (Smart Citizen's updater). app.js asks once per
// launch; clicking the version in the footer asks again and also says when you are up to date.
(function () {
  const h = ui.h;
  let busy = false;

  async function check(opts) {
    const manual = !!(opts && opts.manual);
    if (busy) return;
    busy = true;
    try {
      const r = await bridge.updateCheck();
      if (!r.ok) { if (manual) ui.toast('Could not check for updates: ' + r.error, 'err'); return; }
      const u = r.data;
      if (u.dev) { if (manual) ui.toast('Development run (v' + u.current + '): updates only apply to the installed app.', ''); return; }
      if (!u.available) { if (manual) ui.toast('UEX Companion v' + u.current + ' is the latest version.', 'ok'); return; }
      show(u);
    } finally { busy = false; }
  }

  function show(u) {
    const status = h('div', { class: 'muted' });
    const notes = h('pre', { class: 'code', text: u.notes || 'No release notes.' });
    const later = h('button', { class: 'b', text: 'Later', onclick: function () { close(); } });
    const page = h('button', { class: 'b', text: 'Release page', onclick: function () { bridge.updateOpenRelease({ version: u.version }); } });
    const go = u.canInstall
      ? h('button', { class: 'b primary', text: 'Update now', onclick: install })
      : h('button', { class: 'b primary', text: 'Download from the release page', onclick: function () { bridge.updateOpenRelease({ version: u.version }); close(); } });
    const close = ui.modal(h('div', {},
      h('h1', { text: 'UEX Companion v' + u.version + ' is available' }),
      h('p', { text: 'You have v' + u.current + '.' + (u.canInstall ? ' Update now downloads the installer; Windows asks for permission, then the app reopens updated. Your listings and settings are kept.' : ' This is the portable build: download the new version and replace this one.') }),
      notes, status,
      h('div', { class: 'row' }, h('div', { class: 'spacer' }), page, later, go)));

    async function install() {
      go.disabled = true; later.disabled = true;
      status.textContent = 'Downloading the update…';
      bridge.onUpdateProgress(function (p) { status.textContent = 'Downloading the update… ' + p.percent + '%'; });
      const r = await bridge.updateDownload();
      if (!r.ok) { status.textContent = 'Download failed: ' + r.error; go.disabled = false; later.disabled = false; return; }
      status.textContent = 'Starting the installer…';
      await bridge.updateInstall();
    }
  }

  window.update = { check: check };
})();
