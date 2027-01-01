// -----------------------------------------------------------------------------
// /data/finnish-lakes-state.json: what must survive a restart.
//
//   pause     the pause after a 429 (wall-clock end, streak)
//   reads     per table, the last attempt, whether it worked, the failures
//             since (a restart loop never reads faster than the intervals)
//   attempted the points already asked for
//   points    the configured points, readings their last value, datums the
//             height systems of the level points
//   no_system the level points the source gave no height system for, since when
//   list      every point that measures (search), compact
//   known     the features each device ever declared
//
// The rules of an unreliable /data (FileStore):
// - unreadable (EACCES, EIO, EISDIR, a read that hangs) is NOT empty: the
//   file is never written over, and it is read again every 10 s, one read at
//   a time; meanwhile the first read of the service waits an hour;
// - corrupt (bad JSON, past 1 MB): same, and after 24 h it is moved aside
//   (never deleted) and a fresh state starts;
// - missing (ENOENT): a first start, a fresh state;
// - a read or a save is bounded in time: a caller never waits more than 2 s.
//
// The file is data from a previous run, not trusted (loadState): every number
// is checked, nothing of it is ever used as an object key (Maps only), an
// instant in the future is brought back to now.
// -----------------------------------------------------------------------------

import * as fsPromises from 'node:fs/promises';
import { join } from 'node:path';
import { pointId } from './config.js';
import {
  DATUMS,
  FEATURES,
  MAX_LIST_ENTRIES,
  MAX_POINTS,
  PAUSE_MAX,
  QUANTITIES,
  STATE_CORRUPT_RESET,
  STATE_FILE,
  STATE_IO_TIMEOUT_MS,
  STATE_MAX_BYTES,
  STATE_RETRY_MS,
} from './constants.js';
import { FEATURE_DEFS, believedValue, cleanText, dayOf } from './model.js';

class CorruptError extends Error {
  constructor(message) {
    super(message);
    this.code = 'ECORRUPT';
  }
}

/** Resolve within `ms` or reject with ETIMEDOUT (the operation runs on). */
function bounded(promise, ms, timers) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = timers.setTimeout(
        () => reject(Object.assign(new Error('timed out'), { code: 'ETIMEDOUT' })),
        ms,
      );
    }),
  ]).finally(() => timers.clearTimeout(timer));
}

export class FileStore {
  constructor({
    dir = '/data',
    fs = fsPromises,
    timers = globalThis,
    logger = console,
    monotonic = () => performance.now(),
  } = {}) {
    this.path = join(dir, STATE_FILE);
    this.fs = fs;
    this.timers = timers;
    this.logger = logger;
    this.monotonic = monotonic;
    /** Called with the parsed file once it is read (set by the app). */
    this.onLoaded = () => {};
    /** 'pending' | 'ok' | 'failed' */
    this.state = 'pending';
    this.problem = null;
    this.reading = null;
    this.retryTimer = null;
    this.corruptSince = null;
    this.queue = Promise.resolve();
    this.stopped = false;
  }

  async readFile() {
    const handle = await this.fs.open(this.path, 'r');
    try {
      const buffer = Buffer.alloc(STATE_MAX_BYTES + 1);
      let size = 0;
      for (;;) {
        const { bytesRead } = await handle.read(buffer, size, buffer.length - size, size);
        if (bytesRead === 0) break;
        size += bytesRead;
        if (size > STATE_MAX_BYTES) throw new CorruptError('larger than 1 MB');
      }
      try {
        const data = JSON.parse(buffer.subarray(0, size).toString('utf8'));
        if (data === null || typeof data !== 'object' || Array.isArray(data)) {
          throw new Error('not an object');
        }
        return data;
      } catch (err) {
        throw new CorruptError(`not JSON (${err.message})`);
      }
    } finally {
      await handle.close().catch(() => {});
    }
  }

