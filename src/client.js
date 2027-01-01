// -----------------------------------------------------------------------------
// The calls to the hydrology interface of Syke (OData), and their pause.
//
//   Paikka            the points that still measure (search, what a point measures)
//   VedenkTasoTieto   the height systems of the level points
//   Vedenkorkeus, Virtaama, LampoPintavesi, Jaanpaksuus   the daily values
//
// A 429, or a 5xx that carries a Retry-After, pauses every call (one host)
// for the time asked (read against the server's Date) or 10 minutes doubling,
// 1 minute to 6 hours. Any other failure only delays the table that failed
// (src/app.js). The pause runs on the monotonic clock; the app persists it in
// /data as a wall-clock instant so a restart never shortens it.
// -----------------------------------------------------------------------------

import {
  API_PATH,
  ICE_TOTAL,
  ICE_WEAK,
  MAX_PAGES,
  PAGE_SIZE,
  PAUSE_BASE,
  PAUSE_MAX,
  PAUSE_MIN,
  QUANTITIES,
  SLACK,
} from './constants.js';
import { NetworkError, getJson } from './http.js';

/**
 * A failed call. `kind`:
 *   limited   429 (or 5xx with Retry-After), or a pause still running (no call made)
 *   server    5xx
 *   http      another status
 *   answer    a 200 that is not the expected JSON
 *   network   DNS, timeout, a body too large...
 */
export class SykeError extends Error {
  constructor(kind, detail = kind) {
    super(`Syke: ${detail}`);
    this.name = 'SykeError';
    this.kind = kind;
  }
}

/** `{ $filter: 'a eq 1' }` -> the path and query of a table. */
export function tablePath(table, options) {
  const query = Object.entries(options)
    .map(([key, value]) => `${key}=${encodeURIComponent(value)}`)
    .join('&');
  return `${API_PATH}/${table}?${query}`;
}

const anyOf = (field, values) => `(${values.map((v) => `${field} eq ${v}`).join(' or ')})`;

export class SykeClient {
  /**
   * monotonic: the clock of the pause. wallNow: only to read a Retry-After
   * date when the answer has no Date. onChange: called after the pause
   * changed (the app saves it).
   */
  constructor({ monotonic, wallNow = Date.now, onChange = () => {} }) {
    this.monotonic = monotonic;
    this.wallNow = wallNow;
    this.onChange = onChange;
    /** { until (monotonic), streak } or null. */
    this.pause = null;
  }

  /** The end of the pause (monotonic), 0 when none runs (or ends within SLACK). */
  pausedUntil(mono = this.monotonic()) {
    return this.pause && this.pause.until - SLACK > mono ? this.pause.until : 0;
  }

  /** Restore a pause read from /data: `left` ms from now, bounded. */
  restorePause(left, streak) {
    if (Number.isFinite(left) && left > 0) {
      this.pause = {
        until: this.monotonic() + Math.min(left, PAUSE_MAX),
        streak: Math.min(10, Math.max(1, Math.round(streak) || 1)),
      };
    }
  }

  /** One call to a table: `{ rows, count, serverDate }`; refused while paused. */
  async table(name, options) {
    if (this.pausedUntil()) {
      throw new SykeError('limited', 'paused');
    }
    let answer;
    try {
      answer = await getJson(tablePath(name, options), { wallNow: this.wallNow });
    } catch (err) {
      throw err instanceof NetworkError ? new SykeError('network', err.message) : err;
    }
    const { status, retryAfterMs, body, serverDate } = answer;
    if (status === 429 || (status >= 500 && retryAfterMs !== undefined)) {
      const streak = Math.min(10, (this.pause?.streak ?? 0) + 1);
      const growing = PAUSE_BASE * 2 ** (streak - 1);
      const wait = Math.min(PAUSE_MAX, Math.max(PAUSE_MIN, retryAfterMs ?? growing));
      this.pause = { until: this.monotonic() + wait, streak };
      this.onChange();
      throw new SykeError('limited', `http ${status}`);
    }
    if (status >= 500) {
      throw new SykeError('server', `http ${status}`);
    }
    if (this.pause) {
      // An answer that is not a 429/5xx: the service is back.
      this.pause = null;
      this.onChange();
    }
    if (status !== 200) {
      throw new SykeError('http', `http ${status}`);
    }
    // The answer names its table: a page of something else is never read as an empty one.
    const metadata = body?.['odata.metadata'];
    if (
      typeof metadata !== 'string' ||
      !metadata.split('#')[1]?.startsWith(name) ||
      !Array.isArray(body.value)
    ) {
      throw new SykeError('answer', 'unexpected answer');
    }
    return { rows: body.value, count: body['odata.count'], serverDate };
  }

  /**
   * Every point that still measures a level, a flow, a water temperature or
   * an ice thickness, page by page. The service says how many there are: a
   * list that does not hold them all (cut, changed meanwhile) is refused.
   */
  async points(gap) {
    const rows = [];
    for (let page = 0; page < MAX_PAGES; page += 1) {
      if (page > 0) await gap();
      const answer = await this.table('Paikka', {
        $filter: `${anyOf(
          'Suure_Id',
          [...QUANTITIES.values()].map((q) => q.suure),
        )} and Tila_Id ne 2`,
        $select: 'Paikka_Id,Suure_Id,Tila_Id,Nimi,KuntaNimi,JarviNimi,KoordLat,KoordLong',
        $orderby: 'Paikka_Id',
        $inlinecount: 'allpages',
        $skip: page * PAGE_SIZE,
      });
      rows.push(...answer.rows);
      const count = Number(answer.count);
      if (!Number.isInteger(count) || count <= 0) {
        throw new SykeError('answer', 'empty list of points');
      }
      if (rows.length >= count) return rows;
      if (answer.rows.length === 0) break;
    }
    throw new SykeError('answer', 'incomplete list of points');
  }

  /** The height systems of these level points. */
  datums(ids) {
    return this.table('VedenkTasoTieto', { $filter: anyOf('Paikka_Id', ids) });
  }

  /** The daily values of these points since `day` ("2026-12-26"), the newest first. */
  values(key, ids, day) {
    const { table } = QUANTITIES.get(key);
    const filters = [anyOf('Paikka_Id', ids), `Aika ge datetime'${day}T00:00:00'`];
    if (key === 'ice') filters.push(anyOf('Lippu_Id', [ICE_TOTAL, ICE_WEAK]));
    return this.table(table, { $filter: filters.join(' and '), $orderby: 'Aika desc' });
  }
}
