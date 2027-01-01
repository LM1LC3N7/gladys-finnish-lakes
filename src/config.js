// -----------------------------------------------------------------------------
// The configuration the user fills (manifest `config_schema`), normalized so
// the rest of the code never deals with strings or `undefined`.
// -----------------------------------------------------------------------------

import { MAX_POLL_HOURS, MIN_POLL_HOURS } from './constants.js';

// Defaults: they MUST match the `default` values of the manifest
// (test/manifest.test.js checks it).
export const DEFAULT_CONFIG = {
  points: '',
  poll_hours: 6,
};

/** "527", 527 -> 527; anything else -> null (`Paikka_Id` of the source). */
export function pointId(value) {
  const text = String(value ?? '').trim();
  return /^[1-9][0-9]{0,6}$/.test(text) ? Number(text) : null;
}

/** "Näsijärvi, Tampere" -> "nasijarvi tampere": lower case, no accents, words only. */
export function searchable(text) {
  return String(text ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/** "527, 1708; 2521" -> the point numbers, and the words that are not numbers. */
export function parsePoints(text) {
  const ids = [];
  const invalid = [];
  for (const word of String(text ?? '')
    .slice(0, 2000)
    .split(/[\s,;]+/)
    .filter(Boolean)) {
    const id = pointId(word);
    if (id === null) {
      if (invalid.length < 5) invalid.push(word.slice(0, 30));
    } else if (!ids.includes(id)) {
      ids.push(id);
    }
  }
  return { ids, invalid };
}

const number = (value, fallback, min, max) => {
  const text = typeof value === 'string' ? value.trim() : value;
  const n = typeof text === 'number' ? text : typeof text === 'string' && text ? +text : NaN;
  return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : fallback;
};

export function normalizeConfig(raw = {}) {
  const source = raw && typeof raw === 'object' ? raw : {};
  return {
    ...parsePoints(source.points ?? DEFAULT_CONFIG.points),
    pollHours: number(source.poll_hours, DEFAULT_CONFIG.poll_hours, MIN_POLL_HOURS, MAX_POLL_HOURS),
  };
}
