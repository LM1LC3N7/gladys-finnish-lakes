// -----------------------------------------------------------------------------
// The parsers and the values: strict numbers and days, height systems, flags,
// Finnish calendar days, hostile rows.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import './helpers/coreConstants.js';
import { createFakeGladys } from '@gladysassistant/integration-sdk/testing';
import { normalizeConfig, parsePoints, pointId, searchable } from '../src/config.js';
import { PUBLISHED_FLAGS } from '../src/constants.js';
import {
  ageInDays,
  byDistance,
  cleanText,
  dayBefore,
  dayOf,
  deviceOf,
  decimal,
  degrees,
  distanceKm,
  finnishTime,
  isFresh,
  parseDatums,
  parsePointList,
  parseReadings,
  searchPoints,
  valuesOf,
} from '../src/model.js';
import { daily, datum, place } from './helpers/syke.js';

const NOW = Date.UTC(2027, 0, 1, 12, 0);

test('configuration: numbers only, duplicates once, bounded interval', () => {
  assert.deepEqual(parsePoints(' 527, 1708;2521\n527 foo -3 1.5 0'), {
    ids: [527, 1708, 2521],
    invalid: ['foo', '-3', '1.5', '0'],
  });
  assert.equal(pointId('12345678'), null);
  assert.equal(pointId('0527'), null);
  const hours = (v) => normalizeConfig({ poll_hours: v }).pollHours;
  assert.deepEqual(['', ' ', null, 'x', NaN, 1, 99, '4'].map(hours), [6, 6, 6, 6, 6, 3, 24, 4]);
  assert.deepEqual(normalizeConfig(null), { ids: [], invalid: [], pollHours: 6 });
  assert.equal(searchable('Näsijärvi, Ylä–Åland'), 'nasijarvi yla aland');
});

test('numbers are strict: a text, an empty value or null is never 0', () => {
  assert.equal(decimal('14.01'), 14.01);
  assert.equal(decimal('-0.3'), -0.3);
  assert.equal(decimal(5), 5);
  for (const bad of ['', ' ', null, undefined, '1e3', '1,5', '0x10', 'NaN', true, [], NaN]) {
    assert.equal(decimal(bad), null, String(bad));
  }
});

test('days: a real calendar day, nothing looser', () => {
  assert.equal(dayOf('2026-12-31T00:00:00'), '2026-12-31');
  assert.equal(dayOf('2026-12-31'), '2026-12-31');
  for (const bad of [
    '2026-02-30T00:00:00',
    '31.12.2026',
    '',
    null,
    20261231,
    '2026-12-31T00:00Z x',
  ]) {
    assert.equal(dayOf(bad), null, String(bad));
  }
});

test('ages are Finnish calendar days, across midnight and daylight saving', () => {
  // 21:59 UTC is 23:59 in Finland, 22:00 UTC the next day.
  assert.equal(ageInDays('2026-12-31', Date.UTC(2026, 11, 31, 21, 59)), 0);
  assert.equal(ageInDays('2026-12-31', Date.UTC(2026, 11, 31, 22, 0)), 1);
  // Summer time: 21:00 UTC is already the next day; the night of the change is one day.
  assert.equal(ageInDays('2027-06-01', Date.UTC(2027, 5, 1, 21, 0)), 1);
  assert.equal(ageInDays('2027-03-27', Date.UTC(2027, 2, 28, 12, 0)), 1);
  assert.equal(ageInDays('2027-01-02', NOW), -1);
  assert.equal(dayBefore(NOW, 6), '2026-12-26');
  assert.equal(finnishTime(NOW), '2027-01-01 14:00');
  assert.equal(finnishTime(NaN), '?');
});

