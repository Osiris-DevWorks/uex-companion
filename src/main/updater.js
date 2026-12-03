'use strict';
// In-app updates from GitHub Releases (the Smart Citizen model): the window asks at launch, the user reads the
// release notes and clicks Update now; the NSIS installer downloads, runs, and the app reopens updated.
// The portable build and development runs never self-update: they get a link to the release page instead.
const { shell } = require('electron');

const REPO = 'Osiris-DevWorks/uex-companion';
const RELEASES = 'https://github.com/' + REPO + '/releases';

// 1 when a is newer than b, -1 when older, 0 when equal (x.y.z, any pre-release tag ignored)
function compare(a, b) {
  const p = (v) => String(v || '').replace(/^v/, '').split('-')[0].split('.').map((n) => parseInt(n, 10) || 0);
  const x = p(a); const y = p(b);
  for (let i = 0; i < 3; i++) { if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0) ? 1 : -1; }
  return 0;
}

// GitHub hands the notes over as HTML; the window never renders HTML, so it gets plain text with the line breaks kept.
function notesText(notes) {
  if (Array.isArray(notes)) notes = notes.map((n) => (n && n.note) || '').join('\n\n');
  return String(notes || '')
    .replace(/<\s*br\s*\/?>/gi, '\n').replace(/<\/(p|h\d|li|ul|ol|pre|div)>/gi, '\n').replace(/<li[^>]*>/gi, '- ')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/\n{3,}/g, '\n\n').trim();
}

function register(handle, { app, logger, getWin }) {
  let au = null;
  const portable = () => !!process.env.PORTABLE_EXECUTABLE_DIR;
  const updater = () => {
    if (au) return au;
    au = require('electron-updater').autoUpdater;
    au.autoDownload = false;
    au.autoInstallOnAppQuit = false;
    au.logger = { info() {}, debug() {}, warn: (m) => logger.warn && logger.warn('update', String(m)), error: (e) => logger.error('update', e instanceof Error ? e : new Error(String(e))) };
    au.on('download-progress', (p) => { const w = getWin(); if (w && !w.isDestroyed()) w.webContents.send('update:progress', { percent: Math.round(p.percent || 0) }); });
    return au;
  };

  handle('update:check', async () => {
    const current = app.getVersion();
    if (!app.isPackaged) return { available: false, current: current, canInstall: false, dev: true };
    const r = await updater().checkForUpdates();
    const info = r && r.updateInfo;
    const available = !!(info && compare(info.version, current) > 0);
    return {
      available: available, current: current, version: info ? info.version : current,
      notes: info ? notesText(info.releaseNotes) : '', date: info ? info.releaseDate : null,
      canInstall: !portable(), url: RELEASES + '/tag/v' + (info ? info.version : current),
    };
  });
  handle('update:download', async () => { if (portable()) throw new Error('The portable build updates by hand: download the new version from the release page.'); await updater().downloadUpdate(); return true; });
  // quitAndInstall(isSilent = false, isForceRunAfter = true): the installer shows, then reopens the app
  handle('update:install', () => { setImmediate(() => updater().quitAndInstall(false, true)); return true; });
  handle('update:openRelease', (a) => {
    const v = String(a.version || '').replace(/^v/, '');
    return shell.openExternal(/^\d+\.\d+\.\d+$/.test(v) ? RELEASES + '/tag/v' + v : RELEASES);
  });
}

module.exports = { register, compare, notesText, RELEASES };
