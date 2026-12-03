'use strict';
// electron-builder's sign hook (package.json build.win.signtoolOptions.sign). Signs each Windows executable with
// Azure Artifact Signing through sign-file.ps1, the way Smart Citizen does, but only when release.yml sets
// SIGN=true (the AZURE_SIGNING_ACCOUNT repository variable is set). Local builds and unconfigured runs stay unsigned.
const { execFileSync } = require('child_process');
const path = require('path');

exports.default = async function sign(config) {
  if (process.env.SIGN !== 'true') return;
  const script = path.join(__dirname, 'sign-file.ps1');
  console.log('  • signing with Azure Artifact Signing  file=' + config.path);
  execFileSync('pwsh', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, config.path], { stdio: 'inherit' });
};
