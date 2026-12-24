// Copies the package.json version into index.html, which has no build step and
// must also work from file://. Runs automatically as part of `npm version`.
const { readFileSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');

const { version } = require('../package.json');
const file = join(__dirname, '../index.html');
const marker = /(id="appVersion">)[^<]*(<)/;
const html = readFileSync(file, 'utf8');
if (!marker.test(html)) throw new Error('appVersion element not found in index.html');
writeFileSync(file, html.replace(marker, `$1v${version}$2`));
