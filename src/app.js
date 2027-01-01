// -----------------------------------------------------------------------------
// The integration itself: the points to read, when each read is due, the
// Gladys devices and states built from the readings, the connection status
// and the two buttons. index.js only wires the SDK handlers to it.
//
// Clocks: every wait, pause and pacing decision runs on the monotonic clock
// (`monotonic`); the wall clock (`now`) only dates what goes to /data and
// back, and the age of the data (corrected by the server's Date header, the
// container clock may be wrong).
//
// Pacing: each table has its own schedule (`this.reads`): the levels and the
// flows once per interval (3 hours at least), the water temperature and the
// ice once a day, the list of points and the height systems once a week. All
// the points of a table are read together. Whatever happens (the test button,
// a restart: the attempt is written to /data BEFORE the call, a reconnection
// to Gladys), nothing is read sooner. Only a point added to the configuration
// is, a minute after the last read at the earliest. A table that fails is
// tried again after 10 minutes, doubling up to its interval, and never stops
// the others; a 429 pauses them all.
// -----------------------------------------------------------------------------

import { createLogger } from '@gladysassistant/integration-sdk';
import { SykeClient, SykeError } from './client.js';
import { normalizeConfig, searchable } from './config.js';
import {
  ACTION_DEADLINE,
  BLIND_WAIT,
  CALL_GAP,
  CONFIG_RETRY_MAX,
  CONFIG_RETRY_MIN,
  DAILY_INTERVAL,
  FEATURES,
  JITTER,
  KEEP_ALIVE,
  LIST_INTERVAL,
  MAX_POINTS,
  MIN_READ_GAP,
  NEAREST_SHOWN,
  OUTAGE_AFTER,
  OUTAGE_FAILURES,
  POINTS_PER_CALL,
  QUANTITIES,
  RETRY_BASE,
  SEARCH_SHOWN,
  SLACK,
  TICK,
} from './constants.js';
import { ICE_WARNING, QUANTITY, SOURCE, T, valueText } from './i18n.js';
import {
  asGoodAs,
  byDistance,
  dayBefore,
  deviceOf,
  finnishTime,
  idsOf,
  isFresh,
  observedText,
  parseDatums,
  parsePointList,
  parseReadings,
  publishedValue,
  searchPoints,
  standingOf,
  statesOf,
  valueKey,
  valuesOf,
} from './model.js';
import { READ_KEYS, emptyState, loadState, saveState } from './store.js';

const defaultTimers = { setInterval, clearInterval, setTimeout, clearTimeout };

/** At most this skew (server Date - container clock) is believed. */
const MAX_SKEW = 7 * 24 * 60 * 60_000;

/** Tables in a row that the host does not answer (network, 5xx): it is down, the round stops. */
const MAX_HOST_FAILURES = 2;

export class LakesApp {
  constructor({
    gladys,
    store,
    logger = createLogger({ name: 'finnish-lakes' }),
    now = Date.now,
    monotonic = () => performance.now(),
    timers = defaultTimers,
    random = Math.random,
  }) {
    this.gladys = gladys;
    this.store = store;
    this.logger = logger;
    this.now = now;
    this.monotonic = monotonic;
    this.timers = timers;
    /** This house waits this much longer than the others: they never all read together. */
    this.stretch = 1 + JITTER * random();
    this.state = emptyState();
    this.client = new SykeClient({ monotonic, wallNow: now, onChange: () => this.save() });
    /** The last attempt of each table: { mono, ok, failures, sinceMono }. */
    this.reads = new Map();
    /** Why the last read of a table failed (SykeError kind). */
    this.errors = new Map();
    /** When a table of values last answered (monotonic). */
    this.lastOkMono = -Infinity;
    /** The level points without any height system in the answers, since when (monotonic). */
    this.noSystem = new Map();
    /** What Gladys accepted from this process: feature of `gladys.devices` -> { value, at }. */
    this.accepted = new WeakMap();
    this.publishing = Promise.resolve();
    this.bootMono = monotonic();
    /** Server Date - container clock, from the last answer. */
    this.skew = 0;
    this.config = normalizeConfig();
    /** True once a configuration from Gladys was applied (before it, nothing is pruned). */
    this.configured = false;
    this.ids = [];
    this.flagsLogged = new Map();
    this.interval = undefined;
    this.ticking = undefined;
    this.tickGeneration = -1;
    this.lastDiscovered = undefined;
    this.lastStatus = undefined;
    this.generation = 0;
    this.retryTimer = undefined;
    this.retryDelay = 0;
    this.loading = undefined;
    this.stopped = false;
    if (store) {
      store.onLoaded = (data) => this.applyLoaded(data);
    }
  }

