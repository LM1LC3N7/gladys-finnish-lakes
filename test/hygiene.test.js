// -----------------------------------------------------------------------------
// The texts of the repository and the versions: what the store and the users
// read must be clean UTF-8, never claim an encryption, and the four version
// fields must agree without being written into a test or the code.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import './helpers/coreConstants.js';
import { createFakeGladys } from '@gladysassistant/integration-sdk/testing';
import { QUANTITIES, USER_AGENT } from '../src/constants.js';
import { FEATURE_DEFS, deviceOf } from '../src/model.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SKIP = new Set(['node_modules', '.git']);
const TEXT = /\.(js|mjs|json|md|yml|yaml)$|^(Dockerfile|LICENSE|\.\w+ignore)$/;

function textFiles(dir = ROOT) {
  const files = [];
  for (const name of readdirSync(dir)) {
    if (SKIP.has(name)) continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) files.push(...textFiles(path));
    else if (TEXT.test(name)) files.push(path);
  }
  return files;
}

// Built from strings: the characters stay out of the source.
const MOJIBAKE = new RegExp(
  '\\u00c3[\\u0080-\\u00bf]|\\u00e2\\u20ac|\\u00c2[\\u00a0-\\u00bf]|\\ufffd',
);
const CONTROL_CODES = [...Array(32).keys(), 127].filter((code) => ![9, 10, 13].includes(code));
const hasControl = (text) => [...text].some((char) => CONTROL_CODES.includes(char.charCodeAt(0)));

const manifest = JSON.parse(readFileSync(join(ROOT, 'gladys-assistant-integration.json'), 'utf8'));
const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
const lock = JSON.parse(readFileSync(join(ROOT, 'package-lock.json'), 'utf8'));

test('every text file is UTF-8 without BOM, mojibake nor control bytes', () => {
  const files = textFiles();
  assert.ok(files.length > 20);
  const decoder = new TextDecoder('utf-8', { fatal: true });
  for (const file of files) {
    const name = relative(ROOT, file);
    const bytes = readFileSync(file);
    const text = decoder.decode(bytes);
    assert.ok(!(bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf), `${name}: BOM`);
    assert.doesNotMatch(text, MOJIBAKE, `${name}: mojibake`);
    assert.ok(!hasControl(text), `${name}: control byte`);
  }
});

test('no text claims an encryption the integration does not do', () => {
  const pattern = /\bchiffr|\bencrypt|\bcrypté/i;
  for (const file of textFiles()) {
    const name = relative(ROOT, file);
    if (name === 'LICENSE' || name.startsWith('test/')) continue;
    assert.doesNotMatch(readFileSync(file, 'utf8'), pattern, name);
  }
});

test('the four versions agree, as semver, and are read rather than written', () => {
  assert.match(pkg.version, /^\d+\.\d+\.\d+$/);
  assert.equal(manifest.version, pkg.version);
  assert.equal(lock.version, pkg.version);
  assert.equal(lock.packages[''].version, pkg.version);
  assert.equal(manifest.docker_image, `ghcr.io/lm1lc3n7/${pkg.name}:${pkg.version}`);
  // The User-Agent follows package.json, never a version written in src/.
  assert.equal(USER_AGENT, `${pkg.name}/${pkg.version} (+https://github.com/LM1LC3N7/${pkg.name})`);
  for (const file of textFiles(join(ROOT, 'src'))) {
    assert.ok(!readFileSync(file, 'utf8').includes(`'${pkg.version}'`), relative(ROOT, file));
  }
  assert.equal(pkg.scripts.test, 'node --test --test-timeout=60000');
});

test('the manifest: name of 30 characters at most, no secret default, no gladys_ key', () => {
  assert.ok(manifest.name.length <= 30, manifest.name);
  for (const field of manifest.config_schema) {
    assert.ok(!field.key.startsWith('gladys_'), field.key);
    if (field.secret || field.type === 'password') {
      assert.equal(field.default, undefined, `${field.key} has a default`);
    }
  }
});

test('every published supported_options follows the core rules (none published today)', () => {
  const require = createRequire(import.meta.url);
  let normalize = null;
  try {
    normalize = require(
      join(process.env.HOME ?? '', 'code/Gladys/server/utils/normalizeSupportedOptions.js'),
    );
  } catch {
    // The core clone is not there (CI): the rules below stand alone.
  }
  const device = deviceOf(
    createFakeGladys(),
    { id: 1, quantity: 'ice', name: 'A', lake: '' },
    new Set(FEATURE_DEFS.keys()),
  );
  for (const feature of device.features) {
    const options = feature.supported_options;
    if (options === undefined) continue;
    assert.ok(Array.isArray(options), feature.external_id);
    const values = new Set();
    for (const option of options) {
      assert.deepEqual(Object.keys(option).sort(), ['label', 'value']);
      assert.equal(typeof option.label, 'string');
      assert.equal(option.label, option.label.trim());
      assert.ok(option.label.length > 0);
      assert.ok(Number.isInteger(option.value) || typeof option.value === 'string');
      assert.ok(!values.has(String(option.value)));
      values.add(String(option.value));
    }
    normalize?.normalizeSupportedOptions?.(options, feature);
  }
});

test('the categories, types and units are the ones the core lists together', (t) => {
  let core;
  try {
    const require = createRequire(import.meta.url);
    core = require(join(process.env.HOME ?? '', 'code/Gladys/server/utils/constants.js'));
  } catch {
    t.skip('no core clone (CI)');
    return;
  }
  for (const def of FEATURE_DEFS.values()) {
    assert.ok(Object.values(core.DEVICE_FEATURE_CATEGORIES).includes(def.category), def.name);
    if (!def.unit) continue;
    assert.ok(
      core.DEVICE_FEATURE_UNITS_BY_CATEGORY[def.category].includes(def.unit),
      `${def.category} ${def.unit}`,
    );
  }
});

test('the docs say what the code does: the age past which a value is not current', () => {
  const read = (f) => readFileSync(join(ROOT, f), 'utf8');
  const days = (key) => QUANTITIES.get(key).freshDays;
  for (const key of ['level', 'flow', 'temperature']) assert.equal(days(key), 3);
  assert.match(read('docs/en.md'), new RegExp(`\\*\\*${days('ice')} days\\*\\* for the ice`));
  assert.match(read('docs/en.md'), /\*\*3 days\*\* for the levels/);
  assert.match(read('docs/fr.md'), new RegExp(`\\*\\*${days('ice')} jours\\*\\* pour la glace`));
  assert.match(read('docs/fr.md'), /\*\*3 jours\*\* pour les niveaux/);
});
