// -----------------------------------------------------------------------------
// Generates cover.png (800×534, the store size): a winter dusk over a lake,
// firs on the far shore, ice floes, a gauge standing in the water and a cut of
// the ice with its thickness. No logo: the one of Syke is a mark reserved for
// the press and its partners (see TODO.md "Decisions").
// Plain Node (zlib), no dependency. Run: npm run cover
// -----------------------------------------------------------------------------

import { writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

const WIDTH = 800;
const HEIGHT = 534;

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) {
    c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  return c >>> 0;
});

function crc32(buffer) {
  let c = 0xffffffff;
  for (const byte of buffer) {
    c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

const mix = (a, b, t) => a.map((v, i) => Math.round(v + (b[i] - v) * Math.min(1, Math.max(0, t))));

const SKY_TOP = [22, 40, 84];
const SKY_LOW = [244, 176, 150];
const FAR = [58, 84, 104];
const FIR = [18, 44, 48];
const WATER = [26, 84, 118];
const DEEP = [8, 32, 58];
const ICE = [214, 236, 246];
const GAUGE = [248, 248, 242];
const MARK = [24, 92, 150];

const SHORE = 262;
const SURFACE = 330;

/** The height of the firs at column x: a row of triangles of uneven sizes. */
function firs(x) {
  let top = 0;
  for (let i = -1; i < 36; i += 1) {
    const centre = i * 24 + 9 * Math.sin(i * 2.3);
    const height = 46 + 26 * Math.sin(i * 1.7) ** 2;
    top = Math.max(top, height - Math.abs(x - centre) * 3.4);
  }
  return Math.max(8, top);
}

/** The lower face of the ice at column x: 54 px thick, a little uneven. */
const iceBottom = (x) => SURFACE + 54 + 3 * Math.sin(x / 37) + 2 * Math.sin(x / 11);

/** Cracks: open water between the floes. */
const isCrack = (x, y) =>
  [212, 655].some((c) => Math.abs(x - c - (y - SURFACE) * 0.25) < 9 + 3 * Math.sin(y / 7));

function pixel(x, y) {
  let color = mix(SKY_TOP, SKY_LOW, y / SHORE);
  const sun = Math.hypot(x - 600, y - 214);
  if (sun < 40) color = mix([255, 232, 190], color, sun / 60);
  // The far hills, then the firs of the shore.
  if (y > 214 - 22 * Math.sin(x / 120 + 1)) color = mix(FAR, color, 0.25);
  if (y > SHORE - firs(x)) color = FIR;
  // The snow on the ice, up to the edge of the cut.
  if (y >= SHORE) color = mix([178, 206, 226], [240, 248, 252], (y - SHORE) / (SURFACE - SHORE));
  // The cut: ice, then the water under it.
  if (y >= SURFACE) {
    const bottom = iceBottom(x);
    if (y < bottom && !isCrack(x, y)) {
      color = mix(ICE, [132, 190, 218], (y - SURFACE) / 60);
      if ((x * 7 + y * 13) % 97 < 2) color = mix(color, [255, 255, 255], 0.7);
    } else {
      color = mix(WATER, DEEP, (y - SURFACE) / 190);
      if ((x + Math.round(y * 2.1)) % 61 < 2 && y > bottom) color = mix(color, ICE, 0.18);
    }
  }
  // The thickness: an arrow between the two faces of the ice.
  const bottom = iceBottom(470);
  const arrow = y >= SURFACE && y <= bottom;
  if (arrow) {
    const tip = Math.min(y - SURFACE, bottom - y);
    if (Math.abs(x - 470) < 3 || (tip < 12 && Math.abs(x - 470) < 3 + tip)) color = MARK;
  }
  if (Math.abs(x - 470) < 30 && (Math.abs(y - SURFACE) < 2 || Math.abs(y - bottom) < 2)) {
    color = MARK;
  }
  // The gauge: a white board with blue graduations, half in the water.
  if (Math.abs(x - 330) < 17 && y > 170 && y < 500) {
    const wet = y >= SURFACE ? 0.35 : 0;
    color = mix(GAUGE, WATER, wet);
    if ((y - 170) % 20 < 4 && x < 334) color = mix(MARK, WATER, wet);
    if ((y - 170) % 100 < 8 && x < 342) color = mix(MARK, WATER, wet);
  }
  return color;
}

const raw = Buffer.alloc((WIDTH * 3 + 1) * HEIGHT);
for (let y = 0; y < HEIGHT; y += 1) {
  const row = y * (WIDTH * 3 + 1);
  raw[row] = 0;
  for (let x = 0; x < WIDTH; x += 1) {
    const [r, g, b] = pixel(x, y);
    raw.set([r, g, b], row + 1 + x * 3);
  }
}

const header = Buffer.alloc(13);
header.writeUInt32BE(WIDTH, 0);
header.writeUInt32BE(HEIGHT, 4);
header[8] = 8; // bit depth
header[9] = 2; // RGB
const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk('IHDR', header),
  chunk('IDAT', deflateSync(raw, { level: 9 })),
  chunk('IEND', Buffer.alloc(0)),
]);
writeFileSync(new URL('../cover.png', import.meta.url), png);
console.log(`cover.png: ${WIDTH}×${HEIGHT}, ${png.length} bytes`);