  /** The gap between two calls; a stop during it ends the read (no call after a stop). */
  async sleep(ms) {
    await new Promise((resolve) => this.timers.setTimeout(resolve, ms));
    if (this.stopped) throw new SykeError('network', 'stopped');
  }

  /** The clock of the data: the container clock corrected by the server's Date. */
  sourceNow() {
    return this.now() + this.skew;
  }

  /** A monotonic instant -> the wall-clock instant (for /data and the texts). */
  wallOf(mono) {
    return this.now() - (this.monotonic() - mono);
  }

  /** A wall-clock instant read from /data (never in the future) -> monotonic. */
  monoOf(wall) {
    return this.monotonic() - Math.max(0, this.now() - wall);
  }

  noteServerDate(serverDate) {
    if (Number.isFinite(serverDate)) {
      const skew = serverDate - this.now();
      this.skew = Math.abs(skew) <= MAX_SKEW ? skew : 0;
    }
  }

  // --- /data ---------------------------------------------------------------------

  /** Read /data once (2 s at most); an unreadable file is read again by the store. */
  ready() {
    this.loading ??= this.store ? this.store.load() : Promise.resolve('ok');
    return this.loading;
  }

  /**
   * The file was read (at start, or later after a failure): its instants
   * become monotonic ones; what this process already knows wins.
   */
  applyLoaded(data) {
    const loaded = loadState(data, this.now());
    const s = this.state;
    if (loaded.pause) {
      const left = loaded.pause.until - this.now();
      const current = this.client.pausedUntil();
      if (!current || this.monotonic() + left > current) {
        this.client.restorePause(left, loaded.pause.streak);
      }
    }
    for (const [key, r] of loaded.reads) {
      if (this.reads.has(key)) continue;
      this.reads.set(key, {
        mono: this.monoOf(r.at),
        ok: r.ok,
        failures: r.failures,
        sinceMono: r.since ? this.monoOf(r.since) : null,
      });
      if (r.ok) this.noteValuesOk(key, this.monoOf(r.at));
    }
    for (const [id, at] of loaded.noSystem) {
      if (!this.noSystem.has(id)) this.noSystem.set(id, this.monoOf(at));
    }
    for (const id of loaded.attempted) s.attempted.add(id);
    for (const field of ['points', 'datums', 'list', 'readings']) {
      for (const [id, value] of loaded[field]) {
        if (!s[field].has(id)) s[field].set(id, value);
      }
    }
    for (const [id, keys] of loaded.known) {
      s.known.set(id, new Set([...(s.known.get(id) ?? []), ...keys]));
    }
    this.resolvePoints();
  }

  /** Forget what belongs to points no longer configured (once the configuration is known). */
  prune() {
    if (!this.configured) return;
    const keep = new Set(this.ids);
    const s = this.state;
    for (const map of [s.points, s.readings, s.datums, s.known, s.attempted, this.noSystem]) {
      for (const id of [...map.keys()]) if (!keep.has(id)) map.delete(id);
    }
  }

  /** Write the state (bounded by the store); resolves whether it was written. */
  save() {
    if (!this.store) {
      return Promise.resolve(false);
    }
    const s = this.state;
    this.prune();
    const pausedUntil = this.client.pausedUntil();
    s.pause = pausedUntil
      ? { until: this.wallOf(pausedUntil), streak: this.client.pause.streak }
      : null;
    s.reads = new Map(
      [...this.reads].map(([key, r]) => [
        key,
        {
          at: this.wallOf(r.mono),
          ok: r.ok,
          failures: r.failures,
          since: r.sinceMono === null ? 0 : this.wallOf(r.sinceMono),
        },
      ]),
    );
    s.noSystem = new Map([...this.noSystem].map(([id, mono]) => [id, this.wallOf(mono)]));
    return this.store.save(saveState(s)).catch(() => false);
  }

  // --- Lifecycle -------------------------------------------------------------

