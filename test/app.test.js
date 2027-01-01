// -----------------------------------------------------------------------------
// The integration on the SDK's fake Gladys, a fake service and a virtual
// clock: what is read when, what is published, and the status.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DAY,
  HOUR,
  MIN,
  NOON,
  STATE_PATH,
  action,
  advance,
  finish,
  lastOf,
  reconnect,
  sentOf,
  settle,
  setup,
  status,
  teardown,
} from './helpers/harness.js';
import { assertCoreDevice } from './helpers/coreFeature.js';
import { memFs } from './helpers/memfs.js';
import { daily, datum, envelope, json, place } from './helpers/syke.js';

const VALUE_TABLES = ['Vedenkorkeus', 'Virtaama', 'LampoPintavesi', 'Jaanpaksuus'];
const fail = (code) => () => json({ error: 'x' }, code);
const offline = () => {
  throw new TypeError('fetch failed');
};
const everything = (svc, answer) => {
  for (const table of ['Paikka', 'VedenkTasoTieto', ...VALUE_TABLES]) svc.override[table] = answer;
};

test('first start: one read of each table, one device per point with its own sensor only', async (t) => {
  const h = await setup();
  t.after(() => teardown(h));
  for (const table of ['Paikka', 'VedenkTasoTieto', ...VALUE_TABLES]) {
    assert.equal(h.svc.count(table), 1, table);
  }
  const devices = h.gladys.fake.discoveredDevices;
  devices.forEach((d) => assertCoreDevice(d, d.name));
  assert.deepEqual(
    devices.map((d) => [d.name, d.features.map((f) => f.external_id.split(':').at(-1))]),
    [
      ['Water level – Testijärvi, Ranta', ['level-n2000', 'observed']],
      ['Water flow – Testikoski', ['flow', 'observed']],
      ['Water temperature – Testijärvi, Laituri', ['water-temperature', 'observed']],
      [
        'Ice thickness (0 = no ice or too weak to measure) – Testijärvi, Selkä',
        ['ice-thickness', 'observed'],
      ],
    ],
  );
  // 112 cm on the gauge + 7025 cm: the level in N2000, not in N60.
  assert.equal(lastOf(h, 10, 'level-n2000'), 7137);
  assert.equal(lastOf(h, 10, 'observed'), '2026-12-31 (incomplete day)');
  assert.equal(lastOf(h, 20, 'flow'), 14.01);
  assert.equal(lastOf(h, 30, 'water-temperature'), 0.5);
  assert.equal(lastOf(h, 40, 'ice-thickness'), 22);
  assert.equal(lastOf(h, 40, 'observed'), '2026-12-30');
  assert.equal(status(h).connected, true);
  assert.match(status(h).message.en, /4 point\(s\), 4 with a current value/);
  assert.match(
    status(h).message.en,
    /Source: Finnish Environment Institute \(Syke\).*\(Hydrologiarajapinta\), CC BY 4\.0/,
  );
  assert.match(h.svc.calls[0].headers['User-Agent'], /^gladys-finnish-lakes\/\d+\.\d+\.\d+ \(\+/);
});

test('pacing: levels and flows per interval, temperature and ice per day, list per week', async (t) => {
  const h = await setup();
  t.after(() => teardown(h));
  await advance(h, DAY - 5 * MIN);
  assert.equal(h.svc.count('Vedenkorkeus'), 4);
  assert.equal(h.svc.count('Virtaama'), 4);
  assert.equal(h.svc.count('Jaanpaksuus'), 1);
  const at = h.svc.calls.filter((c) => c.table === 'Vedenkorkeus').map((c) => c.at);
  for (let i = 1; i < at.length; i += 1) {
    const gap = at[i] - at[i - 1];
    assert.ok(gap >= 6 * HOUR - 5_000 && gap < 6 * HOUR + 2 * MIN, `gap ${gap}`);
  }
  await advance(h, 10 * MIN);
  assert.equal(h.svc.count('Jaanpaksuus'), 2);
  assert.equal(h.svc.count('LampoPintavesi'), 2);
  assert.equal(h.svc.count('Paikka'), 1);
  assert.equal(h.svc.count('VedenkTasoTieto'), 1);
  await advance(h, 6 * DAY);
  assert.equal(h.svc.count('Paikka'), 2);
  assert.equal(h.svc.count('VedenkTasoTieto'), 2);
});

test('the reads are spread from one house to the other, never sooner than the interval', async (t) => {
  const h = await setup({ random: () => 0.999 });
  t.after(() => teardown(h));
  await advance(h, 6 * HOUR + 30 * MIN);
  assert.equal(h.svc.count('Vedenkorkeus'), 1);
  await advance(h, 10 * MIN);
  assert.equal(h.svc.count('Vedenkorkeus'), 2);
});

test('the configured interval is bounded: 3 hours at least', async (t) => {
  const h = await setup({ config: { poll_hours: 1 } });
  t.after(() => teardown(h));
  await advance(h, 3 * HOUR - 5 * MIN);
  assert.equal(h.svc.count('Vedenkorkeus'), 1);
  await advance(h, 10 * MIN);
  assert.equal(h.svc.count('Vedenkorkeus'), 2);
});

test('the test button, a reconnection, a saved configuration never read sooner', async (t) => {
  const h = await setup();
  t.after(() => teardown(h));
  const calls = h.svc.count();
  await advance(h, 10 * MIN);
  const message = await action(h, 'test_connection');
  assert.match(
    message.en,
    /- 10 Testijärvi, Ranta, water level: 7137 cm \(N2000\), 2026-12-31 \(incomplete day\)/,
  );
  assert.match(message.fr, /- 20 Testikoski, débit : 14,01 m³\/s, 2026-12-31/);
  assert.match(message.en, /never a safety advice/);
  assert.match(message.en, /next read about 2027-01-01 20:0\d, Finnish time/);
  await reconnect(h);
  await h.gladys.fake.configUpdated({ points: '10, 20, 30, 40' });
  await settle(h);
  assert.equal(h.svc.count(), calls);
});

test('a restart never reads sooner: the attempt is in /data before the call', async (t) => {
  const fs = memFs();
  const first = await setup({ fs });
  const before = [];
  first.svc.override.Vedenkorkeus = () => {
    before.push(new Map(fs.state(STATE_PATH).reads).get('level'));
    return json({}, 500);
  };
  await advance(first, 6 * HOUR + MIN);
  assert.equal(before.length, 1);
  assert.equal(before[0].ok, false);
  assert.ok(Math.abs(before[0].at - first.svc.calls.at(-2).at) < 5_000);
  await teardown(first);
  const second = await setup({ fs, start: first.clock.now() + 2 * MIN, created: false });
  t.after(() => teardown(second));
  assert.equal(second.svc.count(), 0);
  // The last values come back without a call.
  assert.equal(second.gladys.fake.discoveredDevices.length, 4);
  await advance(second, 10 * MIN);
  assert.deepEqual(
    second.svc.calls.map((c) => c.table),
    ['Vedenkorkeus'],
    'the failed table alone, 10 minutes after its failure',
  );
});

test('a point added is read a minute after the last read, at the earliest', async (t) => {
  const h = await setup({
    config: { points: '10' },
    configure: (svc) => {
      svc.tables.Paikka.push(place(11, 'level', 'Toinen'));
      svc.tables.VedenkTasoTieto.push(datum(11, 'N43', 100));
      svc.tables.Vedenkorkeus.push(daily(11, '2026-12-31', 5, null));
    },
  });
  t.after(() => teardown(h));
  await h.gladys.fake.configUpdated({ points: '10, 11' });
  await settle(h);
  assert.equal(h.svc.count('Vedenkorkeus'), 1);
  await advance(h, 3 * MIN);
  assert.equal(h.svc.count('Vedenkorkeus'), 2);
  assert.equal(h.svc.count('VedenkTasoTieto'), 2);
  const device = h.gladys.fake.discoveredDevices.find((d) => d.external_id.endsWith(':11'));
  assert.deepEqual(
    device.features.map((f) => f.name),
    ['Water level (cm, N43)', 'Day of the measurement'],
  );
  await advance(h, HOUR);
  assert.equal(h.svc.count('Vedenkorkeus'), 2);
});

test('more than 15 points: several calls the service accepts; more than 20: said', async (t) => {
  const ids = Array.from({ length: 22 }, (_, i) => 100 + i);
  const h = await setup({
    config: { points: ids.join(' ') },
    configure: (svc) => {
      svc.tables.Paikka = ids.map((id) => place(id, 'ice', `P${id}`));
      svc.tables.Jaanpaksuus = ids.map((id) => daily(id, '2026-12-30', 10, 41));
    },
  });
  t.after(() => teardown(h));
  assert.equal(h.svc.count('Jaanpaksuus'), 2);
  assert.equal(h.gladys.fake.discoveredDevices.length, 20);
  assert.match(status(h).message.en, /20 with a current value.*Only the first 20 points are read/);
});

test('a level without a height system is the local gauge; without the answer, it waits', async (t) => {
  const h = await setup({
    config: { points: '10' },
    configure: (svc) => (svc.override.VedenkTasoTieto = fail(500)),
  });
  t.after(() => teardown(h));
  assert.equal(h.gladys.fake.discoveredDevices.length, 0, 'never a level in an unknown system');
  assert.match(status(h).message.en, /Last read of the height systems failed/);
  h.svc.override.VedenkTasoTieto = undefined;
  h.svc.tables.VedenkTasoTieto = [];
  await advance(h, 11 * MIN);
  assert.equal(h.svc.count('VedenkTasoTieto'), 2);
  assert.equal(h.gladys.fake.discoveredDevices.length, 0, 'one empty answer proves nothing');
  assert.match(status(h).message.en, /No height system given for: 10\./);
  assert.doesNotMatch(status(h).message.en, /No recent value for/);
  await advance(h, DAY - 5 * MIN);
  assert.equal(h.svc.count('VedenkTasoTieto'), 2, 'asked again a day later, not sooner');
  await advance(h, 10 * MIN);
  assert.equal(h.svc.count('VedenkTasoTieto'), 3);
  const [device] = h.gladys.fake.discoveredDevices;
  assert.equal(device.features[0].name, 'Water level (cm, local gauge zero)');
  assert.equal(h.app.valuesOf(10).get('level-local').state, 112);
  assert.doesNotMatch(status(h).message.en, /No height system given/);
  await advance(h, 2 * DAY);
  assert.equal(h.svc.count('VedenkTasoTieto'), 3, 'settled: once a week again');
});

test('a hole in the first answer of the height systems: never a level at the local zero', async (t) => {
  const fs = memFs();
  const first = await setup({
    fs,
    config: { points: '10' },
    created: false,
    configure: (svc) => (svc.tables.VedenkTasoTieto = []),
  });
  await advance(first, 12 * HOUR);
  await teardown(first);
  // A restart, and a point added (an early read): the day still counts from the first answer.
  const h = await setup({
    fs,
    start: first.clock.now(),
    config: { points: '10, 11' },
    created: false,
    configure: (svc) => {
      svc.tables.VedenkTasoTieto = [];
      svc.tables.Paikka.push(place(11, 'level', 'Toinen'));
    },
  });
  t.after(() => teardown(h));
  assert.equal(h.gladys.fake.discoveredDevices.length, 0);
  h.svc.tables.VedenkTasoTieto = [datum(10, 'N2000', 7025)];
  await advance(h, DAY + 10 * MIN);
  assert.deepEqual(
    h.gladys.fake.discoveredDevices[0].features.map((f) => f.external_id.split(':').at(-1)),
    ['level-n2000', 'observed'],
  );
});

test('a height system that vanishes from the answer never replaces the known one', async (t) => {
  const h = await setup({ config: { points: '10' } });
  t.after(() => teardown(h));
  h.svc.tables.VedenkTasoTieto = [];
  h.svc.tables.Vedenkorkeus.push(daily(10, '2027-01-08', 120, null));
  await advance(h, 7 * DAY + 10 * MIN);
  assert.equal(h.svc.count('VedenkTasoTieto'), 2);
  assert.equal(lastOf(h, 10, 'level-n2000'), 7145);
  assert.equal(h.gladys.fake.discoveredDevices[0].features.length, 2);
});

test('the day before the local zero is believed goes on across a restart', async (t) => {
  const fs = memFs();
  const options = {
    fs,
    config: { points: '10' },
    created: false,
    configure: (svc) => (svc.tables.VedenkTasoTieto = []),
  };
  const first = await setup(options);
  await advance(first, 12 * HOUR);
  await teardown(first);
  const h = await setup({ ...options, start: first.clock.now() });
  t.after(() => teardown(h));
  await advance(h, 11 * HOUR + 50 * MIN);
  assert.equal(h.svc.count('VedenkTasoTieto'), 0);
  await advance(h, 20 * MIN);
  assert.equal(h.svc.count('VedenkTasoTieto'), 1);
  assert.equal(h.app.state.datums.get(10)?.key, 'level-local');
});

test('N2000 missing from an answer that keeps N60: the level stays in N2000', async (t) => {
  const h = await setup({ config: { points: '10' } });
  t.after(() => teardown(h));
  h.svc.tables.VedenkTasoTieto = [datum(10, 'N60', 7000)];
  h.svc.tables.Vedenkorkeus.push(daily(10, '2027-01-08', 120, null));
  await advance(h, 7 * DAY + 10 * MIN);
  assert.equal(h.svc.count('VedenkTasoTieto'), 2);
  assert.equal(lastOf(h, 10, 'level-n2000'), 7145);
  assert.equal(lastOf(h, 10, 'observed'), '2027-01-08');
  assert.equal(h.gladys.fake.discoveredDevices[0].features.length, 2, 'no N60 feature');
  // Its correction is updated, and a better system is taken.
  h.app.noteDatum(10, { key: 'level-n2000', offset: 7026 });
  assert.equal(h.app.state.datums.get(10).offset, 7026);
  h.app.state.datums.set(10, { key: 'level-n60', offset: 7000 });
  h.app.noteDatum(10, { key: 'level-n2000', offset: 7025 });
  assert.equal(h.app.state.datums.get(10).key, 'level-n2000');
});

test('ice too weak to be measured replaces an older thickness, and says so', async (t) => {
  const h = await setup({ config: { points: '40' } });
  t.after(() => teardown(h));
  assert.equal(lastOf(h, 40, 'ice-thickness'), 22);
  h.svc.tables.Jaanpaksuus.push(daily(40, '2027-01-02', 0, 43));
  await advance(h, DAY + 10 * MIN);
  assert.equal(lastOf(h, 40, 'ice-thickness'), 0);
  assert.equal(lastOf(h, 40, 'observed'), '2027-01-02 (ice present, too weak to be measured)');
  const message = await action(h, 'test_connection');
  assert.match(message.en, /0 cm, 2027-01-02 \(ice present, too weak to be measured\)/);
  assert.match(message.fr, /0 cm, 2027-01-02 \(glace présente, trop faible pour être mesurée\)/);
  // Past 14 days the 0 may stay in Gladys: the text still says which 0 it is.
  await advance(h, 15 * DAY);
  assert.equal(
    lastOf(h, 40, 'observed'),
    '2027-01-02 (ice present, too weak to be measured; too old, not current)',
  );
});

test('0 cm really measured (flag 41) does not read like "ice too weak"', async (t) => {
  const h = await setup({
    config: { points: '40' },
    configure: (svc) => (svc.tables.Jaanpaksuus = [daily(40, '2026-12-30', 0, 41)]),
  });
  t.after(() => teardown(h));
  assert.equal(lastOf(h, 40, 'ice-thickness'), 0);
  assert.equal(lastOf(h, 40, 'observed'), '2026-12-30 (measured: no ice at this point)');
  assert.match(
    (await action(h, 'test_connection')).fr,
    /0 cm, 2026-12-30 \(mesuré : aucune glace à ce point\)/,
  );
});

test('a measurement is published once: not each day, not at a reconnection nor a restart', async (t) => {
  const fs = memFs();
  const first = await setup({ fs, config: { points: '40' } });
  assert.equal(sentOf(first, 40, 'ice-thickness').length, 1);
  await advance(first, 45 * HOUR);
  await reconnect(first);
  await advance(first, HOUR - 5 * MIN);
  assert.equal(sentOf(first, 40, 'ice-thickness').length, 1);
  assert.equal(sentOf(first, 40, 'observed').length, 1);
  const devices = first.gladys.fake.devices;
  await teardown(first);
  const second = await setup({
    fs,
    devices,
    start: first.clock.now(),
    config: { points: '40' },
    created: false,
  });
  t.after(() => teardown(second));
  assert.equal(second.gladys.fake.states.length, 0, 'Gladys already holds both');
  // A new measurement is published at once, as new.
  second.svc.tables.Jaanpaksuus.push(daily(40, '2027-01-03', 25, 41));
  await advance(second, DAY + 10 * MIN);
  assert.equal(sentOf(second, 40, 'ice-thickness').at(-1).state, 25);
  assert.equal(sentOf(second, 40, 'ice-thickness').at(-1).created_at, undefined);
});

test('a value still current is refreshed before the 48 h of the dashboard, never as new', async (t) => {
  const h = await setup({ config: { points: '40' } });
  t.after(() => teardown(h));
  const feature = h.gladys.fake.devices[0].features.find((f) => f.category === 'distance-sensor');
  for (let i = 0; i < 12; i += 1) {
    await advance(h, DAY);
    const age = h.clock.now() - Date.parse(feature.last_value_changed);
    assert.ok(age < 48 * HOUR, `hidden by the dashboard after ${age / HOUR} h`);
  }
  const [, ...refreshes] = sentOf(h, 40, 'ice-thickness');
  assert.equal(refreshes.length, 6, 'one per 46 hours in 12 days');
  for (const s of refreshes) assert.ok(s.created_at, 'dated: the core runs no scene for it');
  assert.equal(sentOf(h, 40, 'observed').length, 1, 'a text never expires in Gladys');
  // Past 14 days: no refresh any more, the dashboard stops showing the number.
  await advance(h, 5 * DAY);
  assert.ok(sentOf(h, 40, 'ice-thickness').length <= 8);
  assert.ok(h.clock.now() - Date.parse(feature.last_value_changed) > 48 * HOUR);
});

test('a publication refused by Gladys is tried again; a device created again gets its values', async (t) => {
  const h = await setup({ config: { points: '40' }, created: false });
  t.after(() => teardown(h));
  const [device] = h.gladys.fake.discoveredDevices;
  const publish = h.gladys.publishStates.bind(h.gladys);
  h.gladys.publishStates = async () => {
    throw new Error('gladys down');
  };
  await h.gladys.fake.deviceCreated(device);
  assert.equal(h.gladys.fake.states.length, 0);
  h.gladys.publishStates = publish;
  await advance(h, 2 * MIN);
  assert.equal(h.gladys.fake.states.length, 2);
  await h.gladys.fake.deviceDeleted(device);
  await h.gladys.fake.deviceCreated(device);
  assert.equal(h.gladys.fake.states.length, 4);
});

test('nothing is published for a device the user did not create', async (t) => {
  const h = await setup({ created: false });
  t.after(() => teardown(h));
  await advance(h, HOUR);
  assert.equal(h.gladys.fake.discoveredDevices.length, 4);
  assert.equal(h.gladys.fake.states.length, 0);
});

test('a clock late after a restart: nothing said "too old", nothing published, and it is explained', async (t) => {
  const fs = memFs();
  const first = await setup({ fs });
  const devices = first.gladys.fake.devices;
  await teardown(first);
  const h = await setup({ fs, devices, start: NOON, wallShift: -3 * DAY, created: false });
  t.after(() => teardown(h));
  assert.equal(h.svc.count(), 0, 'no read is due');
  assert.equal(h.gladys.fake.states.length, 0);
  assert.equal(h.gladys.fake.discoveredDevices.length, 4);
  assert.match(status(h).message.en, /clock of this machine looks late.*: 10, 20, 30, 40\)/);
  assert.doesNotMatch(status(h).message.en, /No recent value for/);
  assert.match((await action(h, 'test_connection')).fr, /jour à venir : l'horloge/);
  // The next read brings the clock of the service: back to normal.
  await advance(h, 6 * HOUR + 10 * MIN);
  assert.equal(h.app.isCurrent(10), true);
  assert.equal(status(h).connected, true);
  assert.equal(
    h.gladys.fake.states.some((s) => /too old/.test(s.text ?? '')),
    false,
  );
});

test('a value too old is no longer current: 3 days (daily values), 14 days (ice)', async (t) => {
  const h = await setup();
  t.after(() => teardown(h));
  const levels = () =>
    h.gladys.fake.states.filter((s) => s.device_feature_external_id.endsWith(':level-n2000'))
      .length;
  // 2027-01-03 23:5x in Finland: still current.
  await advance(h, 2 * DAY + 9 * HOUR + 55 * MIN);
  assert.equal(h.app.isCurrent(10), true);
  await advance(h, 10 * MIN);
  assert.equal(h.app.isCurrent(10), false);
  assert.equal(h.app.isCurrent(40), true);
  const before = levels();
  assert.equal(lastOf(h, 10, 'observed'), '2026-12-31 (incomplete day; too old, not current)');
  assert.equal(status(h).connected, true, 'the ice is still current');
  assert.match(status(h).message.en, /No recent value for: 10, 20, 30/);
  await advance(h, 9 * DAY + 23 * HOUR);
  assert.equal(h.app.isCurrent(40), true);
  await advance(h, HOUR);
  assert.equal(h.app.isCurrent(40), false);
  assert.equal(status(h).connected, false);
  await reconnect(h);
  assert.equal(levels(), before, 'never published again, not even by a reconnection');
});

test('an older day never replaces a newer one; the value of a day is refined', async (t) => {
  const h = await setup({ config: { points: '10' } });
  t.after(() => teardown(h));
  h.svc.tables.Vedenkorkeus = [daily(10, '2026-12-30', 110, null)];
  await advance(h, 6 * HOUR + MIN);
  assert.equal(lastOf(h, 10, 'level-n2000'), 7137);
  h.svc.tables.Vedenkorkeus = [daily(10, '2026-12-31', 115, null)];
  await advance(h, 6 * HOUR + MIN);
  assert.equal(lastOf(h, 10, 'level-n2000'), 7140);
  assert.equal(lastOf(h, 10, 'observed'), '2026-12-31');
});

for (const [name, answer] of [
  ['an HTML page', () => json('<!DOCTYPE html><html></html>')],
  ['a truncated JSON', () => json('{"odata.metadata":"x#Vedenkorkeus","value":[{"Pai')],
  ['an empty body', () => json('')],
  ['another table', () => json(envelope('Lippu', []))],
  ['a 404', fail(404)],
  ['a 500', fail(500)],
]) {
  test(`${name}: the values and the devices stay, nothing is published`, async (t) => {
    const h = await setup();
    t.after(() => teardown(h));
    everything(h.svc, answer);
    const states = h.gladys.fake.states.length;
    await advance(h, 6 * HOUR + 2 * MIN);
    assert.ok(h.svc.count('Vedenkorkeus') > 1);
    assert.equal(h.gladys.fake.states.length, states);
    assert.equal(h.gladys.fake.discoveredDevices.length, 4);
    assert.equal(h.app.isCurrent(10), true);
    assert.equal(status(h).connected, true);
    assert.doesNotMatch(status(h).message.en, /No read has worked/, 'a short failure is not shown');
  });
}

test('an empty or incomplete list of points keeps the one known', async (t) => {
  const h = await setup();
  t.after(() => teardown(h));
  for (const answer of [
    () => json(envelope('Paikka', [], { 'odata.count': '0' })),
    (call) =>
      json(
        envelope('Paikka', call.query.$skip === '0' ? [place(10, 'level', 'X')] : [], {
          'odata.count': '900',
        }),
      ),
    () => json(envelope('Paikka', [{ Paikka_Id: 'x' }], { 'odata.count': '1' })),
  ]) {
    h.svc.override.Paikka = answer;
    await finish(h, h.app.read('list'));
    assert.equal(h.app.errors.get('list'), 'answer');
    assert.equal(h.app.state.list.size, 4);
  }
  assert.doesNotMatch(status(h).message.en, /No longer in the list/);
});

test('a point withdrawn from the list: said, no longer read, its device kept', async (t) => {
  const h = await setup();
  t.after(() => teardown(h));
  h.svc.tables.Paikka.find((p) => p.Paikka_Id === 40).Tila_Id = 2;
  await advance(h, 7 * DAY + 10 * MIN);
  const ice = h.svc.count('Jaanpaksuus');
  assert.match(status(h).message.en, /No longer in the list of points that measure.*: 40\./);
  assert.equal(h.gladys.fake.discoveredDevices.length, 4);
  await advance(h, 2 * DAY);
  assert.equal(h.svc.count('Jaanpaksuus'), ice);
});

test('a table that fails never stops the others, and backs off up to its interval', async (t) => {
  const h = await setup();
  t.after(() => teardown(h));
  h.svc.override.Vedenkorkeus = fail(500);
  await advance(h, DAY);
  const at = h.svc.calls.filter((c) => c.table === 'Vedenkorkeus').map((c) => c.at);
  const gaps = at.slice(2).map((x, i) => Math.round((x - at[i + 1]) / MIN));
  assert.deepEqual(gaps, [10, 20, 40, 80, 160, 320, 360]);
  assert.equal(h.svc.count('Virtaama'), 5, 'at 0, 6, 12, 18 and 24 hours');
  assert.match(status(h).message.en, /No read has worked for more than 6 hours \(water level\)/);
  assert.equal(status(h).connected, true, 'the other tables answer');
});

test('an outage is shown after 3 failures and 6 hours, then lifted; no value is lost', async (t) => {
  const h = await setup();
  t.after(() => teardown(h));
  await advance(h, DAY - HOUR);
  everything(h.svc, offline);
  await advance(h, 2 * HOUR);
  assert.equal(status(h).connected, true);
  await advance(h, 7 * HOUR);
  assert.equal(status(h).connected, false);
  assert.match(status(h).message.fr, /Aucune lecture n'a réussi depuis plus de 6 heures/);
  h.svc.override = {};
  h.svc.tables.Virtaama.push(daily(20, '2027-01-02', '15', null));
  await advance(h, 7 * HOUR);
  assert.equal(status(h).connected, true);
  assert.equal(lastOf(h, 20, 'flow'), 15);
});

test('a total outage is shown after 6 hours even when the daily tables were not due', async (t) => {
  const h = await setup({ config: { points: '10, 40' } });
  t.after(() => teardown(h));
  await advance(h, HOUR);
  everything(h.svc, fail(503));
  await advance(h, 10 * HOUR);
  assert.equal(h.svc.count('Jaanpaksuus'), 1, 'the ice was not due');
  assert.equal(status(h).connected, true);
  await advance(h, HOUR + 5 * MIN);
  assert.equal(h.svc.count('Jaanpaksuus'), 1);
  assert.equal(status(h).connected, false);
  assert.match(status(h).message.en, /more than 6 hours \(water level\)/);
});

test('one table down for long, the other answers: still connected after a restart', async (t) => {
  const fs = memFs();
  const down = { fs, config: { points: '10, 20' } };
  const first = await setup(down);
  first.svc.override.Vedenkorkeus = fail(500);
  await advance(first, 13 * HOUR);
  assert.equal(status(first).connected, true);
  const devices = first.gladys.fake.devices;
  await teardown(first);
  const h = await setup({
    ...down,
    devices,
    created: false,
    start: first.clock.now(),
    configure: (svc) => (svc.override.Vedenkorkeus = fail(500)),
  });
  t.after(() => teardown(h));
  assert.equal(h.svc.count('Virtaama'), 0);
  assert.match(status(h).message.en, /No read has worked.*\(water level\)/);
  assert.equal(status(h).connected, true);
});

test('6 hours with only two failures are not an outage yet', async (t) => {
  const h = await setup({ config: { points: '10' } });
  t.after(() => teardown(h));
  h.svc.override.Vedenkorkeus = () => json({}, 429, { 'retry-after': String(6 * 3600) });
  await advance(h, 12 * HOUR + 2 * MIN);
  const { failures, sinceMono } = h.app.reads.get('level');
  assert.equal(failures, 2);
  assert.ok(h.app.monotonic() - sinceMono >= 6 * HOUR);
  assert.equal(status(h).connected, true);
  assert.doesNotMatch(status(h).message.en, /No read has worked/);
  await advance(h, 6 * HOUR);
  assert.match(status(h).message.en, /No read has worked/);
  assert.equal(status(h).connected, false);
});

test('the host down: two tables tried, the round stops, the others wait too', async (t) => {
  const h = await setup({ configure: (svc) => everything(svc, offline) });
  t.after(() => teardown(h));
  assert.equal(h.svc.count(), 1, 'without the list, nothing else can be read');
  assert.match(status(h).message.en, /Last read of the list of points failed \(network error\)/);
  h.svc.override.Paikka = undefined;
  await advance(h, 11 * MIN);
  assert.equal(h.svc.count(), 4, 'the list, then two tables');
  await advance(h, 5 * MIN);
  assert.equal(h.svc.count(), 4);
});

test('a 429 pauses every table for its Retry-After, kept across a restart', async (t) => {
  const fs = memFs();
  const h = await setup({ fs });
  h.svc.override.Vedenkorkeus = () => json({}, 429, { 'retry-after': '7200' });
  await advance(h, 6 * HOUR + MIN);
  assert.equal(h.svc.count('Vedenkorkeus'), 2);
  assert.equal(h.svc.count('Virtaama'), 1, 'nothing else is asked');
  assert.match(status(h).message.en, /asked to slow down: paused until 2027-01-01 22:0\d/);
  await teardown(h);
  const again = await setup({ fs, start: h.clock.now() + MIN, created: false });
  t.after(() => teardown(again));
  await advance(again, HOUR + 50 * MIN);
  assert.equal(again.svc.count(), 0);
  const message = await action(again, 'search_points', { query: 'testi' });
  assert.match(message.en, /- 20: Testikoski/, 'the list kept in /data answers');
  await advance(again, 15 * MIN);
  assert.equal(again.svc.count('Virtaama'), 1);
});

test('wrong entries are said, never guessed', async (t) => {
  const h = await setup({ config: { points: '10, 999, Testijärvi' } });
  t.after(() => teardown(h));
  assert.match(status(h).message.en, /Not a point number: Testijärvi\./);
  assert.match(status(h).message.en, /Unknown point number\(s\): 999\./);
  const message = await action(h, 'test_connection');
  assert.match(message.en, /- 999: unknown/);
});

test('no point: a clear status, no call', async (t) => {
  const h = await setup({ config: { points: '' } });
  t.after(() => teardown(h));
  await advance(h, HOUR);
  assert.equal(h.svc.count(), 0);
  assert.equal(status(h).connected, false);
  assert.match(status(h).message.en, /No point chosen/);
  assert.match((await action(h, 'test_connection')).fr, /Aucun point choisi/);
});

test('search: by lake or place without accents, the nearest first; the list read once', async (t) => {
  const h = await setup({
    config: { points: '' },
    houses: [
      { id: 'x', name: 'No position', selector: 'x', latitude: null, longitude: null },
      { id: 'h', name: 'Home', selector: 'h', latitude: 60.5001, longitude: 24 },
    ],
    configure: (svc) =>
      svc.tables.Paikka.push(
        place(50, 'ice', 'Pohjoinen', { KoordLat: '690000', JarviNimi: 'Testijärvi' }),
        place(51, 'ice', 'Etelä', { KoordLat: '603000', Tila_Id: 3 }),
        place(52, 'ice', 'Lopetettu testijärvi', { Tila_Id: 2 }),
      ),
  });
  t.after(() => teardown(h));
  const found = await action(h, 'search_points', { query: 'TESTIJARVI' });
  const ids = [...found.en.matchAll(/^- (\d+):/gm)].map((m) => Number(m[1]));
  assert.deepEqual(ids.sort(), [10, 30, 40, 50]);
  assert.match(found.en, /- 50: Pohjoinen \(Testikunta, 945 km\), ice thickness$/m);
  assert.ok(found.en.indexOf('- 40:') < found.en.indexOf('- 50:'));
  assert.match(found.en, /never a safety advice/);
  const nearest = await action(h, 'search_points', { query: ' ' });
  assert.match(nearest.fr, /- 10 : Testijärvi, Ranta \(Testikunta, 111 km\), niveau d'eau/);
  assert.doesNotMatch(nearest.fr, /- 51 :/, 'the nearest leave out irregular points');
  assert.match(
    (await action(h, 'search_points', { query: 'etela' })).en,
    /- 51: .*irregular measurements/,
  );
  assert.match((await action(h, 'search_points', { query: 'zzz' })).fr, /« zzz »/);
  assert.equal(h.svc.count('Paikka'), 1);
  const texts = JSON.stringify([h.logger.lines, h.svc.calls, h.fs.state(STATE_PATH)]);
  assert.doesNotMatch(texts, /60\.5001/, 'the position of the house stays in memory');
});

test('search: more than 15 matches are counted, without a house by name', async (t) => {
  const h = await setup({
    config: { points: '' },
    configure: (svc) =>
      (svc.tables.Paikka = Array.from({ length: 1100 }, (_, i) =>
        place(1000 + i, 'level', `Järvi ${String(i).padStart(4, '0')}`),
      )),
  });
  t.after(() => teardown(h));
  const message = await action(h, 'search_points', { query: 'jarvi' });
  assert.match(message.en, /- 1000: Järvi 0000 \(Testikunta\), water level/);
  assert.match(message.en, /… and 1085 more\./);
  assert.equal(h.svc.count('Paikka'), 3, 'three pages of 500');
  assert.match((await action(h, 'search_points', {})).en, /need the location of your house/);
});

test('search while the list cannot be read: said, and not asked again at each click', async (t) => {
  const h = await setup({
    config: { points: '' },
    configure: (svc) => (svc.override.Paikka = fail(503)),
  });
  t.after(() => teardown(h));
  for (let i = 0; i < 3; i += 1) {
    assert.match((await action(h, 'search_points', { query: 'a' })).en, /could not be read/);
  }
  assert.equal(h.svc.count('Paikka'), 1);
});

test('getConfig failing in connected: an error status, a spaced retry, then the start', async (t) => {
  const h = await setup({ created: false });
  t.after(() => teardown(h));
  const calls = h.svc.count();
  const original = h.gladys.getConfig.bind(h.gladys);
  let fails = 1;
  h.gladys.getConfig = async () => {
    if (fails > 0) {
      fails -= 1;
      throw new Error('gladys down');
    }
    return original();
  };
  h.app.pause();
  await h.app.connect(() => h.gladys.getConfig());
  assert.equal(status(h).connected, false);
  assert.match(status(h).message.en, /configuration could not be read from Gladys/);
  await advance(h, 59_000);
  assert.equal(h.app.interval, undefined);
  await advance(h, 2_000);
  assert.ok(h.app.interval !== undefined, 'started after the retry');
  assert.equal(status(h).connected, true);
  assert.equal(h.svc.count(), calls);
});

test('a stop while the configuration is read: nothing starts after it', async (t) => {
  for (const outcome of ['read', 'refused']) {
    const h = await setup();
    t.after(() => h.svc.restore());
    const calls = h.svc.count();
    let answer;
    const connecting = h.app.connect(
      () =>
        new Promise((resolve, reject) => {
          answer = () =>
            outcome === 'read' ? resolve({ points: '10' }) : reject(new Error('gladys down'));
        }),
    );
    await settle(h);
    await finish(h, h.app.stop());
    const said = h.gladys.fake.requests.length;
    answer();
    await finish(h, connecting);
    await h.clock.advance(3 * DAY);
    assert.equal(h.svc.count(), calls, outcome);
    assert.equal(h.clock.pending, 0, 'no timer left');
    assert.equal(h.gladys.fake.requests.length, said, 'nothing said to Gladys');
  }
});

test('disconnected from Gladys: the reads stop, and start again with it', async (t) => {
  const h = await setup();
  t.after(() => teardown(h));
  const calls = h.svc.count();
  await h.gladys.disconnect();
  await advance(h, DAY);
  assert.equal(h.svc.count(), calls);
  await finish(h, h.gladys.connect());
  assert.ok(h.svc.count() > calls);
});

test('a start overtaken by a newer one leaves no timer behind', async (t) => {
  const h = await setup({ config: { points: '' }, created: false });
  t.after(() => h.svc.restore());
  const first = h.app.start({ points: '10' });
  const second = h.app.start({ points: '20' });
  await finish(h, Promise.all([first, second]));
  await settle(h);
  assert.deepEqual(h.app.ids, [20]);
  await finish(h, h.app.stop());
  assert.equal(h.clock.pending, 0, 'one interval, cleared by the stop');
});

test('/data readable again later never undoes what was read meanwhile', async (t) => {
  const at = NOON - 30 * DAY;
  const fs = memFs({
    [STATE_PATH]: JSON.stringify({
      v: 1,
      reads: ['list', 'datums', 'level'].map((key) => [key, { at, ok: true }]),
      points: [[10, ['level', 'Old', '', '', 61, 24, 0]]],
      readings: [[10, { day: '2026-12-01', value: 1, note: null }]],
    }),
  });
  fs.fail.open = 'EIO';
  const h = await setup({ fs, config: { points: '10' }, created: false });
  t.after(() => teardown(h));
  await advance(h, HOUR + 5 * MIN);
  const calls = h.svc.count();
  assert.equal(h.svc.count('Vedenkorkeus'), 1);
  fs.fail = {};
  await advance(h, 5 * MIN);
  assert.equal(h.store.state, 'ok');
  assert.equal(h.svc.count(), calls, 'the reads of this process count, not the older ones');
  assert.equal(h.app.state.readings.get(10).day, '2026-12-31');
});

test('/data lost: the features of the devices already created are still declared', async (t) => {
  const first = await setup();
  const devices = first.gladys.fake.devices;
  await teardown(first);
  const h = await setup({
    devices,
    created: false,
    configure: (svc) => {
      for (const table of VALUE_TABLES) svc.tables[table] = [];
    },
  });
  t.after(() => teardown(h));
  assert.deepEqual(
    h.gladys.fake.discoveredDevices.map((d) => d.features.length),
    [2, 2, 2, 2],
  );
});

test('the features declared are in /data at once, without waiting for a stop', async (t) => {
  const h = await setup({ created: false });
  t.after(() => teardown(h));
  assert.deepEqual(h.fs.state(STATE_PATH).known, [
    [10, ['level-n2000', 'observed']],
    [20, ['flow', 'observed']],
    [30, ['water-temperature', 'observed']],
    [40, ['ice-thickness', 'observed']],
  ]);
});

test('two calls are a second apart at least', async (t) => {
  const h = await setup();
  t.after(() => teardown(h));
  const at = h.svc.calls.map((c) => c.at);
  assert.equal(at.length, 6);
  for (let i = 1; i < at.length; i += 1) assert.ok(at[i] - at[i - 1] >= 1_000, `${i}`);
});

test('an ice thickness measured 14 days ago is asked for, and current', async (t) => {
  const h = await setup({
    config: { points: '40' },
    configure: (svc) => (svc.tables.Jaanpaksuus = [daily(40, '2026-12-18', 9, 41)]),
  });
  t.after(() => teardown(h));
  assert.equal(lastOf(h, 40, 'ice-thickness'), 9);
});

test('two searches at once read the list once', async (t) => {
  const h = await setup({ config: { points: '' } });
  t.after(() => teardown(h));
  const both = [1, 2].map(() => h.gladys.fake.action('search_points', { query: 'testi' }));
  for (const answer of await finish(h, Promise.all(both))) {
    assert.match(answer.data.message.en, /- 20: Testikoski/);
  }
  assert.equal(h.svc.count('Paikka'), 1);
});

test('a server Date more than 7 days away is not believed', async (t) => {
  const near = await setup({ wallShift: 6 * DAY });
  assert.equal(near.app.isCurrent(20), true);
  await teardown(near);
  const far = await setup({ wallShift: 8 * DAY });
  t.after(() => teardown(far));
  assert.equal(far.app.skew, 0);
  assert.equal(far.app.isCurrent(20), false);
});

test('a wrong container clock: the age of the data follows the server Date', async (t) => {
  const h = await setup({ wallShift: 5 * DAY });
  t.after(() => teardown(h));
  assert.equal(h.app.isCurrent(20), true);
  assert.equal(lastOf(h, 20, 'observed'), '2026-12-31');
});

test('/data keeps only the configured points', async (t) => {
  const fs = memFs();
  const h = await setup({ fs });
  t.after(() => teardown(h));
  await h.gladys.fake.configUpdated({ points: '10' });
  await advance(h, 7 * HOUR);
  const saved = fs.state(STATE_PATH);
  for (const key of ['points', 'readings', 'datums', 'known']) {
    assert.deepEqual(
      saved[key].map(([id]) => id),
      [10],
      key,
    );
  }
  assert.deepEqual(saved.attempted, [10]);
  assert.equal(saved.list.length, 4);
});

test('the features of a device survive a restart, even without a current value', async (t) => {
  const fs = memFs();
  const first = await setup({ fs, created: false });
  await teardown(first);
  const second = await setup({ fs, created: false, start: NOON + 30 * DAY });
  t.after(() => teardown(second));
  assert.deepEqual(
    second.gladys.fake.discoveredDevices.map((d) => d.features.length),
    [2, 2, 2, 2],
  );
});

test('after stop: no timer fires a request, even in the middle of a round', async (t) => {
  const h = await setup();
  t.after(() => h.svc.restore());
  h.clock.advance(6 * HOUR);
  for (let i = 0; i < 500 && h.svc.count('Vedenkorkeus') < 2; i += 1) await null;
  await finish(h, h.app.stop());
  const calls = h.svc.count();
  await h.clock.advance(3 * DAY);
  assert.equal(h.svc.count(), calls);
  assert.equal(h.clock.pending, 0, 'no timer left');
});

test('a stop between two pages of the list: the next page is not asked', async (t) => {
  const h = await setup({
    config: { points: '' },
    configure: (svc) =>
      (svc.tables.Paikka = Array.from({ length: 1100 }, (_, i) => place(1000 + i, 'level', 'J'))),
  });
  t.after(() => h.svc.restore());
  const reading = h.app.read('list');
  for (let i = 0; i < 500 && h.svc.count('Paikka') < 1; i += 1) await null;
  await finish(h, h.app.stop());
  await finish(h, reading);
  assert.equal(h.svc.count('Paikka'), 1);
});
