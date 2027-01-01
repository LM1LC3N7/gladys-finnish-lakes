// -----------------------------------------------------------------------------
// /data: an unreadable file is not an empty one (never written over, read
// again every 10 s), a read or a write never holds a caller more than 2 s,
// and the content of the file is never trusted.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { STATE_CORRUPT_RESET, STATE_MAX_BYTES, STATE_RETRY_MS } from '../src/constants.js';
import { FileStore, loadState, saveState } from '../src/store.js';
import { testClock } from './kit/clock.mjs';
import { gate, memFs } from './helpers/memfs.js';
import { STATE_PATH, advance, memoryLogger, setup, teardown } from './helpers/harness.js';

const NOW = Date.UTC(2027, 0, 1, 12, 0);

function makeStore(fs, clock = testClock()) {
  const loaded = [];
  const logger = memoryLogger();
  const store = new FileStore({
    fs,
    timers: clock.timers,
    monotonic: clock.monotonic,
    logger,
  });
  store.onLoaded = (data) => loaded.push(data);
  return { store, loaded, clock, logger };
}

test('a missing file is a first start; a valid one is read', async () => {
  const fresh = makeStore(memFs());
  assert.equal(await fresh.store.load(), 'ok');
  assert.deepEqual(fresh.loaded, [{}]);
  const read = makeStore(memFs({ [STATE_PATH]: '{"v":1}' }));
  await read.store.load();
  assert.deepEqual(read.loaded, [{ v: 1 }]);
});

for (const [name, setupFs] of [
  ['EACCES', (fs) => (fs.fail.open = 'EACCES')],
  ['EIO', (fs) => (fs.fail.read = 'EIO')],
  ['EISDIR', (fs) => (fs.fail.read = 'EISDIR')],
  ['truncated JSON', (fs) => fs.files.set(STATE_PATH, '{"v":1,"readings":[')],
  ['larger than 1 MB', (fs) => fs.files.set(STATE_PATH, `{"x":"${'a'.repeat(STATE_MAX_BYTES)}"}`)],
]) {
  test(`unreadable /data (${name}) is not empty: never written over, read again in 10 s`, async () => {
    const fs = memFs({ [STATE_PATH]: '{"v":1}' });
    setupFs(fs);
    const before = fs.files.get(STATE_PATH);
    const { store, loaded, clock } = makeStore(fs);
    assert.equal(await store.load(), 'failed');
    assert.deepEqual(loaded, []);
    assert.equal(await store.save({ v: 1 }), false);
    assert.equal(fs.files.get(STATE_PATH), before);
    assert.equal(fs.calls.writeFile, 0);
    const opens = fs.calls.open;
    await clock.advance(STATE_RETRY_MS - 1);
    assert.equal(fs.calls.open, opens);
    fs.fail = {};
    fs.files.set(STATE_PATH, '{"v":1}');
    await clock.advance(1);
    assert.equal(store.state, 'ok');
    assert.equal(loaded.length, 1);
  });
}

test('a file past 1 MB is refused as such, before it is parsed', async () => {
  const fs = memFs({ [STATE_PATH]: `{"x":"${'a'.repeat(STATE_MAX_BYTES)}"}` });
  const { store, logger } = makeStore(fs);
  assert.equal(await store.load(), 'failed');
  assert.ok(
    logger.lines.some((l) => l.includes('larger than 1 MB')),
    logger.lines.join('\n'),
  );
});

test('a read that hangs: failed after 2 s, and never a second read in flight', async () => {
  const fs = memFs();
  fs.hang.open = true;
  const { store, clock } = makeStore(fs);
  const state = store.load();
  await clock.advance(2_000);
  assert.equal(await state, 'failed');
  await clock.advance(5 * STATE_RETRY_MS);
  assert.equal(fs.calls.open, 1);
});

test('a corrupt file for 24 h is moved aside, never deleted, and a fresh state starts', async () => {
  const fs = memFs({ [STATE_PATH]: 'not json' });
  const { store, loaded, clock } = makeStore(fs);
  await store.load();
  await clock.advance(STATE_CORRUPT_RESET - STATE_RETRY_MS);
  assert.equal(store.state, 'failed');
  await clock.advance(2 * STATE_RETRY_MS);
  assert.equal(store.state, 'ok');
  assert.deepEqual(loaded, [{}]);
  assert.equal(fs.files.get(`${STATE_PATH}.corrupt`), 'not json');
});

test('a save that fails or hangs answers false within 2 s; stop() does not wait for it', async () => {
  const fs = memFs();
  const { store, clock } = makeStore(fs);
  await store.load();
  assert.equal(await store.save({ a: 1 }), true);
  assert.deepEqual(fs.state(STATE_PATH), { a: 1 });
  fs.fail.rename = 'ENOSPC';
  assert.equal(await store.save({ a: 2 }), false);
  fs.fail = {};
  fs.hang.writeFile = true;
  const pending = store.save({ a: 3 });
  await clock.advance(2_000);
  assert.equal(await pending, false);
  const stopping = store.stop();
  await clock.advance(2_000);
  await stopping;
  assert.equal(await store.save({ a: 4 }), false, 'nothing written after stop');
});