  /**
   * A (re)connection to Gladys: read the configuration, then start. When
   * Gladys does not give it, an error status, and a new try after 1 minute,
   * then 2, 4... up to 30 minutes (never a dead integration).
   */
  async connect(loadConfig) {
    this.cancelRetry();
    await this.ready();
    let config;
    try {
      config = await loadConfig();
    } catch (err) {
      if (this.stopped) return;
      this.logger.warn(`Configuration not read: ${String(err?.message).slice(0, 200)}`);
      this.retryDelay = this.retryDelay
        ? Math.min(this.retryDelay * 2, CONFIG_RETRY_MAX)
        : CONFIG_RETRY_MIN;
      this.lastStatus = undefined;
      await this.setStatus(false, T.configFailed(this.now() + this.retryDelay));
      if (this.stopped) {
        return;
      }
      this.retryTimer = this.timers.setTimeout(() => {
        this.retryTimer = undefined;
        return this.connect(loadConfig).catch((e) =>
          this.logger.warn(`Retry failed: ${String(e?.message).slice(0, 200)}`),
        );
      }, this.retryDelay);
      return;
    }
    this.retryDelay = 0;
    await this.start(config);
  }

  cancelRetry() {
    if (this.retryTimer !== undefined) {
      this.timers.clearTimeout(this.retryTimer);
      this.retryTimer = undefined;
    }
  }

  async start(raw = {}) {
    // The stop is final: a configuration that arrives after it starts nothing.
    if (this.stopped) return;
    this.pause();
    const generation = ++this.generation;
    this.config = normalizeConfig(raw);
    this.configured = true;
    // Gladys keeps the status and the Discovery list in memory only: a
    // (re)connection may follow a restart of the core, so both are sent again.
    // Not the values: the core stores them (see sendStates).
    this.lastStatus = undefined;
    this.lastDiscovered = undefined;
    this.resolvePoints();
    await this.tick();
    if (generation !== this.generation) {
      return;
    }
    this.interval = this.timers.setInterval(
      () => this.tick().catch((err) => this.logger.warn(`Refresh failed: ${err?.message}`)),
      TICK,
    );
    await this.publishDiscovered();
    await this.refreshStatus();
  }

  /** Stop the timers (a new start or a disconnection); the state is kept. */
  pause() {
    this.generation += 1;
    this.cancelRetry();
    if (this.interval !== undefined) {
      this.timers.clearInterval(this.interval);
      this.interval = undefined;
    }
  }

  /** The end of the process: no timer, no request, the state written (2 s at most). */
  async stop() {
    this.stopped = true;
    this.pause();
    if (this.store?.state === 'ok') {
      await this.save();
    }
    await this.store?.stop();
  }

  // --- The points ------------------------------------------------------------------

  /** The configured points, described by the list (or by what was kept of an older one). */
  resolvePoints() {
    this.ids = this.config.ids.slice(0, MAX_POINTS);
    for (const id of this.ids) {
      const listed = this.state.list.get(id);
      if (listed) this.state.points.set(id, listed);
    }
  }

  /** The configured points of a quantity that still measure: the ones to read. */
  readable(quantity) {
    return this.ids.filter(
      (id) => this.state.list.has(id) && this.state.list.get(id).quantity === quantity,
    );
  }

  // --- Scheduling ------------------------------------------------------------------------

  intervalOf(key) {
    if (key === 'datums' && this.withoutDatum().length > 0) return DAILY_INTERVAL;
    if (key === 'list' || key === 'datums') return LIST_INTERVAL;
    if (key === 'level' || key === 'flow') return this.config.pollHours * 60 * 60_000;
    return DAILY_INTERVAL;
  }

  /** Is this table useful at all with this configuration? */
  needed(key) {
    if (key === 'list') return this.ids.length > 0;
    return this.readable(key === 'datums' ? 'level' : key).length > 0;
  }

  /** The level points whose height system is not known (yet). */
  withoutDatum() {
    return this.readable('level').filter((id) => !this.state.datums.has(id));
  }

  /** Does a configured point still wait for its first read of this table? */
  hasUnread(key) {
    if (key === 'list') return false;
    if (key === 'datums') return this.withoutDatum().some((id) => !this.noSystem.has(id));
    return this.readable(key).some((id) => !this.state.attempted.has(id));
  }

