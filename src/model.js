// -----------------------------------------------------------------------------
// The answers of the hydrology interface -> points, height systems and
// readings, and the Gladys devices and states built from them. Pure: every
// instant is a parameter.
//
// Everything read from the network is data, never a key: the point numbers
// are checked and every lookup goes through a Map.
//
// A point:    { id, quantity, name, town, lake, lat, lon, irregular }
//   quantity  'level' | 'flow' | 'temperature' | 'ice': one per point.
// A datum:    { key, offset }: the height system of a level point; the level
//   in that system is the value read on the gauge plus `offset`, in cm.
// A reading:  { day, value, note }: `day` the Finnish calendar day
//   ("2026-12-31"), `note` null, 'incomplete' (some values of the day are
//   missing), 'weak' (ice in sight, too weak to be measured: the value is 0
//   but there IS ice) or 'none' (0 cm measured: no ice at this point).
// -----------------------------------------------------------------------------

import {
  DEVICE_FEATURE_CATEGORIES as CAT,
  DEVICE_FEATURE_TYPES as TYPES,
  DEVICE_FEATURE_UNITS as UNITS,
} from '@gladysassistant/integration-sdk';
import { pointId, searchable } from './config.js';
import {
  DATUMS,
  DEVICE_TYPE,
  FEATURES,
  FLAG_INCOMPLETE,
  ICE_TOTAL,
  ICE_WEAK,
  LEVEL_MAX,
  LEVEL_MIN,
  MAX_LIST_ENTRIES,
  PUBLISHED_FLAGS,
  QUANTITIES,
  TIME_ZONE,
} from './constants.js';

const DAY_MS = 24 * 60 * 60_000;

// --- Plain values ------------------------------------------------------------------

/** A printable string: control characters removed, trimmed, bounded. */
export function cleanText(value, max = 80) {
  if (typeof value !== 'string') {
    return '';
  }
  return [...value]
    .filter((c) => c.charCodeAt(0) >= 0x20 && c.charCodeAt(0) !== 0x7f)
    .join('')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

const own = (object, key) =>
  object && typeof object === 'object' && Object.hasOwn(object, key) ? object[key] : undefined;

/** A number, or a decimal written as a string ("14.01"); anything else ('' included) is null. */
export function decimal(value) {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }
  return typeof value === 'string' && /^-?[0-9]{1,9}(\.[0-9]{1,9})?$/.test(value)
    ? Number(value)
    : null;
}

const round = (value) => Math.round(value * 100) / 100;

/** A value of a quantity within what is believed, or null. */
export function believedValue(quantity, raw) {
  const value = decimal(raw);
  const { min = LEVEL_MIN, max = LEVEL_MAX } = QUANTITIES.get(quantity);
  return value !== null && value >= min && value <= max ? round(value) : null;
}

// --- Days and instants -------------------------------------------------------------

/** "2026-12-31T00:00:00" or "2026-12-31" (a real date) -> "2026-12-31", else null. */
export function dayOf(text) {
  const match = /^([0-9]{4}-[0-9]{2}-[0-9]{2})(T[0-9:.]{5,16})?$/.exec(
    typeof text === 'string' ? text : '',
  );
  if (!match) return null;
  const ms = Date.parse(`${match[1]}T00:00:00Z`);
  return Number.isFinite(ms) && new Date(ms).toISOString().startsWith(match[1]) ? match[1] : null;
}