  /** Read the file (in the background; a read in flight is never doubled). */
  load() {
    if (this.stopped || this.state === 'ok') return Promise.resolve(this.state);
    if (!this.reading) {
      this.reading = this.readFile()
        .then(
          (data) => this.loaded(data),
          (err) => {
            if (err?.code === 'ENOENT') return this.loaded({});
            return this.failed(err);
          },
        )
        .finally(() => {
          this.reading = null;
        });
    }
    // The caller waits 2 s at most; the read itself may go on.
    return bounded(this.reading, STATE_IO_TIMEOUT_MS, this.timers).then(
      () => this.state,
      (err) => {
        if (this.state === 'pending') this.failed(err);
        return this.state;
      },
    );
  }

  loaded(data) {
    if (this.stopped) return;
    this.state = 'ok';
    this.problem = null;
    this.corruptSince = null;
    this.timers.clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.onLoaded(data);
  }

  failed(err) {
    if (this.stopped || this.state === 'ok') return;
    const code = err?.code ?? 'EUNKNOWN';
    this.state = 'failed';
    this.problem = String(code).slice(0, 20);
    if (code === 'ECORRUPT') {
      this.corruptSince ??= this.monotonic();
      if (this.monotonic() - this.corruptSince >= STATE_CORRUPT_RESET) {
        this.logger.warn(`State file corrupt for 24 h (${err.message}): starting a fresh one`);
        this.fs
          .rename(this.path, `${this.path}.corrupt`)
          .catch(() => {})
          .then(() => this.loaded({}));
        return;
      }
    }
    const why = code === 'ECORRUPT' ? `, ${String(err.message).slice(0, 60)}` : '';
    this.logger.warn(`State file not read (${this.problem}${why}): next try in 10 s`);
    this.timers.clearTimeout(this.retryTimer);
    this.retryTimer = this.timers.setTimeout(() => {
      this.retryTimer = null;
      this.load();
    }, STATE_RETRY_MS);
    this.retryTimer?.unref?.();
  }

  /**
   * Write the state (one write at a time, in order). Never before the file
   * was read: an unreadable file is never overwritten.
   * @returns {Promise<boolean>} written within 2 s
   */
  save(data) {
    if (this.state !== 'ok' || this.stopped) return Promise.resolve(false);
    const text = `${JSON.stringify(data)}\n`;
    const write = this.queue.then(async () => {
      await this.fs.writeFile(`${this.path}.tmp`, text);
      await this.fs.rename(`${this.path}.tmp`, this.path);
    });
    this.queue = write.catch(() => {});
    return bounded(write, STATE_IO_TIMEOUT_MS, this.timers).then(
      () => true,
      (err) => {
        this.logger.warn(`State not saved to /data: ${err?.code ?? 'error'}`);
        return false;
      },
    );
  }

  /** No more reads nor writes; the last write gets 2 s at most. */
  async stop() {
    this.stopped = true;
    this.timers.clearTimeout(this.retryTimer);
    this.retryTimer = null;
    await bounded(this.queue, STATE_IO_TIMEOUT_MS, this.timers).catch(() => {});
  }
}

// --- The persisted state ----------------------------------------------------------------

/** What is read on its own schedule: the list, the height systems, each quantity. */
export const READ_KEYS = ['list', 'datums', ...QUANTITIES.keys()];

const MAX_KEPT = 4 * MAX_POINTS;
const NOTES = new Set([null, 'weak', 'none', 'incomplete']);
const LEVEL_KEYS = new Set([...DATUMS.values(), FEATURES.LEVEL_LOCAL]);

const finite = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const instant = (v, now) => {
  const t = finite(v);
  // Never in the future: a clock that went back must not shorten a wait.
  return t !== null && t > 0 ? Math.min(t, now) : 0;
};
const count = (v, max) => Math.min(max, Math.max(0, Math.round(finite(v) ?? 0)));
const list = (v, max) => (Array.isArray(v) ? v.slice(0, max) : []);
const coordinate = (v) => (finite(v) !== null && Math.abs(v) <= 180 ? v : null);