  /**
   * When a table is read next (monotonic). Never read: now, or an hour after
   * the start of the process while /data cannot be read. After a failure: 10
   * minutes, doubling, at most the interval.
   */
  dueAt(key) {
    const last = this.reads.get(key);
    if (!last) {
      return this.store && this.store.state !== 'ok' ? this.bootMono + BLIND_WAIT : -Infinity;
    }
    const interval = this.intervalOf(key);
    if (!last.ok) {
      const wait = RETRY_BASE * 2 ** Math.min(20, last.failures - 1);
      return last.mono + Math.min(wait, interval) * this.stretch;
    }
    return last.mono + (this.hasUnread(key) ? MIN_READ_GAP : interval * this.stretch);
  }

  isDue(key) {
    return this.monotonic() + SLACK >= this.dueAt(key);
  }

  /** Note an attempt: failed until it succeeds. */
  noteAttempt(key) {
    const last = this.reads.get(key);
    const mono = this.monotonic();
    this.reads.set(key, {
      mono,
      ok: false,
      failures: (last?.failures ?? 0) + 1,
      sinceMono: last?.sinceMono ?? mono,
    });
  }

  noteSuccess(key) {
    this.reads.set(key, { mono: this.monotonic(), ok: true, failures: 0, sinceMono: null });
    this.errors.delete(key);
    this.noteValuesOk(key, this.monotonic());
  }

  noteValuesOk(key, mono) {
    if (QUANTITIES.has(key)) this.lastOkMono = Math.max(this.lastOkMono, mono);
  }

  /** A table that failed several times in a row, for hours: an outage to show. */
  isBroken(key) {
    const last = this.reads.get(key);
    return Boolean(
      last &&
      !last.ok &&
      last.failures >= OUTAGE_FAILURES &&
      this.monotonic() - last.sinceMono >= OUTAGE_AFTER,
    );
  }

  /**
   * No table of values has answered since one of them started to fail for
   * good: the service is down, even if the tables read once a day were not
   * due since.
   */
  isOutage(broken, values) {
    if (broken.length === 0) return false;
    const since = Math.min(...broken.map((key) => this.reads.get(key).sinceMono));
    return broken.length === values.length || this.lastOkMono < since;
  }

  // --- Reading -----------------------------------------------------------------------

  /** Run `work` after the running tick, never alongside it. */
  enqueue(work) {
    const generation = this.generation;
    const previous = this.ticking ?? Promise.resolve();
    const run = previous
      .catch(() => {})
      .then(() => work(generation))
      .finally(() => {
        if (this.ticking === run) {
          this.ticking = undefined;
        }
      });
    this.ticking = run;
    this.tickGeneration = generation;
    return run;
  }

  /** Read what is due (a tick never overlaps another). */
  tick() {
    if (this.ticking && this.tickGeneration === this.generation) {
      return this.ticking;
    }
    return this.enqueue((generation) => this.readDue(generation));
  }

  /** One round: the tables due, one after the other, then what is published. */
  async readDue(generation) {
    const over = () => generation !== this.generation || this.stopped;
    if (over()) return;
    let calls = 0;
    let hostFailures = 0;
    for (const key of READ_KEYS) {
      if (this.client.pausedUntil() || !this.needed(key) || !this.isDue(key)) continue;
      if (hostFailures >= MAX_HOST_FAILURES) {
        // The host looks down: the tables left wait like the ones that failed.
        this.noteAttempt(key);
        this.errors.set(key, 'network');
        continue;
      }
      if (calls > 0) await this.sleep(CALL_GAP).catch(() => {});
      if (over()) return;
      calls += 1;
      const failure = await this.read(key);
      if (over()) return;
      const host = failure === 'network' || failure === 'server';
      hostFailures = host ? hostFailures + 1 : 0;
    }
    if (hostFailures >= MAX_HOST_FAILURES) await this.save();
    if (over()) return;
    // The values age even without a read: what became too old says so.
    const known = JSON.stringify(saveState(this.state).known);
    await this.publishDiscovered();
    await this.publishStates();
    // The features a device declares are kept: a restart must not drop one.
    if (known !== JSON.stringify(saveState(this.state).known)) await this.save();
    if (!over()) await this.refreshStatus();
  }

  /**
   * Read a table: the attempt is written to /data first (a /data that cannot
   * be written does not stop a read of open data). An answer is kept even
   * when the configuration changed meanwhile: it is still true. Never throws:
   * resolves the kind of the failure, or null.
   */
  async read(key) {
    this.noteAttempt(key);
    const ids = key === 'list' ? [] : this.readable(key === 'datums' ? 'level' : key);
    await this.save();
    let kind = null;
    try {
      if (key === 'list') await this.readList();
      else if (key === 'datums') await this.readDatums(ids);
      else await this.readValues(key, ids);
      this.noteSuccess(key);
    } catch (err) {
      kind = err instanceof SykeError ? err.kind : 'answer';
      this.errors.set(key, kind);
      this.logger.warn(`Read of "${key}" failed: ${String(err?.message).slice(0, 200)}`);
    }
    await this.save();
    return kind;
  }

