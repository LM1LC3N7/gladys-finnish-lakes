// -----------------------------------------------------------------------------
// Real clock (sped up 10,800 times: 3 hours last a second): the levels are
// read once per interval, never faster, whatever the ticks; measured on the
// real monotonic clock with wide margins. The app is stopped in t.after.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import './helpers/coreConstants.js';
import { createFakeGladys } from '@gladysassistant/integration-sdk/testing';
import { LakesApp } from '../src/app.js';
import { FileStore } from '../src/store.js';
import { measurePeriod, realClock, spyOn } from './kit/clock.mjs';
import { memFs } from './helpers/memfs.js';
import { HOUR, memoryLogger } from './helpers/harness.js';
import { installService } from './helpers/syke.js';

test('an interval of 3 hours: reads 3 hours apart (0.95 to 1.5 of it)', async (t) => {
  const clock = realClock({ speed: 10_800 });
  const svc = installService(clock.now);
  const gladys = createFakeGladys({ config: {} });
  const logger = memoryLogger();
  const store = new FileStore({
    fs: memFs(),
    timers: clock.timers,
    monotonic: clock.monotonic,
    logger,
  });
  const app = new LakesApp({
    gladys,
    store,
    logger,
    now: clock.now,
    monotonic: clock.monotonic,
    timers: clock.timers,
  });
  t.after(async () => {
    await app.stop();
    clock.close();
    svc.restore();
  });
  const spy = spyOn(app, 'readValues', clock);
  await app.ready();
  await app.start({ points: '10', poll_hours: 3 });
  const gaps = await measurePeriod(spy, {
    count: 4,
    min: 0.95 * 3 * HOUR,
    max: 1.5 * 3 * HOUR,
    timeoutMs: 20_000,
  });
  assert.equal(gaps.length, 3);
});
