'use strict';
const fs = require('fs');
const MAX = 10 * 1024 * 1024;

function sniff(buf) {
  if (buf.length > 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png';
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  return null;
}

/** Reads and validates an image for upload. Checks real file type (not just extension) and the 10 MB cap. */
function readForUpload(file) {
  const st = fs.statSync(file);
  if (!st.isFile()) throw new Error('Not a file: ' + file);
  if (st.size > MAX) throw new Error('Image is ' + (st.size / 1048576).toFixed(1) + ' MB; UEX allows at most 10 MB.');
  const buf = fs.readFileSync(file);
  const mime = sniff(buf);
  if (!mime) throw new Error('Image must be a real JPG or PNG file.');
  return { base64: buf.toString('base64'), bytes: buf.length, mime: mime };
}

module.exports = { readForUpload, sniff, MAX };