  async readList() {
    const points = parsePointList(await this.client.points(() => this.sleep(CALL_GAP)));
    if (points.size === 0) {
      throw new SykeError('answer', 'no usable point in the list');
    }
    this.state.list = points;
    this.resolvePoints();
  }

  /** `work(chunk)` for the points, 15 at a time, a second apart. */
  async inChunks(ids, work) {
    for (let i = 0; i < ids.length; i += POINTS_PER_CALL) {
      if (i > 0) await this.sleep(CALL_GAP);
      await work(ids.slice(i, i + POINTS_PER_CALL));
    }
  }

  async readDatums(ids) {
    await this.inChunks(ids, async (chunk) => {
      const { rows } = await this.client.datums(chunk);
      for (const [id, datum] of parseDatums(rows, chunk)) this.noteDatum(id, datum);
    });
  }

  /**
   * A known system is only replaced by itself or by a better one: when it
   * vanishes from an answer, its feature would freeze under a fresh date. A
   * point without any system is normal (70 of 950), but looks like an answer
   * with a hole: the local zero is believed once a second answer, a day later,
   * says the same.
   */
  noteDatum(id, datum) {
    const known = this.state.datums.get(id);
    if (known ? !asGoodAs(datum, known) : !this.isSettled(id, datum)) return;
    this.noSystem.delete(id);
    this.state.datums.set(id, datum);
  }

  isSettled(id, datum) {
    if (datum.key !== FEATURES.LEVEL_LOCAL) return true;
    if (!this.noSystem.has(id)) this.noSystem.set(id, this.monotonic());
    return this.monotonic() - this.noSystem.get(id) >= DAILY_INTERVAL - SLACK;
  }

  async readValues(key, ids) {
    const tally = {};
    await this.inChunks(ids, async (chunk) => {
      const from = dayBefore(this.sourceNow(), QUANTITIES.get(key).windowDays);
      const { rows, serverDate } = await this.client.values(key, chunk, from);
      this.noteServerDate(serverDate);
      const readings = parseReadings(key, rows, chunk, this.sourceNow(), tally);
      for (const id of chunk) {
        this.state.attempted.add(id);
        const reading = readings.get(id);
        const kept = this.state.readings.get(id);
        // The value of a day is refined during the day; an older day never replaces a newer one.
        if (reading && (!kept || reading.day >= kept.day)) this.state.readings.set(id, reading);
      }
    });
    this.noteFlags(key, tally.flags ?? 0);
  }

  /** Log the values left out for their flag, when their number changes. */
  noteFlags(key, count) {
    if (count === (this.flagsLogged.get(key) ?? 0)) return;
    this.flagsLogged.set(key, count);
    if (count > 0) this.logger.info(`${count} value(s) of "${key}" left out for their flag`);
  }

  // --- Gladys devices and states --------------------------------------------------

  /** The feature keys of the device the user created for a point. */
  createdKeys(id) {
    const ids = idsOf(this.gladys, id);
    const prefix = `${ids.device}:`;
    const keys = new Set();
    for (const device of this.gladys.devices ?? []) {
      if (device.external_id !== ids.device) continue;
      for (const feature of device.features ?? []) {
        const externalId = String(feature.external_id ?? '');
        if (externalId.startsWith(prefix)) keys.add(externalId.slice(prefix.length));
      }
    }
    return keys;
  }

  valuesOf(id) {
    const s = this.state;
    const point = s.points.get(id);
    return point
      ? valuesOf(point, s.readings.get(id), s.datums.get(id), this.sourceNow())
      : new Map();
  }

  /** The devices of the configured points that gave a value at least once. */
  devices() {
    const s = this.state;
    const devices = [];
    for (const id of this.ids) {
      const point = s.points.get(id);
      if (!point) continue;
      const known = s.known.get(id) ?? new Set();
      const values = this.valuesOf(id);
      if (values.size > 0) {
        known.add(valueKey(point.quantity, s.datums.get(id)));
        for (const key of values.keys()) known.add(key);
        s.known.set(id, known);
      }
      const keys = new Set([...known, ...this.createdKeys(id)]);
      const device = deviceOf(this.gladys, point, keys);
      if (device.features.length > 0) devices.push(device);
    }
    return devices;
  }

