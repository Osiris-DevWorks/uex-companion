'use strict';
// Runs after `npm run dist` (npm's postdist): points the junction dist/latest at the newest unpacked build, so a shortcut to
// "dist\latest\UEX Companion.exe" always opens the latest one, whatever output folder the build used. Never fails a build.
const fs = require('fs');
const path = require('path');

/** The win-unpacked folder built last (by its app.asar) in dist itself or one folder down, or null. */
function newestBuild(dist) {
  const dirs = fs.readdirSync(dist, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => path.join(dist, d.name, 'win-unpacked'));
  return [path.join(dist, 'win-unpacked')].concat(dirs).map((dir) => {
    try { return { dir, at: fs.statSync(path.join(dir, 'resources', 'app.asar')).mtimeMs }; } catch (e) { return null; }
  }).filter(Boolean).sort((a, b) => b.at - a.at).map((x) => x.dir)[0] || null;
}

function linkLatest(dist) {
  const target = newestBuild(dist), link = path.join(dist, 'latest');
  if (!target) return null;
  let st = null;
  try { st = fs.lstatSync(link); } catch (e) { /* not there yet */ }
  if (st && !st.isSymbolicLink()) throw new Error(link + ' is a real folder, not a link; left alone');
  if (st) fs.unlinkSync(link); // removes the link only, never the build behind it
  fs.symlinkSync(target, link, 'junction');
  return target;
}

module.exports = { newestBuild, linkLatest };

if (require.main === module) {
  try { console.log('dist/latest -> ' + (linkLatest(path.join(__dirname, '..', 'dist')) || 'no unpacked build found')); }
  catch (e) { console.warn('dist/latest not updated: ' + e.message); }
}
