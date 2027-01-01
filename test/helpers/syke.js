// -----------------------------------------------------------------------------
// A fake hydrology interface, behind the fetch of src/http.js: synthetic
// tables shaped like the real ones (checked on 2027-01-01), never a copy of a
// real answer. It applies the filters the module sends, the page size of 500
// and the limit of 100 nodes of the real service. Every call is recorded.
// -----------------------------------------------------------------------------

import { setFetch } from '../../src/http.js';
import { API_PATH } from '../../src/constants.js';

setFetch(async (url) => {
  throw new Error(`Network call without a fake service in a test: ${url}`);
});

/** A Response with a JSON body. */
export const json = (body, status = 200, headers = {}) =>
  new Response(typeof body === 'string' ? body : JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });

/** The OData envelope of a table. */
export const envelope = (table, value, extra = {}) => ({
  'odata.metadata': `https://example.test/odata/$metadata#${table}`,
  ...extra,
  value,
});

export const SUURE = { level: 1, flow: 2, temperature: 11, ice: 9 };

/** A row of `Paikka`. */
export const place = (id, quantity, name, more = {}) => ({
  Paikka_Id: id,
  Suure_Id: SUURE[quantity],
  Tila_Id: 1,
  Nimi: name,
  KuntaNimi: 'Testikunta',
  JarviNimi: null,
  KoordLat: '613000',
  KoordLong: '240000',
  ...more,
});

export const datum = (id, system, offset) => ({
  Paikka_Id: id,
  Korkeustaso_Id: 5,
  TasoKoordinaatisto: system,
  Tasokorjaus: offset,
});

/** A daily value. `flag`: a number, null, or undefined (the temperature has none). */
export const daily = (id, day, value, flag) => ({
  Paikka_Id: id,
  Aika: `${day}T00:00:00`,
  Arvo: value,
  ...(flag === undefined ? {} : { Lippu_id: flag, Lippu_Id: flag }),
});

/** The default tables: one point of each quantity, measured on 2026-12-31. */
export const defaultTables = () => ({
  Paikka: [
    place(10, 'level', 'Testijärvi, Ranta'),
    place(20, 'flow', 'Testikoski'),
    place(30, 'temperature', 'Testijärvi, Laituri'),
    place(40, 'ice', 'Testijärvi, Selkä'),
  ],
  VedenkTasoTieto: [datum(10, 'N60', 7000), datum(10, 'N2000', 7025)],
  Vedenkorkeus: [daily(10, '2026-12-31', 112, 108), daily(10, '2026-12-30', 110, null)],
  Virtaama: [daily(20, '2026-12-31', '14.01', null)],
  LampoPintavesi: [daily(30, '2026-12-31', '0.5')],
  Jaanpaksuus: [daily(40, '2026-12-30', 22, 41), daily(40, '2026-12-20', 15, 41)],
});

const nodes = (filter) => (filter.match(/ (eq|ne|ge|and|or) /g) ?? []).length * 2 + 1;

/**
 * Install the fake service. `svc.tables` holds the rows; `svc.override[table]`
 * answers instead (a function (call) => Response, or throwing); `svc.calls`
 * records { table, query, headers, at }.
 */
export function installService(now) {
  const svc = {
    tables: defaultTables(),
    override: {},
    calls: [],
    count: (table) => svc.calls.filter((c) => !table || c.table === table).length,
    restore: undefined,
  };
  const previous = setFetch(async (url, init = {}) => {
    const { pathname, searchParams } = new URL(url);
    if (!pathname.startsWith(`${API_PATH}/`)) throw new Error(`Unexpected path: ${pathname}`);
    const table = pathname.slice(API_PATH.length + 1);
    const query = Object.fromEntries(searchParams);
    const call = { table, query, headers: init.headers, at: now() };
    svc.calls.push(call);
    if (svc.override[table]) return svc.override[table](call);
    const filter = query.$filter ?? '';
    if (nodes(filter) > 100) return json({ 'odata.error': { message: 'node count' } }, 400);
    const ids = [...filter.matchAll(/Paikka_Id eq (\d+)/g)].map((m) => Number(m[1]));
    const since = /Aika ge datetime'([^']+)'/.exec(filter)?.[1] ?? '';
    const flags = [...filter.matchAll(/Lippu_Id eq (\d+)/g)].map((m) => Number(m[1]));
    let rows = svc.tables[table].filter(
      (row) =>
        (ids.length === 0 || ids.includes(row.Paikka_Id)) &&
        (!since || row.Aika >= since) &&
        (flags.length === 0 || flags.includes(row.Lippu_Id)) &&
        (!filter.includes('Tila_Id ne 2') || row.Tila_Id !== 2),
    );
    const extra = query.$inlinecount ? { 'odata.count': String(rows.length) } : {};
    if (query.$orderby === 'Aika desc') rows.sort((a, b) => (a.Aika < b.Aika ? 1 : -1));
    rows = rows.slice(Number(query.$skip ?? 0)).slice(0, 500);
    return json(envelope(table, rows, extra), 200, { date: new Date(now()).toUTCString() });
  });
  svc.restore = () => setFetch(previous);
  return svc;
}