  /** The Discovery tab, published again only when it changed (or on demand). */
  async publishDiscovered({ force = false } = {}) {
    const devices = this.devices();
    const key = JSON.stringify(devices);
    if (!force && key === this.lastDiscovered) return;
    try {
      await this.gladys.publishDiscoveredDevices(devices);
      this.lastDiscovered = key;
    } catch (err) {
      this.logger.warn(`publishDiscoveredDevices failed: ${err?.message}`);
    }
  }

  /** Send the current values, one batch at a time (two at once could arrive out of order). */
  publishStates() {
    this.publishing = this.publishing.then(() => this.sendStates());
    return this.publishing;
  }

  /**
   * What Gladys holds for a feature it gave in `gladys.devices`: what it
   * accepted since, else the last value of its database, which the SDK reads
   * again at each connection and gets with each device created or updated
   * (the object is then a new one: nothing remembered is kept by mistake).
   */
  heldBy(feature, isText) {
    return (
      this.accepted.get(feature) ?? {
        value: isText ? feature.last_value_string : feature.last_value,
        at: Date.parse(feature.last_value_changed),
      }
    );
  }

  /**
   * The current values of the created features that Gladys does not hold yet.
   * The core treats an identical state as a new one (a point in the history,
   * the scenes run again: device.saveState.js), so a measurement it accepted
   * is never sent again as new, neither each day nor at a reconnection.
   *
   * The exception is KEEP_ALIVE, without which the dashboard would hide a
   * value still current. That refresh carries a `created_at`: the core then
   * only moves the date of the value and adds a point to the history, without
   * running the scenes (device.saveHistoricalState.js). It compares dates of
   * the core with the wall clock, as the dashboard does.
   */
  async sendStates() {
    if (this.stopped) return;
    const created = new Map();
    for (const device of this.gladys.devices ?? []) {
      for (const feature of device.features ?? []) created.set(feature.external_id, feature);
    }
    const now = this.now();
    const sent = [];
    for (const state of this.ids.flatMap((id) => statesOf(this.gladys, id, this.valuesOf(id)))) {
      const feature = created.get(state.device_feature_external_id);
      if (!feature) continue;
      const isText = state.text !== undefined;
      const value = isText ? state.text : state.state;
      const held = this.heldBy(feature, isText);
      if (held.value !== value) {
        sent.push({ feature, value, state });
      } else if (!isText && !(now - held.at < KEEP_ALIVE)) {
        const refresh = { ...state, created_at: new Date(now).toISOString() };
        sent.push({ feature, value, state: refresh });
      }
    }
    if (sent.length === 0) return;
    try {
      // Two features per point, 20 points: far below the 100 states of a request.
      await this.gladys.publishStates(sent.map(({ state }) => state));
      for (const { feature, value } of sent) this.accepted.set(feature, { value, at: now });
    } catch (err) {
      this.logger.warn(`Publishing the states failed: ${err?.message}`);
    }
  }

  // --- Status ------------------------------------------------------------------------

  async setStatus(connected, message) {
    const key = JSON.stringify([connected, message ?? null]);
    if (key === this.lastStatus) return;
    this.lastStatus = key;
    await this.gladys
      .setConnectionStatus(connected, message)
      .catch((err) => this.logger.warn(`setConnectionStatus failed: ${err?.message}`));
  }

  isCurrent(id) {
    const s = this.state;
    const point = s.points.get(id);
    return Boolean(
      point &&
      valueKey(point.quantity, s.datums.get(id)) &&
      isFresh(point.quantity, s.readings.get(id), this.sourceNow()),
    );
  }

  /** How the last reading of a point stands now; undefined without one. */
  standing(id) {
    const point = this.state.points.get(id);
    const reading = this.state.readings.get(id);
    return point && reading ? standingOf(point.quantity, reading, this.sourceNow()) : undefined;
  }

