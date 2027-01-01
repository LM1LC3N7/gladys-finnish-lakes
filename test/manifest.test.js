// -----------------------------------------------------------------------------
// Consistency checks between `gladys-assistant-integration.json` and the
// code: handlers, defaults, store rules, and no brand where the integration
// names itself (the name of Syke stays in the source attribution).
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import './helpers/coreConstants.js';
import { createFakeGladys } from '@gladysassistant/integration-sdk/testing';
import { ACTIONS, MAX_POLL_HOURS, MIN_POLL_HOURS } from '../src/constants.js';
import { DEFAULT_CONFIG } from '../src/config.js';
import { FEATURE_DEFS, deviceOf } from '../src/model.js';
import { wire } from '../src/wiring.js';

const read = (path) => readFile(new URL(path, import.meta.url), 'utf8');
const manifest = JSON.parse(await read('../gladys-assistant-integration.json'));

test('every manifest action has a registered handler, and every handler is declared', () => {
  const registered = [];
  const gladys = new Proxy(
    {},
    {
      get: (_, name) => (name === 'onAction' ? (key) => registered.push(key) : () => undefined),
    },
  );
  wire(gladys, {}, { info() {}, error() {} });
  assert.deepEqual(registered.sort(), manifest.actions.map((a) => a.key).sort());
  assert.deepEqual(Object.values(ACTIONS).sort(), registered.sort());
});

test('config_schema defaults stay consistent with DEFAULT_CONFIG, and every key is known', () => {
  for (const field of manifest.config_schema) {
    if (field.type === 'section') continue;
    assert.ok(field.key in DEFAULT_CONFIG, field.key);
    assert.equal(DEFAULT_CONFIG[field.key], field.default, field.key);
    assert.ok(!field.key.startsWith('gladys_'), field.key);
  }
});

test('the read interval: the bounds of the code', () => {
  const field = manifest.config_schema.find((f) => f.key === 'poll_hours');
  assert.equal(field.min, MIN_POLL_HOURS);
  assert.equal(field.max, MAX_POLL_HOURS);
});

test('one shelf, one country, the house position, and the Gladys version of the flow sensor', () => {
  assert.deepEqual(manifest.categories, ['environment']);
  assert.deepEqual(manifest.countries, ['FI']);
  assert.equal(manifest.gladys_version, '>=5.3.2');
  assert.deepEqual(manifest.transports, ['cloud']);
  assert.equal(manifest.location, true);
  assert.equal(manifest.keywords, undefined);
});

test('section fields are purely presentational, their links https', () => {
  for (const section of manifest.config_schema.filter((f) => f.type === 'section')) {
    for (const key of ['required', 'default', 'placeholder']) {
      assert.equal(section[key], undefined, `${section.key}.${key}`);
    }
    for (const link of section.links ?? []) assert.match(link.url, /^https:\/\//);
  }
});

test('every text is a { en, fr } object; the catalog description holds 10 to 100 characters', () => {
  const texts = [];
  const walk = (node) => {
    if (Array.isArray(node)) return node.forEach(walk);
    if (!node || typeof node !== 'object') return undefined;
    for (const [key, value] of Object.entries(node)) {
      if (['label', 'description', 'placeholder'].includes(key)) texts.push([key, value]);
      else walk(value);
    }
    return undefined;
  };
  walk(manifest);
  assert.ok(texts.length > 10);
  for (const [key, value] of texts) {
    assert.equal(typeof value, 'object', key);
    assert.ok(value.en?.trim() && value.fr?.trim(), JSON.stringify(value));
  }
  for (const text of Object.values(manifest.description)) {
    assert.ok(text.length >= 10 && text.length <= 100, text);
  }
});

test('the documentation links of the manifest point at this repository', () => {
  const links = manifest.config_schema.flatMap((f) => f.links ?? []).map((l) => l.url);
  for (const lang of ['en', 'fr']) {
    assert.ok(
      links.includes(`https://github.com/LM1LC3N7/gladys-finnish-lakes/blob/main/docs/${lang}.md`),
    );
  }
  assert.equal(
    manifest.cover_image,
    'https://raw.githubusercontent.com/LM1LC3N7/gladys-finnish-lakes/main/cover.png',
  );
});

test('no brand where the integration names itself: store name, buttons, devices, features', () => {
  const brand = /\bsyke\b|ymparisto|ympäristö/i;
  assert.doesNotMatch(manifest.name, brand);
  for (const text of Object.values(manifest.description)) assert.doesNotMatch(text, brand);
  for (const action of manifest.actions) {
    for (const text of Object.values(action.label)) assert.doesNotMatch(text, brand);
  }
  const point = { id: 1, quantity: 'ice', name: 'Place', lake: '' };
  const device = deviceOf(createFakeGladys(), point, new Set(FEATURE_DEFS.keys()));
  assert.doesNotMatch(device.name, brand);
  for (const f of device.features) assert.doesNotMatch(f.name, brand);
});

test('the ice is never presented as a safety advice: manifest, docs, README', async () => {
  const intro = manifest.config_schema[0].description;
  assert.match(intro.en, /NEVER a safety advice/);
  assert.match(intro.fr, /JAMAIS un avis de sécurité/);
  for (const file of ['../docs/en.md', '../README.md']) {
    assert.match(await read(file), /never a safety\s+advice/i, file);
  }
  assert.match(await read('../docs/fr.md'), /jamais un\s+avis de sécurité/i);
});

test('the user documentation: both languages, never tested for real, the credit of CC BY 4.0', async () => {
  for (const lang of ['en', 'fr']) {
    const doc = await read(`../docs/${lang}.md`);
    assert.ok(doc.length > 3000, lang);
    assert.match(doc, lang === 'fr' ? /jamais testé/i : /never tested/i);
  }
  for (const file of [
    '../docs/en.md',
    '../docs/fr.md',
    '../README.md',
    '../THIRD_PARTY_NOTICES.md',
  ]) {
    const text = await read(file);
    assert.match(text, /Finnish Environment Institute \(Syke\)|Syke\)/, file);
    assert.match(text, /Hydrologiarajapinta/, file);
    assert.match(text, /https:\/\/creativecommons\.org\/licenses\/by\/4\.0\//, file);
    assert.match(text, /not\s+affiliated|sans\s+lien/i, file);
  }
});