test('a real file without read permission (skipped as root)', async (t) => {
  if (process.getuid?.() === 0) {
    t.skip('root reads everything');
    return;
  }
  const dir = await mkdtemp(join(tmpdir(), 'finnish-lakes-store-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(join(dir, 'data'));
  const file = join(dir, 'data', 'finnish-lakes-state.json');
  await writeFile(file, '{}');
  await chmod(file, 0o000);
  const store = new FileStore({ dir: join(dir, 'data'), logger: memoryLogger() });
  t.after(() => store.stop());
  assert.equal(await store.load(), 'failed');
  assert.equal(store.problem, 'EACCES');
});

test('the content of the file is checked: numbers, days, instants in the future', () => {
  const point = (id, quantity = 'ice') => [id, [quantity, 'A\u0007', 'T', '', 61.5, 999, 1]];
  const raw = {
    v: 1,
    pause: { until: NOW + 30 * 3_600_000, streak: 99 },
    reads: [
      ['level', { at: NOW + 3_600_000, ok: true, failures: 5 }],
      ['ice', { at: NOW - 10, ok: false, failures: 'x', since: NOW + 5 }],
      ['evil', { at: NOW }],
      null,
    ],
    attempted: [40, '__proto__', -1, 7.5],
    points: [point(40), point(41, 'evil'), ['x', []], [42, null]],
    readings: [
      [40, { day: '2026-12-30', value: 22, note: null }],
      [41, { day: '2026-12-30', value: 22, note: null }],
    ],
    datums: [
      [10, { key: 'level-n2000', offset: 7025 }],
      [11, { key: 'flow', offset: 1 }],
      [12, { key: 'level-n60', offset: '1' }],
    ],
    list: [point(40)],
    no_system: [
      [10, NOW + 5],
      [11, 'x'],
    ],
    known: [[40, ['ice-thickness', 'nope']]],
  };
  const state = loadState(raw, NOW);
  assert.equal(state.pause.until, NOW + 6 * 3_600_000);
  assert.equal(state.pause.streak, 10);
  assert.deepEqual(
    [...state.reads],
    [
      ['level', { at: NOW, ok: true, failures: 0, since: 0 }],
      ['ice', { at: NOW - 10, ok: false, failures: 1, since: NOW - 10 }],
    ],
  );
  assert.deepEqual([...state.attempted], [40]);
  assert.deepEqual([...state.points.values()], [...state.list.values()]);
  assert.deepEqual(state.points.get(40), {
    id: 40,
    quantity: 'ice',
    name: 'A',
    town: 'T',
    lake: '',
    lat: 61.5,
    lon: null,
    irregular: true,
  });
  assert.deepEqual([...state.readings.keys()], [40]);
  assert.deepEqual([...state.datums.keys()], [10]);
  assert.deepEqual([...state.noSystem], [[10, NOW]]);
  assert.deepEqual([...state.known.get(40)], ['ice-thickness']);
  // Round trip.
  assert.deepEqual(loadState(JSON.parse(JSON.stringify(saveState(state))), NOW), state);
  for (const bad of [
    { day: '2026-02-30', value: 1, note: null },
    { day: '2026-12-30', value: 9999, note: null },
    { day: '2026-12-30', value: '', note: null },
    { day: '2026-12-30', value: 1, note: 'evil' },
  ]) {
    assert.equal(loadState({ ...raw, readings: [[40, bad]] }, NOW).readings.size, 0);
  }
  for (const bad of [null, 'x', [], { v: 2 }]) {
    assert.equal(loadState(bad, NOW).points.size, 0);
  }
});

test('the whole list of points fits far below the size of the file', () => {
  const list = Array.from({ length: 2000 }, (_, i) => [
    1000 + i,
    ['temperature', 'N'.repeat(40), 'T'.repeat(20), 'L'.repeat(30), 61.5321, 24.1234, 0],
  ]);
  const text = JSON.stringify(saveState(loadState({ v: 1, list }, NOW)));
  assert.ok(text.length > 200_000 && text.length < STATE_MAX_BYTES / 2, `${text.length}`);
});

test('the app on an unreadable /data: no overwrite, the first read waits an hour, the status says so', async (t) => {
  const fs = memFs({ [STATE_PATH]: '{"v":1}' });
  fs.fail.open = 'EIO';
  const h = await setup({ fs, created: false });
  t.after(() => teardown(h));
  assert.match(
    h.gladys.fake.connectionStatus.message.en,
    /state file in \/data cannot be read \(EIO\)/,
  );
  await advance(h, 59 * 60_000);
  assert.equal(h.svc.count(), 0);
  await advance(h, 2 * 60_000);
  assert.equal(h.svc.count('Vedenkorkeus'), 1);
  assert.equal(fs.files.get(STATE_PATH), '{"v":1}', 'never written over');
  assert.equal(fs.calls.writeFile, 0);
});

test('the app: /data readable again later brings back the instants it holds', async (t) => {
  const at = NOW - 60_000;
  const keys = ['list', 'datums', 'level', 'flow', 'temperature', 'ice'];
  const fs = memFs({
    [STATE_PATH]: JSON.stringify({
      v: 1,
      reads: keys.map((key) => [key, { at, ok: true }]),
      attempted: [10],
      list: [[10, ['level', 'A', '', '', 61, 24, 0]]],
      datums: [[10, { key: 'level-n2000', offset: 0 }]],
    }),
  });
  const g = gate();
  fs.gate.open = g.promise;
  const h = await setup({ fs, config: { points: '10' }, created: false });
  t.after(() => teardown(h));
  assert.equal(h.store.state, 'failed');
  g.open();
  await advance(h, 10_000);
  assert.equal(h.store.state, 'ok');
  await advance(h, 6 * 3_600_000 - 3 * 60_000);
  assert.equal(h.svc.count(), 0);
  await advance(h, 3 * 60_000);
  assert.deepEqual(
    h.svc.calls.map((c) => c.table),
    ['Vedenkorkeus'],
  );
});