  /** What the user should know about the configuration and the points. */
  notes() {
    const s = this.state;
    const notes = [];
    if (this.store?.state === 'failed') notes.push(T.dataUnreadable(this.store.problem));
    if (this.config.invalid.length > 0) notes.push(T.invalid(this.config.invalid));
    if (this.config.ids.length > MAX_POINTS) notes.push(T.tooMany(MAX_POINTS));
    if (s.list.size > 0) {
      const gone = this.ids.filter((id) => !s.list.has(id));
      const closed = gone.filter((id) => s.points.has(id) || this.createdKeys(id).size > 0);
      const unknown = gone.filter((id) => !closed.includes(id));
      if (closed.length > 0) notes.push(T.closed(closed));
      if (unknown.length > 0) notes.push(T.unknown(unknown));
      const noSystem = this.withoutDatum().filter((id) => this.noSystem.has(id));
      if (noSystem.length > 0) notes.push(T.noSystem(noSystem));
      const ahead = this.ids.filter((id) => this.standing(id) === 'ahead');
      if (ahead.length > 0) notes.push(T.clockLate(ahead));
      const silent = this.ids.filter(
        (id) =>
          s.list.has(id) &&
          s.attempted.has(id) &&
          !this.isCurrent(id) &&
          !noSystem.includes(id) &&
          !ahead.includes(id),
      );
      if (silent.length > 0) notes.push(T.silent(silent));
    }
    return notes;
  }

  join(texts) {
    return {
      en: texts.map((t) => t.en).join(' '),
      fr: texts.map((t) => t.fr).join(' '),
    };
  }

  /**
   * Connected only while a point has a current value and a table that gives
   * values still answers. A short failure is not shown (the values are
   * daily): after 3 failures and 6 hours, it is (see isOutage). Without any current value,
   * the last failure is shown at once.
   */
  async refreshStatus() {
    if (this.ids.length === 0) {
      return this.setStatus(
        false,
        this.join(this.config.invalid.length > 0 ? this.notes() : [T.noPoint]),
      );
    }
    const fresh = this.ids.filter((id) => this.isCurrent(id)).length;
    const tables = READ_KEYS.filter((key) => this.needed(key));
    const values = tables.filter((key) => QUANTITIES.has(key));
    const broken = values.filter((key) => this.isBroken(key));
    const outage = this.isOutage(broken, values);
    const texts = [T.ok({ points: this.ids.length, fresh })];
    const pausedUntil = this.client.pausedUntil();
    if (pausedUntil) texts.push(T.paused(this.wallOf(pausedUntil)));
    if (broken.length > 0) {
      texts.push(T.outage(broken));
    } else if (fresh === 0) {
      const failed = tables.find((key) => this.errors.has(key));
      if (failed) texts.push(T.failed(failed, this.errors.get(failed)));
      else if (this.reads.size === 0) texts.push(T.notReadYet);
    } else if (this.errors.has('datums') && this.withoutDatum().length > 0) {
      // A level is not published before its height system is known.
      texts.push(T.failed('datums', this.errors.get('datums')));
    }
    texts.push(...this.notes(), SOURCE);
    return this.setStatus(fresh > 0 && !outage, this.join(texts));
  }

  // --- The configuration screen buttons -------------------------------------------------

  /** One point of the test button, with its value and the day it was measured. */
  line(id, lang) {
    const s = this.state;
    const point = s.points.get(id);
    const colon = lang === 'fr' ? ' :' : ':';
    if (!point) return `- ${id}${colon} ${lang === 'fr' ? 'inconnu' : 'unknown'}`;
    const reading = s.readings.get(id);
    const datum = s.datums.get(id);
    const key = valueKey(point.quantity, datum);
    let text = lang === 'fr' ? 'pas de valeur récente' : 'no recent value';
    if (reading && key) {
      const value = valueText(
        point.quantity,
        publishedValue(point.quantity, reading, datum),
        key,
        lang,
      );
      text = `${value}, ${observedText(reading, this.standing(id), lang)}`;
    }
    return `- ${id} ${point.name || point.lake}, ${QUANTITY[point.quantity][lang]}${colon} ${text}`;
  }

  /** Run `work`, but stop waiting at `deadline` (monotonic). */
  async before(deadline, work) {
    const left = deadline - this.monotonic();
    if (left <= 0) return;
    let timer;
    const timeout = new Promise((resolve) => {
      timer = this.timers.setTimeout(resolve, left);
    });
    try {
      await Promise.race([work(), timeout]);
    } finally {
      this.timers.clearTimeout(timer);
    }
  }

