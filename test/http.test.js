// -----------------------------------------------------------------------------
// HTTP and the client, against a real local server (test/kit/http.mjs): the
// bounded body, the error body, Retry-After, no redirection, the pause.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { httpServer, reply } from './kit/http.mjs';
import { testClock } from './kit/clock.mjs';
import { getJson, retryAfterMs, setFetch, setOrigin } from '../src/http.js';
import { SykeClient, tablePath } from '../src/client.js';
import { API_PATH, MAX_ERROR_BODY, PAUSE_MAX, PAUSE_MIN, USER_AGENT } from '../src/constants.js';
import { envelope } from './helpers/syke.js';

/** A real fetch to a local server for the duration of a test. */
async function serve(t, routes = {}) {
  const srv = await httpServer({ routes });
  const previousFetch = setFetch((...args) => globalThis.fetch(...args));
  const previousOrigin = setOrigin(srv.url);
  t.after(async () => {
    setFetch(previousFetch);
    setOrigin(previousOrigin);
    await srv.close();
  });
  return srv;
}

const LEVEL = `${API_PATH}/Vedenkorkeus`;
const values = (client) => client.values('level', [1, 2], '2026-12-26');

test('a GET with the User-Agent of the module, the OData query encoded', async (t) => {
  const srv = await serve(t, { [`GET ${LEVEL}`]: envelope('Vedenkorkeus', [{ a: 1 }]) });
  const client = new SykeClient({ monotonic: () => performance.now() });
  const { rows, serverDate } = await values(client);
  assert.deepEqual(rows, [{ a: 1 }]);
  assert.ok(Number.isFinite(serverDate));
  const [request] = srv.requests;
  assert.equal(request.headers['user-agent'], USER_AGENT);
  assert.equal(request.headers.accept, 'application/json');
  assert.deepEqual(request.query, {
    $filter: "(Paikka_Id eq 1 or Paikka_Id eq 2) and Aika ge datetime'2026-12-26T00:00:00'",
    $orderby: 'Aika desc',
  });
  assert.doesNotMatch(tablePath('X', { $filter: 'a eq 1' }), /[ +]/);
});

test('a server that never answers: the call ends after 30 seconds', async (t) => {
  await serve(t, { '/mute': 'silent' });
  const asked = [];
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  t.mock.method(AbortSignal, 'timeout', (ms) => {
    asked.push(ms);
    return timeout(50);
  });
  let timer;
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('still waiting')), 5_000);
  });
  t.after(() => clearTimeout(timer));
  await assert.rejects(Promise.race([getJson('/mute'), late]), /network timeout/);
  assert.deepEqual(asked, [30_000]);
});

test('a redirection is never followed', async (t) => {
  const srv = await serve(t, { '/a': reply(302, '', { location: '/b' }), '/b': { ok: true } });
  await assert.rejects(getJson('/a'), { name: 'NetworkError' });
  assert.equal(srv.count('/b'), 0);
});

test('a body past its bound is cut: announced, or streamed without a length', async (t) => {
  await serve(t, {
    '/announced': reply(200, '{"a":1}', { 'content-length': '5000' }),
    '/streamed': reply(200, 'x'.repeat(5000), { 'transfer-encoding': 'chunked' }),
    '/small': reply(200, '{"a":1}', { 'transfer-encoding': 'chunked' }),
  });
  await assert.rejects(getJson('/announced', { maxBytes: 1000 }), /answer too large/);
  await assert.rejects(getJson('/streamed', { maxBytes: 1000 }), /answer too large/);
  assert.deepEqual((await getJson('/small', { maxBytes: 1000 })).body, { a: 1 });
});

test('the body of an error is read whatever its Content-Type, and bounded', async (t) => {
  await serve(t, {
    '/bad': reply(400, '{"odata.error":{}}', { 'content-type': 'text/html' }),
    '/huge': reply(500, 'x'.repeat(MAX_ERROR_BODY + 1)),
  });
  const answer = await getJson('/bad', { maxBytes: 5 });
  assert.deepEqual([answer.status, answer.body], [400, { 'odata.error': {} }]);
  await assert.rejects(getJson('/huge'), /answer too large/);
});