test('freshness: 3 days for the daily values, 14 for the ice, never a day to come', () => {
  const at = (day) => ({ day, value: 1, note: null });
  assert.equal(isFresh('level', at('2026-12-29'), NOW), true);
  assert.equal(isFresh('level', at('2026-12-28'), NOW), false);
  assert.equal(isFresh('ice', at('2026-12-18'), NOW), true);
  assert.equal(isFresh('ice', at('2026-12-17'), NOW), false);
  assert.equal(isFresh('flow', at('2027-01-02'), NOW), false);
  assert.equal(isFresh('flow', undefined, NOW), false);
});

test('the list of points: what each measures, degrees, malformed rows left out', () => {
  const points = parsePointList([
    place(1, 'ice', ' Järvi\u0000  A ', { KoordLat: '613602', KoordLong: '292923' }),
    place(1, 'level', 'duplicate'),
    place(2, 'level', null, { KoordLat: '616602', Tila_Id: 3, JarviNimi: 'Lampi' }),
    { ...place(3, 'flow', 'x'), Suure_Id: 7 },
    { Paikka_Id: '__proto__', Suure_Id: 1 },
    null,
    'x',
  ]);
  assert.deepEqual([...points.keys()], [1, 2]);
  assert.equal(points.get(1).name, 'Järvi A');
  assert.equal(points.get(1).lat, 61.6006);
  assert.equal(points.get(1).irregular, false);
  assert.equal(points.get(2).lat, null, '66 minutes');
  assert.equal(points.get(2).irregular, true);
  assert.equal(degrees('61.5'), null);
  assert.equal(cleanText(5), '');
  assert.deepEqual(
    searchPoints([...points.values()], 'lampi').map((p) => p.id),
    [2],
  );
  assert.deepEqual(
    byDistance([...points.values()], { lat: 61, lon: 29 }).map(({ km }) => km === null),
    [false, true],
    'a point without a position comes last',
  );
});

test('height systems: N2000 first, then N60, N43, NN, LN, else the local zero', () => {
  const pick = (...rows) => parseDatums(rows, [1]).get(1);
  assert.deepEqual(pick(datum(1, 'NN', 1), datum(1, 'N60', 2), datum(1, 'N2000', 0)), {
    key: 'level-n2000',
    offset: 0,
  });
  assert.equal(pick(datum(1, 'N43', 3), datum(1, 'N60', 2)).key, 'level-n60');
  assert.equal(pick(datum(1, 'NN', 3), datum(1, 'N43', 2)).key, 'level-n43');
  assert.equal(pick(datum(1, 'LN', 3), datum(1, 'NN', 2)).key, 'level-nn');
  assert.equal(pick(datum(1, 'LN', 3)).key, 'level-ln');
  const local = { key: 'level-local', offset: 0 };
  assert.deepEqual(pick(), local);
  assert.deepEqual(
    pick(datum(1, 'X', 3), datum(1, 'N2000', null), datum(2, 'N2000', 5), null),
    local,
  );
});

test('readings: the newest day; empty, text, aberrant, unknown point or day to come left out', () => {
  const read = (quantity, rows) => parseReadings(quantity, rows, [1], NOW).get(1);
  assert.deepEqual(
    read('level', [daily(1, '2026-12-30', 5, null), daily(1, '2026-12-31', 7, 108)]),
    { day: '2026-12-31', value: 7, note: 'incomplete' },
  );
  for (const bad of [
    daily(1, '2026-12-31', null, null),
    daily(1, '2026-12-31', '', null),
    daily(1, '2026-12-31', 'ice', null),
    daily(1, '2026-12-31', 99_999_999, null),
    daily(1, '2027-01-02', 5, null),
    daily(2, '2026-12-31', 5, null),
    { ...daily(1, 'x', 5, null) },
    null,
    [],
  ]) {
    assert.equal(read('level', [bad]), undefined, JSON.stringify(bad));
  }
  assert.equal(
    read('flow', [daily(1, '2026-12-31', '-1', null)]),
    undefined,
    'a flow is not negative',
  );
  assert.equal(read('temperature', [daily(1, '2026-12-31', '41')]), undefined);
  assert.equal(
    read('temperature', [daily(1, '2026-12-31', '0.0')]).value,
    0,
    'a real 0 is a value',
  );
});