  /** "Test": reads what is due (never sooner than the schedule), shows every point. */
  async testConnection() {
    await this.before(this.monotonic() + ACTION_DEADLINE, () => this.tick());
    if (this.ids.length === 0) {
      return this.join(this.config.invalid.length > 0 ? this.notes() : [T.noPoint]);
    }
    const tables = READ_KEYS.filter((key) => this.needed(key));
    const pausedUntil = this.client.pausedUntil();
    const next = Math.max(
      this.monotonic(),
      pausedUntil,
      Math.min(...tables.map((key) => this.dueAt(key))),
    );
    const notes = [
      ...(pausedUntil ? [T.paused(this.wallOf(pausedUntil))] : []),
      ...tables
        .filter((key) => this.errors.has(key))
        .map((key) => T.failed(key, this.errors.get(key))),
      ...this.notes(),
      ...(this.readable('ice').length > 0 ? [ICE_WARNING] : []),
      SOURCE,
    ];
    const text = (lang) =>
      [
        lang === 'fr'
          ? `Points (prochaine lecture vers ${finnishTime(this.wallOf(next))}, heure finlandaise) :`
          : `Points (next read about ${finnishTime(this.wallOf(next))}, Finnish time):`,
        ...this.ids.map((id) => this.line(id, lang)),
        ...notes.map((note) => note[lang]),
      ].join('\n');
    return { en: text('en'), fr: text('fr') };
  }

  /** The first house of Gladys with a position, or null (never logged nor sent anywhere). */
  async home() {
    try {
      const houses = await this.gladys.getHouses();
      const house = houses.find(
        (h) => Number.isFinite(h?.latitude) && Number.isFinite(h?.longitude),
      );
      return house ? { lat: house.latitude, lon: house.longitude } : null;
    } catch (err) {
      this.logger.warn(`Houses not read: ${String(err?.message).slice(0, 100)}`);
      return null;
    }
  }

  /** Read the list for the search when it is missing or a week old, never alongside a tick. */
  async refreshListForSearch() {
    const due = () => this.isDue('list') && !this.client.pausedUntil();
    if (!due()) return;
    await this.before(this.monotonic() + ACTION_DEADLINE, () =>
      this.enqueue(async () => {
        if (!this.stopped && due()) await this.read('list');
      }),
    );
  }

  /**
   * "Search points": by lake, place or number; nothing typed: the nearest
   * points of each quantity. The distance is computed here, the position of
   * the house never leaves the container.
   */
  async search(fields = {}) {
    const query = String(fields?.query ?? '')
      .trim()
      .slice(0, 80);
    await this.refreshListForSearch();
    const points = [...this.state.list.values()];
    if (points.length === 0) {
      const pausedUntil = this.client.pausedUntil();
      return pausedUntil ? T.paused(this.wallOf(pausedUntil)) : T.listUnavailable;
    }
    const home = await this.home();
    let shown;
    let more = 0;
    if (searchable(query)) {
      const matches = byDistance(searchPoints(points, query), home);
      if (matches.length === 0) return T.noMatch(query);
      shown = matches.slice(0, SEARCH_SHOWN);
      more = matches.length - shown.length;
    } else {
      if (!home) return T.noHome;
      shown = [...QUANTITIES.keys()].flatMap((quantity) =>
        byDistance(
          points.filter((p) => p.quantity === quantity && !p.irregular),
          home,
        ).slice(0, NEAREST_SHOWN),
      );
    }
    const line = ({ point, km }, lang) => {
      const where = [
        point.town,
        km === null ? '' : `${Math.round(km)} km`,
        point.irregular ? (lang === 'fr' ? 'mesures irrégulières' : 'irregular measurements') : '',
      ].filter(Boolean);
      const name = point.name || point.lake || '?';
      return `- ${point.id}${lang === 'fr' ? ' :' : ':'} ${name} (${where.join(', ')}), ${QUANTITY[point.quantity][lang]}`;
    };
    const ice = shown.some(({ point }) => point.quantity === 'ice');
    const text = (lang) =>
      [
        lang === 'fr' ? 'Copiez les numéros dans « Points » :' : 'Copy the numbers into "Points":',
        ...shown.map((entry) => line(entry, lang)),
        ...(more > 0 ? [lang === 'fr' ? `… et ${more} de plus.` : `… and ${more} more.`] : []),
        ...(ice ? [ICE_WARNING[lang]] : []),
        SOURCE[lang],
      ].join('\n');
    return { en: text('en'), fr: text('fr') };
  }
}
