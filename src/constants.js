// -----------------------------------------------------------------------------
// Endpoints, pacing, bounds and the keys users store (manifest keys, device
// type, feature keys): the keys are forever, never rename them.
// -----------------------------------------------------------------------------

import { readFileSync } from 'node:fs';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

/**
 * The open hydrology interface of Syke (OData, no key, GET, JSON), version
 * 1.3: the same tables as 1.1 and 1.2 (checked on 2027-01-01).
 */
export const API_ORIGIN = 'https://rajapinnat.ymparisto.fi';
export const API_PATH = '/api/Hydrologiarajapinta/1.3/odata';

/** Names the integration and its version (read from package.json, never written here). */
export const USER_AGENT = `${pkg.name}/${pkg.version} (+https://github.com/LM1LC3N7/${pkg.name})`;

/** One HTTP call. */
export const HTTP_TIMEOUT = 30_000;
/** The most an answer may weigh: a page of 500 points weighs about 115 KB. */
export const MAX_BODY = 1024 * 1024;
/** An error answer is read up to this. */
export const MAX_ERROR_BODY = 64 * 1024;

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/**
 * What a point measures (`Suure_Id`): each point measures one quantity.
 * `table` the OData table, `freshDays` the age (in Finnish calendar days)
 * past which a value is no longer current, `windowDays` how far back a read
 * asks, `min`/`max` what is believed. The ice is measured about three times a
 * month (the 10th, 20th and 30th) and often entered a day or two later.
 */
export const QUANTITIES = new Map([
  ['level', { suure: 1, table: 'Vedenkorkeus', freshDays: 3, windowDays: 6 }],
  ['flow', { suure: 2, table: 'Virtaama', freshDays: 3, windowDays: 6, min: 0, max: 10_000 }],
  [
    'temperature',
    { suure: 11, table: 'LampoPintavesi', freshDays: 3, windowDays: 6, min: -3, max: 40 },
  ],
  ['ice', { suure: 9, table: 'Jaanpaksuus', freshDays: 14, windowDays: 20, min: 0, max: 300 }],
]);

/** The level as read on the gauge (its zero may be anything) and in a height system, in cm. */
export const LEVEL_MIN = -10_000;
export const LEVEL_MAX = 60_000;

/** The height systems, the preferred one first (`VedenkTasoTieto`), and their feature. */
export const DATUMS = new Map([
  ['N2000', 'level-n2000'],
  ['N60', 'level-n60'],
  ['N43', 'level-n43'],
  ['NN', 'level-nn'],
  ['LN', 'level-ln'],
]);

/** The flags (`Lippu`) of the ice table: total thickness, and "too weak to be measured". */
export const ICE_TOTAL = 41;
export const ICE_WEAK = 43;
/** Level and flow: some instantaneous values of the day are missing. */
export const FLAG_INCOMPLETE = 108;
/**
 * The flags of a level or a flow that is published: none, interpolated (1),
 * reduced for the ice (3), once a day (99), incomplete day (108), read on
 * paper (109), estimated (111), second and third device (115, 116). Any other
 * one (possibly wrong: 4, model or simulated values: 101 to 107...) is left out.
 */
export const PUBLISHED_FLAGS = new Set([null, 1, 3, 99, FLAG_INCOMPLETE, 109, 111, 115, 116]);

/** At most this many points. */
export const MAX_POINTS = 20;
/** Points per call: the service refuses a filter of more than 100 nodes (4 per point). */
export const POINTS_PER_CALL = 15;
/** The list of points: about 1,500, in pages of 500 (the size the service imposes). */
export const PAGE_SIZE = 500;
export const MAX_PAGES = 12;
export const MAX_LIST_ENTRIES = PAGE_SIZE * MAX_PAGES;

/** How often the integration checks what is due. */
export const TICK = MINUTE;
/**
 * A wait due within this is over: the ticks fire a few µs before the instant
 * a read was made at, a strict check would add a whole tick to every period.
 */
export const SLACK = 5_000;

/** Levels and flows: one value per day, refined during the day. */
export const MIN_POLL_HOURS = 3;
export const MAX_POLL_HOURS = 24;
/** Water temperature and ice: one value per day at most. */
export const DAILY_INTERVAL = DAY;
/** The list of points and the height systems: read again after this. */
export const LIST_INTERVAL = 7 * DAY;
/** Each house waits up to this share more, so that they never all read together. */
export const JITTER = 0.1;
/** A point added to the configuration is read soon, never closer than this to the last read. */
export const MIN_READ_GAP = MINUTE;
/** A failed read: tried again after 10 minutes, doubling, never later than its interval. */
export const RETRY_BASE = 10 * MINUTE;
/** /data unreadable: the instants of the last reads are not known, so the first read waits. */
export const BLIND_WAIT = HOUR;
/** Between two calls of a round. */
export const CALL_GAP = 1_000;

/** An outage is shown after this many failures in a row AND this long. */
export const OUTAGE_FAILURES = 3;
export const OUTAGE_AFTER = 6 * HOUR;

/** A 429 (or a 5xx with a Retry-After): never shorter than a minute, never longer than 6 hours. */
export const PAUSE_MIN = MINUTE;
export const PAUSE_MAX = 6 * HOUR;
/** Without Retry-After: 10 minutes, doubling, up to 6 hours. */
export const PAUSE_BASE = 10 * MINUTE;

/**
 * A value Gladys already holds is not sent again, with one exception: the
 * dashboard hides a number received more than 48 hours ago ("No recent
 * value", the default of Gladys, server/lib/device/device.get.js), and an ice
 * thickness is current for 14 days. So an unchanged number still current is
 * refreshed once, a little before that. A text never expires there.
 */
export const KEEP_ALIVE = 46 * HOUR;

/** The buttons answer within this, with the last values if needed. */
export const ACTION_DEADLINE = 50_000;
/** Points shown by the search button. */
export const SEARCH_SHOWN = 15;
/** Nearest points shown per quantity when the search is empty. */
export const NEAREST_SHOWN = 4;

/** The configuration could not be read from Gladys: tried again after 1 minute, doubling up to 30. */
export const CONFIG_RETRY_MIN = MINUTE;
export const CONFIG_RETRY_MAX = 30 * MINUTE;

/** /data: one JSON file, 1 MB at most, read again every 10 s while unreadable, 2 s per I/O. */
export const STATE_FILE = 'finnish-lakes-state.json';
export const STATE_MAX_BYTES = 1024 * 1024;
export const STATE_RETRY_MS = 10_000;
export const STATE_IO_TIMEOUT_MS = 2_000;
/** A corrupt file is moved aside after this long (never deleted). */
export const STATE_CORRUPT_RESET = DAY;

/** The time zone of the days of the source. */
export const TIME_ZONE = 'Europe/Helsinki';

/** The device type of the external ids (`ext:<selector>:point:<Paikka_Id>`). */
export const DEVICE_TYPE = 'point';

/** Feature keys (part of the external ids: forever), with the height systems above. */
export const FEATURES = {
  LEVEL_LOCAL: 'level-local',
  FLOW: 'flow',
  TEMPERATURE: 'water-temperature',
  ICE: 'ice-thickness',
  OBSERVED: 'observed',
};

/** Manifest `actions` keys. */
export const ACTIONS = {
  TEST: 'test_connection',
  SEARCH: 'search_points',
};
