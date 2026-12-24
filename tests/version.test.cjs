const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { version } = require('../package.json');

// Pattern published at semver.org.
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?$/;

test('the repository version is valid semver', () => {
  assert.match(version, SEMVER);
});

test('the about panel shows the repository version', () => {
  const html = readFileSync(`${__dirname}/../index.html`, 'utf8');
  assert.equal(/id="appVersion">([^<]*)</.exec(html)?.[1], `v${version}`);
});
