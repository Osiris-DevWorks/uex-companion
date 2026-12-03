'use strict';
// Reads the player's owned crafting blueprints from Smart Citizen (Osiris DevWorks' localization app) on this PC.
// Read-only: Smart Citizen's settings live in HKCU\Software\Osiris DevWorks\Smart Citizen (owned_items is a JSON
// list of names, user_data_dir its data folder, active_channel LIVE/PTU…), and its data folder holds
// <channel>/cache/crafting_index.json and base.ini (plus components_desc_enhancements.ini) from Data.p4k.
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const BP = require('../core/blueprints');

const REG_KEY = 'HKCU\\Software\\Osiris DevWorks\\Smart Citizen';

/** `reg query` output -> { name: value } for the key's own values (REG_SZ / REG_DWORD / REG_MULTI_SZ as text). */
function parseReg(out) {
  const vals = {};
  String(out || '').split(/\r?\n/).forEach(function (line) {
    const m = /^ {4}(\S+) {4}REG_\w+ {4}(.*)$/.exec(line);
    if (m) vals[m[1]] = m[2];
  });
  return vals;
}

function readRegistry() {
  return new Promise(function (resolve, reject) {
    if (process.platform !== 'win32') return reject(new Error('Smart Citizen runs on Windows only.'));
    execFile('reg', ['query', REG_KEY], { windowsHide: true, maxBuffer: 32 * 1024 * 1024 }, function (err, out) {
      if (err) return reject(new Error('Smart Citizen settings not found on this PC (is Smart Citizen installed and has it been run?).'));
      resolve(parseReg(out));
    });
  });
}

const readText = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '');

/**
 * Scan. opts: { registry?: {..} (tests), documents: Documents folder }.
 * Returns { at, dataDir, channel, owned, rows: [blueprints.rows], notIndexed }.
 */
async function scan(opts) {
  opts = opts || {};
  const reg = opts.registry || await readRegistry();
  let owned;
  try { owned = JSON.parse(reg.owned_items || '[]'); } catch (e) { throw new Error('Could not read Smart Citizen\'s owned blueprints list.'); }
  if (!Array.isArray(owned) || !owned.length) throw new Error('Smart Citizen has no owned blueprints yet. In Smart Citizen, open Blueprint Tracker and use "Scan Logs for Owned Blueprints".');
  const dataDir = reg.user_data_dir || path.join(opts.documents || '', 'Smart Citizen');
  // The owned list is built from LIVE (and HOTFIX) logs, so prefer the LIVE cache, then the active channel's.
  const channels = ['LIVE', reg.active_channel].filter(Boolean);
  const cache = channels.map((c) => path.join(dataDir, c, 'cache')).find((d) => fs.existsSync(path.join(d, 'crafting_index.json')));
  if (!cache) throw new Error('Smart Citizen\'s crafting data was not found in ' + dataDir + '. In Smart Citizen, run the DataForge extraction (Enhancements tab) once.');
  const index = JSON.parse(fs.readFileSync(path.join(cache, 'crafting_index.json'), 'utf8'));
  const idx = BP.descIndex([readText(path.join(cache, 'base.ini')), readText(path.join(cache, 'components_desc_enhancements.ini'))]);
  const rows = BP.rows(owned, index.blueprints || [], idx);
  return { at: Date.now(), dataDir: dataDir, channel: path.basename(path.dirname(cache)), owned: rows.length, rows: rows,
    notIndexed: rows.filter((r) => !r.blueprint).length };
}

module.exports = { scan, parseReg, REG_KEY };
