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
      ['Ice thickness – Testijärvi, Selkä', ['ice-thickness', 'observed']],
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
  const states = h.gladys.fake.states.length;
  await finish(
    h,
    h.app.connect(() => h.gladys.getConfig()),
  );
  assert.ok(h.gladys.fake.states.length > states, 'the current values are sent again');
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
  const [device] = h.gladys.fake.discoveredDevices;
  assert.equal(device.features[0].name, 'Water level (cm, local gauge zero)');
  assert.equal(h.app.valuesOf(10).get('level-local').state, 112);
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

test('ice too weak to be measured replaces an older thickness, and says so', async (t) => {
  const h = await setup({ config: { points: '40' } });
  t.after(() => teardown(h));
  assert.equal(lastOf(h, 40, 'ice-thickness'), 22);
  h.svc.tables.Jaanpaksuus.push(daily(40, '2027-01-02', 0, 43));
  await advance(h, DAY + 10 * MIN);
  assert.equal(lastOf(h, 40, 'ice-thickness'), 0);
  assert.equal(lastOf(h, 40, 'observed'), '2027-01-02 (ice too weak to be measured)');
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
  assert.equal(lastOf(h, 10, 'observed'), '2026-12-31 (too old, not current)');
  assert.equal(status(h).connected, true, 'the ice is still current');
  assert.match(status(h).message.en, /No recent value for: 10, 20, 30/);
  await advance(h, 9 * DAY + 23 * HOUR);
  assert.equal(h.app.isCurrent(40), true);
  await advance(h, HOUR);
  assert.equal(h.app.isCurrent(40), false);
  assert.equal(status(h).connected, false);
  await finish(
    h,
    h.app.connect(() => h.gladys.getConfig()),
  );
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