const clock = new Intl.DateTimeFormat('en-GB', {
  timeZone: TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

/** An instant on the Finnish clocks, whatever the time zone of the container: "2027-01-01 14:05". */
export function finnishTime(ms) {
  if (!Number.isFinite(ms)) {
    return '?';
  }
  const p = Object.fromEntries(clock.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`;
}

/** The Finnish calendar day of an instant. */
export const finnishDay = (ms) => finnishTime(ms).slice(0, 10);

/** How many calendar days before the Finnish day of `now` (negative: in the future). */
export const ageInDays = (day, now) =>
  Math.round(
    (Date.parse(`${finnishDay(now)}T00:00:00Z`) - Date.parse(`${day}T00:00:00Z`)) / DAY_MS,
  );

/** The Finnish day `days` days before `now`. */
export const dayBefore = (now, days) =>
  new Date(Date.parse(`${finnishDay(now)}T00:00:00Z`) - days * DAY_MS).toISOString().slice(0, 10);

/**
 * How a reading stands at `now` (the clock of the source): 'current', 'old',
 * or 'ahead' when its day is still to come. Such a day is never stored (see
 * parseReadings), so 'ahead' means that the clock went back since (a machine
 * restarted without a battery): its age is unknown, not "too old".
 */
export function standingOf(quantity, reading, now) {
  const age = ageInDays(reading.day, now);
  if (age < 0) return 'ahead';
  return age <= QUANTITIES.get(quantity).freshDays ? 'current' : 'old';
}

/** A reading recent enough to be published as current. */
export const isFresh = (quantity, reading, now) =>
  Boolean(reading) && standingOf(quantity, reading, now) === 'current';

// --- The points --------------------------------------------------------------------

const QUANTITY_OF = new Map([...QUANTITIES].map(([key, q]) => [q.suure, key]));

/** Degrees, minutes, seconds without separators ("613602") -> decimal degrees, or null. */
export function degrees(text) {
  const match = /^([0-9]{2})([0-9]{2})([0-9]{2})$/.exec(typeof text === 'string' ? text : '');
  if (!match) return null;
  const [d, m, s] = match.slice(1).map(Number);
  return m < 60 && s < 60 ? Math.round((d + m / 60 + s / 3600) * 1e4) / 1e4 : null;
}

/** The rows of `Paikka` -> the points, by number; a malformed row is left out. */
export function parsePointList(rows) {
  const points = new Map();
  for (const row of rows.slice(0, MAX_LIST_ENTRIES)) {
    const id = pointId(own(row, 'Paikka_Id'));
    const quantity = QUANTITY_OF.get(own(row, 'Suure_Id'));
    if (id === null || !quantity || points.has(id)) continue;
    points.set(id, {
      id,
      quantity,
      name: cleanText(own(row, 'Nimi')),
      town: cleanText(own(row, 'KuntaNimi'), 40),
      lake: cleanText(own(row, 'JarviNimi')),
      lat: degrees(own(row, 'KoordLat')),
      lon: degrees(own(row, 'KoordLong')),
      // 1: continuous. Occasional, temporary or not extracted: may stay silent.
      irregular: own(row, 'Tila_Id') !== 1,
    });
  }
  return points;
}

/**
 * The rows of `VedenkTasoTieto` -> Map(id -> datum) for the level points
 * asked: N2000 when the source gives it, else the first known of N60, N43,
 * NN, LN, else the local zero of the gauge (the source lists no system).
 */
export function parseDatums(rows, ids) {
  const offsets = new Map(ids.map((id) => [id, new Map()]));
  for (const row of rows) {
    const system = own(row, 'TasoKoordinaatisto');
    const offset = own(row, 'Tasokorjaus');
    if (DATUMS.has(system) && Number.isInteger(offset)) {
      offsets.get(own(row, 'Paikka_Id'))?.set(system, offset);
    }
  }
  const datums = new Map();
  for (const [id, systems] of offsets) {
    const system = [...DATUMS.keys()].find((name) => systems.has(name));
    datums.set(
      id,
      system
        ? { key: DATUMS.get(system), offset: systems.get(system) }
        : { key: FEATURES.LEVEL_LOCAL, offset: 0 },
    );
  }
  return datums;
}

const SYSTEM_RANK = [...DATUMS.values(), FEATURES.LEVEL_LOCAL];

/** Is this height system at least as good as the known one (N2000 first, the local zero last)? */
export const asGoodAs = (datum, known) =>
  SYSTEM_RANK.indexOf(datum.key) <= SYSTEM_RANK.indexOf(known.key);

/** Kilometres between two places. */
export function distanceKm(a, b) {
  const rad = (x) => (x * Math.PI) / 180;
  const h =
    Math.sin(rad(b.lat - a.lat) / 2) ** 2 +
    Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lon - a.lon) / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** The points with their distance to `home` (null: unknown), the nearest first, else by name. */
export function byDistance(points, home) {
  return points
    .map((point) => ({
      point,
      km: home && point.lat !== null && point.lon !== null ? distanceKm(home, point) : null,
    }))
    .sort(
      (a, b) =>
        (a.km ?? Infinity) - (b.km ?? Infinity) || a.point.name.localeCompare(b.point.name, 'fi'),
    );
}

/** The points whose number, name, lake or town hold every word of the query. */
export function searchPoints(points, query) {
  const words = searchable(query).split(' ').filter(Boolean);
  if (words.length === 0) return [];
  return points.filter((p) => {
    const text = searchable(`${p.id} ${p.name} ${p.lake} ${p.town}`);
    return words.every((w) => text.includes(w));
  });
}

// --- The values --------------------------------------------------------------------

/**
 * The rows of a quantity -> Map(id -> the newest reading) for the points
 * asked. A day to come, a value that is not a number or not believable, a
 * flag that says "possibly wrong" or "simulated" are left out (the flags
 * are counted in `tally.flags`), never read as 0.
 */
export function parseReadings(quantity, rows, ids, now, tally = {}) {
  const wanted = new Set(ids);
  const readings = new Map();
  for (const row of rows) {
    const id = own(row, 'Paikka_Id');
    const day = dayOf(own(row, 'Aika'));
    const value = believedValue(quantity, own(row, 'Arvo'));
    if (!wanted.has(id) || !day || value === null || ageInDays(day, now) < 0) continue;
    let note = null;
    if (quantity === 'ice') {
      const flag = own(row, 'Lippu_Id');
      if (flag !== ICE_TOTAL && flag !== ICE_WEAK) continue;
      if (flag === ICE_WEAK) note = 'weak';
      else if (value === 0) note = 'none';
    } else if (quantity !== 'temperature') {
      const flag = own(row, 'Lippu_id') ?? null;
      if (!PUBLISHED_FLAGS.has(flag)) {
        tally.flags = (tally.flags ?? 0) + 1;
        continue;
      }
      if (flag === FLAG_INCOMPLETE) note = 'incomplete';
    }
    const kept = readings.get(id);
    // Two rows of the same day (ice only): "too weak" wins over a thickness.
    if (!kept || day > kept.day || (day === kept.day && note === 'weak')) {
      // The source writes 0 with "too weak to be measured"; any other number would contradict it.
      // The 0 is published on purpose (TODO.md, "Ice too weak"): the names and the text say it.
      readings.set(id, { day, value: note === 'weak' ? 0 : value, note });
    }
  }
  return readings;
}

// --- Gladys devices and states -----------------------------------------------------

const level = (system) => ({
  name: `Water level (cm, ${system})`,
  category: CAT.LEVEL_SENSOR,
  type: TYPES.LEVEL_SENSOR.LIQUID_DEPTH,
  unit: UNITS.CM,
  min: LEVEL_MIN,
  max: LEVEL_MAX,
  keep_history: true,
});

/**
 * Every feature this integration can publish, by key, in this order. Only
 * the units the core lists for the category (DEVICE_FEATURE_UNITS_BY_CATEGORY
 * of server/utils/constants.js).
 */
export const FEATURE_DEFS = new Map([
  ...[...DATUMS].map(([system, key]) => [key, level(system)]),
  [FEATURES.LEVEL_LOCAL, level('local gauge zero')],
  [
    FEATURES.FLOW,
    {
      name: 'Water flow (m³/s)',
      // In the core since 5.3.2 (`gladys_version`), not yet in the constants of the SDK 0.16.1.
      category: 'flow-sensor',
      type: 'decimal',
      unit: 'cubic-meter-per-second',
      min: QUANTITIES.get('flow').min,
      max: QUANTITIES.get('flow').max,
      keep_history: true,
    },
  ],
  [
    FEATURES.TEMPERATURE,
    {
      name: 'Surface water temperature (°C)',
      category: CAT.TEMPERATURE_SENSOR,
      type: TYPES.SENSOR.DECIMAL,
      unit: UNITS.CELSIUS,
      min: QUANTITIES.get('temperature').min,
      max: QUANTITIES.get('temperature').max,
      keep_history: true,
    },
  ],
  [
    FEATURES.ICE,
    {
      name: 'Ice thickness (cm; 0 = no ice or ice too weak to measure), not a safety advice',
      category: CAT.DISTANCE_SENSOR,
      type: TYPES.SENSOR.DECIMAL,
      unit: UNITS.CM,
      min: QUANTITIES.get('ice').min,
      max: QUANTITIES.get('ice').max,
      keep_history: true,
    },
  ],
  [
    FEATURES.OBSERVED,
    {
      name: 'Day of the measurement',
      category: CAT.TEXT,
      type: TYPES.TEXT.TEXT,
      min: 0,
      max: 0,
      keep_history: false,
    },
  ],
]);

const LABELS = {
  level: 'Water level',
  flow: 'Water flow',
  temperature: 'Water temperature',
  // Gladys shows the name of the device, not of the feature, in the dashboard and in the scenes
  // when a device has one feature of a type: the two meanings of 0 are said here too.
  ice: 'Ice thickness (0 = no ice or too weak to measure)',
};

/** The device name: what is measured and where (never a brand). */
export const deviceName = (point) =>
  `${LABELS[point.quantity]} – ${point.name || point.lake || point.id}`.slice(0, 100);

/** The feature that carries the value of a point; undefined while a height system is unknown. */
export const valueKey = (quantity, datum) =>
  quantity === 'level'
    ? datum?.key
    : { flow: FEATURES.FLOW, temperature: FEATURES.TEMPERATURE, ice: FEATURES.ICE }[quantity];

/** The published value of a reading: the level in its height system, the rest as read. */
export const publishedValue = (quantity, reading, datum) =>
  quantity === 'level' ? round(reading.value + datum.offset) : reading.value;

const REMARKS = {
  weak: {
    en: 'ice present, too weak to be measured',
    fr: 'glace présente, trop faible pour être mesurée',
  },
  none: { en: 'measured: no ice at this point', fr: 'mesuré : aucune glace à ce point' },
  incomplete: { en: 'incomplete day', fr: 'journée incomplète' },
  old: { en: 'too old, not current', fr: 'trop ancien, non actuel' },
  ahead: {
    en: 'day to come: the clock of this machine looks late',
    fr: "jour à venir : l'horloge de cette machine semble en retard",
  },
};

/**
 * The text of the "day of the measurement": what the value means, and when it
 * is not current. Both are kept: a 0 that grows old still says which 0 it is.
 */
export function observedText(reading, standing, lang = 'en') {
  const remarks = [REMARKS[reading.note], REMARKS[standing]].filter(Boolean).map((r) => r[lang]);
  return remarks.length > 0 ? `${reading.day} (${remarks.join('; ')})` : reading.day;
}

/**
 * The states of a point at `now` (source clock): its value while it is
 * current (else absent, never 0), and the day it was measured. Nothing at all
 * for a day to come: the clock is wrong, so the age is unknown.
 */
export function valuesOf(point, reading, datum, now) {
  const values = new Map();
  const key = valueKey(point.quantity, datum);
  if (!reading || !key) return values;
  const standing = standingOf(point.quantity, reading, now);
  if (standing === 'ahead') return values;
  if (standing === 'current') {
    values.set(key, { state: publishedValue(point.quantity, reading, datum) });
  }
  values.set(FEATURES.OBSERVED, { text: observedText(reading, standing) });
  return values;
}

export const idsOf = (gladys, id) => gladys.externalIds(DEVICE_TYPE, String(id));

/**
 * The Gladys device of a point. `keys` are the feature keys to declare: the
 * ones of the point now plus every one declared before (a feature that
 * disappears from a device makes the core mark it changed, and "Update"
 * would delete its history), in the fixed order of FEATURE_DEFS.
 */
export function deviceOf(gladys, point, keys) {
  const ids = idsOf(gladys, point.id);
  return {
    name: deviceName(point),
    external_id: ids.device,
    // The integration reads the service at its own pace: Gladys has nothing to poll.
    should_poll: false,
    features: [...FEATURE_DEFS.entries()]
      .filter(([key]) => keys.has(key))
      .map(([key, def]) => ({
        name: def.name,
        external_id: ids.feature(key),
        category: def.category,
        type: def.type,
        ...(def.unit ? { unit: def.unit } : {}),
        min: def.min,
        max: def.max,
        read_only: true,
        has_feedback: false,
        keep_history: def.keep_history,
      })),
  };
}

/** The states of a point, in the format of the host API. */
export function statesOf(gladys, id, values) {
  const ids = idsOf(gladys, id);
  return [...values.entries()].map(([key, value]) => ({
    device_feature_external_id: ids.feature(key),
    ...value,
  }));
}