/** The pairs [id, value] of a persisted list, with a valid point number. */
function* entries(value, max = MAX_KEPT) {
  for (const pair of list(value, max)) {
    const id = Array.isArray(pair) ? pointId(pair[0]) : null;
    if (id !== null) yield [id, pair[1]];
  }
}

/** A point <-> a compact row (1,500 of them are kept). */
const packPoint = (p) => [
  p.id,
  [p.quantity, p.name, p.town, p.lake, p.lat, p.lon, p.irregular ? 1 : 0],
];
function* unpackPoints(value, max) {
  for (const [id, row] of entries(value, max)) {
    if (!Array.isArray(row) || !QUANTITIES.has(row[0])) continue;
    yield {
      id,
      quantity: row[0],
      name: cleanText(row[1]),
      town: cleanText(row[2], 40),
      lake: cleanText(row[3]),
      lat: coordinate(row[4]),
      lon: coordinate(row[5]),
      irregular: row[6] === 1,
    };
  }
}

/** An empty state (wall-clock instants, as in the file). */
export function emptyState() {
  return {
    pause: null,
    reads: new Map(),
    attempted: new Set(),
    points: new Map(),
    readings: new Map(),
    datums: new Map(),
    noSystem: new Map(),
    list: new Map(),
    known: new Map(),
  };
}

/** A persisted state -> the state, every untrusted part checked. */
export function loadState(raw, now) {
  const state = emptyState();
  if (!raw || typeof raw !== 'object' || raw.v !== 1) {
    return state;
  }
  const until = finite(raw.pause?.until);
  if (until !== null && until > now) {
    state.pause = {
      until: Math.min(until, now + PAUSE_MAX),
      streak: Math.max(1, count(raw.pause.streak, 10)),
    };
  }
  for (const pair of list(raw.reads, READ_KEYS.length)) {
    const [key, r] = Array.isArray(pair) ? pair : [];
    const at = instant(r?.at, now);
    if (!READ_KEYS.includes(key) || !at) continue;
    const ok = r.ok === true;
    state.reads.set(key, {
      at,
      ok,
      failures: ok ? 0 : Math.max(1, count(r.failures, 1000)),
      since: ok ? 0 : Math.min(at, instant(r.since, now) || at),
    });
  }
  for (const value of list(raw.attempted, MAX_KEPT)) {
    const id = pointId(value);
    if (id !== null) state.attempted.add(id);
  }
  for (const point of unpackPoints(raw.points, MAX_KEPT)) state.points.set(point.id, point);
  for (const point of unpackPoints(raw.list, MAX_LIST_ENTRIES)) state.list.set(point.id, point);
  for (const [id, r] of entries(raw.readings)) {
    const quantity = state.points.get(id)?.quantity;
    const day = dayOf(r?.day);
    const value = quantity ? believedValue(quantity, r?.value) : null;
    if (day && value !== null && NOTES.has(r.note)) {
      state.readings.set(id, { day, value, note: r.note });
    }
  }
  for (const [id, d] of entries(raw.datums)) {
    if (LEVEL_KEYS.has(d?.key) && Number.isInteger(d.offset)) {
      state.datums.set(id, { key: d.key, offset: d.offset });
    }
  }
  for (const [id, since] of entries(raw.no_system)) {
    const at = instant(since, now);
    if (at) state.noSystem.set(id, at);
  }
  for (const [id, keys] of entries(raw.known)) {
    state.known.set(id, new Set(list(keys, 20).filter((k) => FEATURE_DEFS.has(k))));
  }
  return state;
}

/** The state -> plain JSON. */
export function saveState(state) {
  return {
    v: 1,
    pause: state.pause,
    reads: [...state.reads],
    attempted: [...state.attempted],
    points: [...state.points.values()].map(packPoint),
    readings: [...state.readings],
    datums: [...state.datums],
    no_system: [...state.noSystem],
    list: [...state.list.values()].map(packPoint),
    known: [...state.known].map(([id, keys]) => [id, [...keys]]),
  };
}