test('a row of a point that was not asked for is ignored', () => {
  const rows = [daily(1, '2026-12-31', 5, null), daily(2, '2026-12-31', 6, null)];
  assert.deepEqual([...parseReadings('level', rows, [1], NOW).keys()], [1]);
});

test('flags: possibly wrong or simulated values are left out and counted', () => {
  const tally = {};
  const rows = [
    daily(1, '2026-12-31', 9, 4),
    daily(1, '2026-12-31', 9, 101),
    daily(1, '2026-12-30', 8, 1),
  ];
  assert.equal(parseReadings('level', rows, [1], NOW, tally).get(1).value, 8);
  assert.equal(tally.flags, 2);
  for (const flag of [4, 2, 101, 102, 107]) assert.ok(!PUBLISHED_FLAGS.has(flag));
  for (const flag of [null, 1, 3, 99, 108, 109, 111, 115, 116]) {
    const [reading] = parseReadings('level', [daily(1, '2026-12-31', 9, flag)], [1], NOW).values();
    assert.equal(reading?.value, 9, `flag ${flag}`);
  }
});

test('the distance between two places, along a meridian, a parallel and across', () => {
  const near = (a, b, km) => {
    const d = distanceKm({ lat: a[0], lon: a[1] }, { lat: b[0], lon: b[1] });
    assert.ok(Math.abs(d - km) < 0.5, `${d} km instead of ${km}`);
  };
  near([60, 24], [61, 24], 111.19);
  near([0, 0], [0, 1], 111.19);
  near([60, 24], [60, 25], 55.6);
  // Across, both terms count: the spherical law of cosines gives the same.
  near([60, 20], [70, 30], 1203.5);
});

test('ice: the total thickness only; "too weak" wins on the same day, whatever the order', () => {
  const read = (...rows) => parseReadings('ice', rows, [1], NOW).get(1);
  assert.equal(read(daily(1, '2026-12-30', 5, 37)), undefined, 'the snow is not the ice');
  const total = daily(1, '2026-12-30', 12, 41);
  const weak = daily(1, '2026-12-30', 3, 43);
  for (const rows of [
    [total, weak],
    [weak, total],
  ]) {
    assert.deepEqual(read(...rows), { day: '2026-12-30', value: 0, note: 'weak' });
  }
  const none = daily(1, '2026-12-30', 0, 41);
  assert.deepEqual(read(none), { day: '2026-12-30', value: 0, note: 'none' });
  assert.equal(read(none, weak).note, 'weak');
  assert.equal(read(total).note, null);
});

test('the names say the two meanings of 0: the feature, and the device Gladys shows instead', () => {
  const point = { id: 1, quantity: 'ice', name: 'Selkä', lake: '' };
  const device = deviceOf(createFakeGladys(), point, new Set(['ice-thickness']));
  assert.equal(
    device.features[0].name,
    'Ice thickness (cm; 0 = no ice or ice too weak to measure), not a safety advice',
  );
  assert.equal(device.name, 'Ice thickness (0 = no ice or too weak to measure) – Selkä');
});

test('the states of a point: the value while current, the day always, nothing without a system', () => {
  const level = { id: 1, quantity: 'level' };
  const reading = { day: '2026-12-31', value: 234, note: null };
  const n2000 = { key: 'level-n2000', offset: 9347 };
  assert.deepEqual(
    [...valuesOf(level, reading, n2000, NOW)],
    [
      ['level-n2000', { state: 9581 }],
      ['observed', { text: '2026-12-31' }],
    ],
  );
  assert.equal(valuesOf(level, reading, undefined, NOW).size, 0);
  assert.equal(valuesOf(level, undefined, n2000, NOW).size, 0);
  assert.deepEqual(
    [...valuesOf(level, { ...reading, day: '2026-12-01' }, n2000, NOW)],
    [['observed', { text: '2026-12-01 (too old, not current)' }]],
  );
});