test('Retry-After: seconds, or a date read against the server Date', () => {
  const server = Date.UTC(2026, 11, 20, 12, 0);
  assert.equal(retryAfterMs('120', server, 0), 120_000);
  assert.equal(retryAfterMs('Sun, 20 Dec 2026 12:05:00 GMT', server, server - 3_600_000), 300_000);
  assert.equal(retryAfterMs('Sun, 20 Dec 2026 12:05:00 GMT', NaN, server), 300_000);
  for (const bad of ['soon', '-5', '', null]) {
    assert.equal(retryAfterMs(bad, server, server), undefined, String(bad));
  }
});

test('the pause: a 429, Retry-After within 1 min..6 h, doubling without it, lifted by an answer', async (t) => {
  const srv = await serve(t);
  const clock = testClock();
  let changes = 0;
  const client = new SykeClient({
    monotonic: clock.monotonic,
    wallNow: clock.now,
    onChange: () => (changes += 1),
  });
  const route = (status, headers = {}) => (srv.routes[LEVEL] = reply(status, '{}', headers));
  const left = () => client.pause.until - clock.monotonic();
  route(429, { 'retry-after': '1' });
  await assert.rejects(values(client), { kind: 'limited' });
  assert.ok(Math.abs(left() - PAUSE_MIN) < 10, 'at least a minute');
  await assert.rejects(values(client), /paused/);
  assert.equal(srv.requests.length, 1, 'no call during the pause');
  await clock.advance(PAUSE_MIN);
  route(429);
  await assert.rejects(values(client), { kind: 'limited' });
  assert.ok(Math.abs(left() - 20 * 60_000) < 10, 'doubles');
  await clock.advance(20 * 60_000);
  route(503, { 'retry-after': String(48 * 3600) });
  await assert.rejects(values(client), { kind: 'limited' });
  assert.ok(left() <= PAUSE_MAX && left() > PAUSE_MAX - 1000, 'never past 6 h');
  await clock.advance(PAUSE_MAX);
  srv.routes[LEVEL] = envelope('Vedenkorkeus', []);
  await values(client);
  assert.equal(client.pause, null);
  assert.equal(changes, 4);
});

test('a 5xx without Retry-After fails its call only: no pause', async (t) => {
  const srv = await serve(t, { [LEVEL]: reply(500, '<html>') });
  const client = new SykeClient({ monotonic: () => performance.now() });
  await assert.rejects(values(client), { kind: 'server' });
  assert.equal(client.pausedUntil(), 0);
  srv.routes[LEVEL] = reply(403, 'no');
  await assert.rejects(values(client), { kind: 'http' });
  srv.routes[LEVEL] = 'drop';
  await assert.rejects(values(client), { kind: 'network' });
});

test('an answer that is not the table asked for is an unexpected answer, never an empty one', async (t) => {
  const srv = await serve(t);
  const client = new SykeClient({ monotonic: () => performance.now() });
  for (const body of ['<html>', '', '{}', '[]', 'null', '{"value":[]}', envelope('Lippu', [])]) {
    srv.routes[LEVEL] = reply(200, body);
    await assert.rejects(values(client), { kind: 'answer' }, JSON.stringify(body));
  }
  srv.routes[LEVEL] = reply(200, { ...envelope('Vedenkorkeus', []), value: {} });
  await assert.rejects(values(client), { kind: 'answer' });
});

test('an empty list of points is refused as such', async (t) => {
  const empty = envelope('Paikka', [], { 'odata.count': '0' });
  await serve(t, { [`${API_PATH}/Paikka`]: empty });
  const client = new SykeClient({ monotonic: () => performance.now() });
  await assert.rejects(
    client.points(async () => {}),
    /empty list of points/,
  );
});
