// -----------------------------------------------------------------------------
// A LakesApp on the SDK's fake Gladys, wired as index.js wires it, with the
// fake service (test/helpers/syke.js), an in-memory /data (memfs) and a
// virtual clock (test/kit/clock.mjs).
// -----------------------------------------------------------------------------

import './coreConstants.js';
import { createFakeGladys } from '@gladysassistant/integration-sdk/testing';
import { LakesApp } from '../../src/app.js';
import { FileStore } from '../../src/store.js';
import { wire } from '../../src/wiring.js';
import { testClock } from '../kit/clock.mjs';
import { memFs } from './memfs.js';
import { installService } from './syke.js';

// 2027-01-01 12:00 UTC (14:00 in Finland).
export const NOON = Date.UTC(2027, 0, 1, 12, 0);
export const STATE_PATH = '/data/finnish-lakes-state.json';
export const MIN = 60_000;
export const HOUR = 60 * MIN;
export const DAY = 24 * HOUR;

export function memoryLogger() {
  const lines = [];
  const log =
    (level) =>
    (...args) =>
      lines.push(
        `${level} ${args.map((a) => (a instanceof Error ? a.message : String(a))).join(' ')}`,
      );
  return { lines, info: log('info'), warn: log('warn'), error: log('error'), debug: log('debug') };
}

/**
 * options: `config`, `fs` (/data), `houses`, `devices` (already created in
 * Gladys before the start), `created` (the user creates every
 * discovered device after the start), `wallShift` (an error of the container
 * clock, ms), `random` (the share of the spreading), `configure(svc)` before
 * the start.
 */
export async function setup({
  config = {},
  fs = memFs(),
  houses = [],
  devices = [],
  created = true,
  wallShift = 0,
  start = NOON,
  random = () => 0,
  configure = () => {},
} = {}) {
  const clock = testClock({ start });
  const logger = memoryLogger();
  const svc = installService(() => clock.now());
  configure(svc);
  const gladys = createFakeGladys({
    config: { points: '10, 20, 30, 40', ...config },
    houses,
    devices,
  });
  storeStates(gladys.fake, clock.now);
  const timers = clock.timers;
  const store = new FileStore({ fs, timers, monotonic: clock.monotonic, logger });
  const app = new LakesApp({
    gladys,
    store,
    logger,
    now: () => clock.now() + wallShift,
    monotonic: clock.monotonic,
    timers,
    random,
  });
  wire(gladys, app, logger);
  const h = { app, gladys, clock, svc, fs, logger, store };
  // The start sleeps between calls on the virtual clock: moved on until done.
  await finish(h, gladys.connect());
  await settle(h);
  if (created) {
    for (const device of gladys.fake.discoveredDevices) await gladys.fake.deviceCreated(device);
    await settle(h);
  }
  return h;
}

/**
 * The fake Gladys forgets the states it receives; the core writes them in its
 * devices (device.saveState.js, saveHistoricalState.js, saveStringState.js)
 * and gives them back at the next connection.
 */
function storeStates(fake, now) {
  const route = fake.route.bind(fake);
  fake.route = (method, path, body) => {
    const answer = route(method, path, body);
    if (`${method} ${path}` !== 'POST /state') return answer;
    const features = fake.devices.flatMap((d) => d.features);
    for (const { device_feature_external_id: id, state, text, created_at: at } of body.states) {
      const feature = features.find((f) => f.external_id === id);
      if (!feature) continue;
      if (text !== undefined) feature.last_value_string = text;
      else feature.last_value = state;
      feature.last_value_changed = at ?? new Date(now()).toISOString();
    }
    return answer;
  };
}

/** Gladys goes away and comes back: the SDK reads the devices again, then "connected". */
export async function reconnect(h) {
  await h.gladys.disconnect();
  await finish(h, h.gladys.connect());
  await settle(h);
}

/** Move the virtual clock on, second by second, until `promise` settles (bounded). */
export async function finish(h, promise) {
  let done = false;
  const end = promise.finally(() => (done = true));
  end.catch(() => {});
  for (let i = 0; i < 300 && !done; i += 1) await h.clock.advance(1_000);
  if (!done) throw new Error('not finished after 300 s');
  return end;
}

/** Let a running round finish: its gaps run on the virtual clock. */
export async function settle(h) {
  await h.clock.advance(0);
  for (let i = 0; i < 200 && h.app.ticking; i += 1) await h.clock.advance(1_000);
  if (h.app.ticking) throw new Error('the round did not finish');
}

/** Advance the clock minute by minute, every round finished before the next minute. */
export async function advance(h, ms) {
  const end = h.clock.now() + ms;
  while (h.clock.now() < end) {
    await h.clock.advance(Math.min(MIN, end - h.clock.now()));
    await settle(h);
  }
}

export const action = async (h, key, fields) =>
  (await finish(h, h.gladys.fake.action(key, fields))).data.message;

/** The last state published for a feature of a point. */
export const lastOf = (h, id, key) =>
  h.gladys.fake.lastState(h.gladys.externalIds('point', String(id)).feature(key));

/** Every state published for a feature of a point, in order. */
export const sentOf = (h, id, key) =>
  h.gladys.fake.states.filter(
    (s) => s.device_feature_external_id === h.gladys.externalIds('point', String(id)).feature(key),
  );

export const status = (h) => h.gladys.fake.connectionStatus;

export async function teardown(h) {
  h.svc.restore();
  await h.app.stop();
  await h.gladys.fake.shutdown().catch(() => {});
}
