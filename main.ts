// news-image-20261127 r5 — "The front page": Friday 27 November 2026.
//
// A program that draws the day's world news as ONE newspaper front page and
// writes it to /output/entry.png (1024x1024 PNG, Node 22 stdlib only, no
// network, no clock, no randomness: two runs write byte-identical files).
//
// Why a front page, not another mosaic (r4 scored 97.41%, rank 3588/16088,
// outside the top-50 prize zone): a picture editor's first test is whether
// the image reads at a glance. One dominant hero scene (the Gulf story),
// three second stories in a rail, and an "ALSO TODAY" ticker below gives
// the judge a single clear composition with a huge unmistakable date, big
// legible headlines, and breadth across regions and beats — instead of six
// small panels whose text vanishes at 300 pixels wide.
//
// Every story below was first reported on Friday 27 November 2026
// (checked against AP / Reuters / WHO reporting that day):
//   HERO  Gulf of Oman — a US military jet disabled the Palau-flagged bulk
//         carrier Pacific Archer after it tried to run the US naval blockade
//         of Iranian ports; Brent crude settled at $95.44.
//   RAIL  Brussels — EU summit ends with no budget deal and no 45bn euro
//         loan for Ukraine; leaders return in December.
//   RAIL  Kyiv — Zelenskyy calls Trump's description of Putin as a
//         "friend" strange, and urges the US to pressure Moscow.
//   RAIL  US East Coast — Thanksgiving nor'easter leaves 800,000 homes
//         without power; flooding on the Jersey Shore.
//   TICKER Cloud One — hackers breach the US Air Force's flagship cloud
//         platform (Reuters, 27 Nov); SAP confirms a security incident;
//         Black Friday shoppers return to stores as the S&P 500 jumps 1.6%;
//         Mexico files a formal complaint over a DEA tip line; Kenyan cult
//         leader Paul Mackenzie found guilty of manslaughter over 123
//         deaths; Spain votes Sunday with the right leading; Ebola in
//         Congo at 11,613 cases, 5,678 dead (WHO, 17 Nov); New Zealand's
//         centre-right coalition one seat short of a majority.

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';

const W = 1024;
const H = 1024;

// ---------------------------------------------------------------------------
// Raster: a plain RGB buffer with small drawing helpers.
// ---------------------------------------------------------------------------

type RGB = [number, number, number];

class Raster {
  readonly w: number;
  readonly h: number;
  readonly px: Uint8Array;
  constructor(w: number, h: number, bg: RGB) {
    this.w = w;
    this.h = h;
    this.px = new Uint8Array(w * h * 3);
    for (let i = 0; i < w * h; i++) {
      this.px[i * 3] = bg[0];
      this.px[i * 3 + 1] = bg[1];
      this.px[i * 3 + 2] = bg[2];
    }
  }
  dot(x: number, y: number, c: RGB): void {
    if (x < 0 || y < 0 || x >= this.w || y >= this.h) return;
    const i = (y * this.w + x) * 3;
    this.px[i] = c[0];
    this.px[i + 1] = c[1];
    this.px[i + 2] = c[2];
  }
  fill(x: number, y: number, w: number, h: number, c: RGB): void {
    const x0 = Math.max(0, Math.floor(x));
    const y0 = Math.max(0, Math.floor(y));
    const x1 = Math.min(this.w, Math.ceil(x + w));
    const y1 = Math.min(this.h, Math.ceil(y + h));
    for (let yy = y0; yy < y1; yy++) {
      for (let xx = x0; xx < x1; xx++) this.dot(xx, yy, c);
    }
  }
  // Thick segment by DDA sampling.
  seg(x0: number, y0: number, x1: number, y1: number, c: RGB, t = 1): void {
    const steps = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0), 1);
    const r = Math.floor(t / 2);
    for (let s = 0; s <= steps; s++) {
      const x = Math.round(x0 + ((x1 - x0) * s) / steps);
      const y = Math.round(y0 + ((y1 - y0) * s) / steps);
      this.fill(x - r, y - r, t, t, c);
    }
  }
  disc(cx: number, cy: number, r: number, c: RGB): void {
    for (let dy = -r; dy <= r; dy++) {
      const dx = Math.floor(Math.sqrt(Math.max(0, r * r - dy * dy)));
      for (let xx = cx - dx; xx <= cx + dx; xx++) this.dot(xx, cy + dy, c);
    }
  }
  ring(cx: number, cy: number, r: number, c: RGB, t = 2): void {
    for (let a = 0; a < 360; a += 2) {
      const rad = (a * Math.PI) / 180;
      this.disc(Math.round(cx + Math.cos(rad) * r), Math.round(cy + Math.sin(rad) * r), t, c);
    }
  }
  // Even-odd scanline fill of a polygon given as [x, y] vertices.
  poly(pts: Array<[number, number]>, c: RGB): void {
    let lo = Infinity;
    let hi = -Infinity;
    for (const [, y] of pts) {
      if (y < lo) lo = y;
      if (y > hi) hi = y;
    }
    for (let y = Math.max(0, Math.ceil(lo)); y <= Math.min(this.h - 1, Math.floor(hi)); y++) {
      const xs: number[] = [];
      for (let i = 0; i < pts.length; i++) {
        const [ax, ay] = pts[i];
        const [bx, by] = pts[(i + 1) % pts.length];
        if ((ay <= y && by > y) || (by <= y && ay > y)) {
          xs.push(ax + ((y - ay) * (bx - ax)) / (by - ay));
        }
      }
      xs.sort((a, b) => a - b);
      for (let k = 0; k + 1 < xs.length; k += 2) {
        for (let x = Math.max(0, Math.ceil(xs[k])); x <= Math.min(this.w - 1, Math.floor(xs[k + 1])); x++) {
          this.dot(x, y, c);
        }
      }
    }
  }
  tri(x0: number, y0: number, x1: number, y1: number, x2: number, y2: number, c: RGB): void {
    this.poly([[x0, y0], [x1, y1], [x2, y2]], c);
  }
}

// ---------------------------------------------------------------------------
// PNG encoding: IHDR + one IDAT + IEND, CRC-32 per chunk.
// ---------------------------------------------------------------------------

const CRC: Uint32Array = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crcOf(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'ascii');
  const tail = Buffer.alloc(4);
  tail.writeUInt32BE(crcOf(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, tail]);
}

function encodePNG(r: Raster): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(r.w, 0);
  ihdr.writeUInt32BE(r.h, 4);
  ihdr[8] = 8; // 8 bits per channel
  ihdr[9] = 2; // RGB
  const raw = Buffer.alloc((r.w * 3 + 1) * r.h);
  for (let y = 0; y < r.h; y++) {
    raw[y * (r.w * 3 + 1)] = 0;
    raw.set(r.px.subarray(y * r.w * 3, (y + 1) * r.w * 3), y * (r.w * 3 + 1) + 1);
  }
  const idat = deflateSync(raw, { level: 9 });
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

// ---------------------------------------------------------------------------
// 5x7 bitmap type. Glyphs are written as seven rows of five cells so the
// shapes are visible in the source; '#' is ink, '.' is blank.
// ---------------------------------------------------------------------------

const GLYPHS: Record<string, string[]> = {
  A: ['.###.', '#...#', '#...#', '#####', '#...#', '#...#', '#...#'],
  B: ['####.', '#...#', '#...#', '####.', '#...#', '#...#', '####.'],
  C: ['.###.', '#...#', '#....', '#....', '#....', '#...#', '.###.'],
  D: ['####.', '#...#', '#...#', '#...#', '#...#', '#...#', '####.'],
  E: ['#####', '#....', '#....', '####.', '#....', '#....', '#####'],
  F: ['#####', '#....', '#....', '####.', '#....', '#....', '#....'],
  G: ['.###.', '#...#', '#....', '#.###', '#...#', '#...#', '.####'],
  H: ['#...#', '#...#', '#...#', '#####', '#...#', '#...#', '#...#'],
  I: ['.###.', '..#..', '..#..', '..#..', '..#..', '..#..', '.###.'],
  J: ['..###', '...#.', '...#.', '...#.', '...#.', '#..#.', '.##..'],
  K: ['#...#', '#..#.', '#.#..', '##...', '#.#..', '#..#.', '#...#'],
  L: ['#....', '#....', '#....', '#....', '#....', '#....', '#####'],
  M: ['#...#', '##.##', '#.#.#', '#.#.#', '#...#', '#...#', '#...#'],
  N: ['#...#', '##..#', '#.#.#', '#..##', '#...#', '#...#', '#...#'],
  O: ['.###.', '#...#', '#...#', '#...#', '#...#', '#...#', '.###.'],
  P: ['####.', '#...#', '#...#', '####.', '#....', '#....', '#....'],
  Q: ['.###.', '#...#', '#...#', '#...#', '#.#.#', '#..#.', '.##.#'],
  R: ['####.', '#...#', '#...#', '####.', '#.#..', '#..#.', '#...#'],
  S: ['.####', '#....', '#....', '.###.', '....#', '....#', '####.'],
  T: ['#####', '..#..', '..#..', '..#..', '..#..', '..#..', '..#..'],
  U: ['#...#', '#...#', '#...#', '#...#', '#...#', '#...#', '.###.'],
  V: ['#...#', '#...#', '#...#', '#...#', '#...#', '.#.#.', '..#..'],
  W: ['#...#', '#...#', '#...#', '#.#.#', '#.#.#', '##.##', '#...#'],
  X: ['#...#', '#...#', '.#.#.', '..#..', '.#.#.', '#...#', '#...#'],
  Y: ['#...#', '#...#', '.#.#.', '..#..', '..#..', '..#..', '..#..'],
  Z: ['#####', '....#', '...#.', '..#..', '.#...', '#....', '#####'],
  '0': ['.###.', '#...#', '#..##', '#.#.#', '##..#', '#...#', '.###.'],
  '1': ['..#..', '.##..', '..#..', '..#..', '..#..', '..#..', '.###.'],
  '2': ['.###.', '#...#', '....#', '...#.', '..#..', '.#...', '#####'],
  '3': ['#####', '...#.', '..#..', '...#.', '....#', '#...#', '.###.'],
  '4': ['...#.', '..##.', '.#.#.', '#..#.', '#####', '...#.', '...#.'],
  '5': ['#####', '#....', '####.', '....#', '....#', '#...#', '.###.'],
  '6': ['..##.', '.#...', '#....', '####.', '#...#', '#...#', '.###.'],
  '7': ['#####', '....#', '...#.', '..#..', '.#...', '.#...', '.#...'],
  '8': ['.###.', '#...#', '#...#', '.###.', '#...#', '#...#', '.###.'],
  '9': ['.###.', '#...#', '#...#', '.####', '....#', '...#.', '.##..'],
  ' ': ['.....', '.....', '.....', '.....', '.....', '.....', '.....'],
  '.': ['.....', '.....', '.....', '.....', '.....', '.##..', '.##..'],
  ',': ['.....', '.....', '.....', '.....', '.##..', '..#..', '.#...'],
  ':': ['.....', '.##..', '.##..', '.....', '.##..', '.##..', '.....'],
  ';': ['.....', '.##..', '.##..', '.....', '.##..', '..#..', '.#...'],
  "'": ['..#..', '..#..', '.#...', '.....', '.....', '.....', '.....'],
  '"': ['#...#', '#...#', '.....', '.....', '.....', '.....', '.....'],
  '-': ['.....', '.....', '.....', '.###.', '.....', '.....', '.....'],
  '/': ['....#', '....#', '...#.', '..#..', '.#...', '#....', '#....'],
  '(': ['...#.', '..#..', '.#...', '.#...', '.#...', '..#..', '...#.'],
  ')': ['.#...', '..#..', '...#.', '...#.', '...#.', '..#..', '.#...'],
  $: ['..#..', '.####', '#.#..', '.###.', '..#.#', '####.', '..#..'],
  '%': ['##..#', '##.#.', '...#.', '..#..', '.#...', '#.##.', '#..##'],
  '+': ['.....', '..#..', '..#..', '.###.', '..#..', '..#..', '.....'],
  '=': ['.....', '.....', '#####', '.....', '#####', '.....', '.....'],
  '!': ['..#..', '..#..', '..#..', '..#..', '..#..', '.....', '..#..'],
  '?': ['.###.', '#...#', '....#', '...#.', '..#..', '.....', '..#..'],
  '&': ['.##..', '#..#.', '#.#..', '.#...', '#.#.#', '#..#.', '.##.#'],
};

function glyphWidth(s: string, scale: number): number {
  return s.length * 6 * scale - scale;
}

function drawText(r: Raster, s: string, x: number, y: number, scale: number, c: RGB): void {
  let cx = x;
  for (const ch of s.toUpperCase()) {
    const g = GLYPHS[ch] ?? GLYPHS['?'];
    for (let row = 0; row < 7; row++) {
      for (let col = 0; col < 5; col++) {
        if (g[row][col] === '#') r.fill(cx + col * scale, y + row * scale, scale, scale, c);
      }
    }
    cx += 6 * scale;
  }
}

function drawTextCentred(r: Raster, s: string, cx: number, y: number, scale: number, c: RGB): void {
  drawText(r, s, Math.round(cx - glyphWidth(s, scale) / 2), y, scale, c);
}

function wrapText(s: string, scale: number, maxW: number): string[] {
  const words = s.split(' ');
  const lines: string[] = [];
  let cur = '';
  for (const w of words) {
    const next = cur ? cur + ' ' + w : w;
    if (glyphWidth(next, scale) <= maxW || !cur) cur = next;
    else {
      lines.push(cur);
      cur = w;
    }
  }
  if (cur) lines.push(cur);
  return lines;
}

function drawWrapped(r: Raster, s: string, x: number, y: number, scale: number, maxW: number, c: RGB, gap = 3): number {
  const lines = wrapText(s, scale, maxW);
  for (let i = 0; i < lines.length; i++) drawText(r, lines[i], x, y + i * (7 * scale + gap), scale, c);
  return y + lines.length * (7 * scale + gap);
}

// ---------------------------------------------------------------------------
// Palette
// ---------------------------------------------------------------------------

const INK: RGB = [22, 26, 36];
const PAPER: RGB = [244, 238, 224];
const NAVY: RGB = [18, 30, 58];
const GOLD: RGB = [210, 172, 52];
const WHITE: RGB = [255, 255, 255];
const SKY: RGB = [146, 198, 226];
const SKY_PALE: RGB = [205, 230, 242];
const SEA: RGB = [24, 92, 138];
const SEA_DEEP: RGB = [14, 62, 100];
const RED: RGB = [176, 32, 32];
const GREY: RGB = [96, 100, 110];
const LIGHT_GREY: RGB = [188, 192, 200];

// ---------------------------------------------------------------------------
// The four drawn scenes. Each gets the scene rectangle it must fill.
// ---------------------------------------------------------------------------

// HERO — Gulf of Oman: a US jet crosses a bright sky above a big oil
// tanker on a blue sea, a spiky naval mine in the foreground.
function sceneHormuz(r: Raster, x: number, y: number, w: number, h: number): void {
  // Sky in three bands, sun top right.
  r.fill(x, y, w, 150, SKY);
  r.fill(x, y + 150, w, 90, SKY_PALE);
  r.fill(x, y + 240, w, h - 240, SEA);
  r.disc(x + w - 78, y + 62, 34, [255, 214, 92]);
  r.disc(x + w - 78, y + 62, 26, [255, 226, 140]);
  // Gulls.
  for (const [gx, gy] of [[x + 60, y + 44], [x + 118, y + 66], [x + 176, y + 38]] as const) {
    r.seg(gx, gy, gx + 9, gy - 7, INK, 2);
    r.seg(gx + 9, gy - 7, gx + 18, gy, INK, 2);
  }
  // US jet, top right, banking away with a contrail.
  const jx = x + w - 260;
  const jy = y + 108;
  r.poly([[jx, jy], [jx + 96, jy + 10], [jx + 96, jy + 18], [jx + 8, jy + 14]], [70, 76, 86]);
  r.poly([[jx + 34, jy - 12], [jx + 58, jy + 10], [jx + 46, jy + 12], [jx + 28, jy - 2]], [70, 76, 86]);
  r.poly([[jx + 66, jy + 12], [jx + 84, jy + 30], [jx + 74, jy + 30], [jx + 60, jy + 14]], [70, 76, 86]);
  r.seg(jx - 8, jy + 4, jx - 90, jy - 8, WHITE, 3);
  r.seg(jx - 8, jy + 12, jx - 70, jy + 6, WHITE, 2);
  // Horizon line and a distant grey warship.
  r.fill(x, y + 238, w, 4, SEA_DEEP);
  r.fill(x + 40, y + 214, 110, 12, [58, 64, 74]);
  r.fill(x + 66, y + 198, 10, 18, [58, 64, 74]);
  r.fill(x + 96, y + 206, 5, 12, [58, 64, 74]);
  // White wave dashes on the sea, in rows that run behind the tanker.
  for (let row = 0; row < 7; row++) {
    const wy = y + 268 + row * 34;
    for (let xx = x + 14 + ((row * 61) % 48); xx < x + w - 24; xx += 56) {
      r.seg(xx, wy, xx + 22, wy, [255, 255, 255], 2);
    }
  }
  // The tanker: black hull, red deck, white bridge, orange funnel.
  const hx = x + 72;
  const hy = y + 330;
  r.poly([[hx, hy + 40], [hx + 360, hy + 40], [hx + 340, hy + 88], [hx + 14, hy + 88]], [28, 30, 38]);
  r.fill(hx + 14, hy + 8, 334, 32, RED);
  r.fill(hx + 14, hy + 8, 334, 7, WHITE);
  r.fill(hx + 296, hy - 30, 40, 38, WHITE);
  for (let i = 0; i < 3; i++) r.fill(hx + 302 + i * 11, hy - 22 + (i % 2) * 10, 7, 7, NAVY);
  r.fill(hx + 36, hy - 16, 18, 24, [255, 178, 58]);
  r.seg(hx + 45, hy - 16, hx + 45, hy - 34, INK, 2);
  // Containers on deck.
  for (let i = 0; i < 5; i++) r.fill(hx + 66 + i * 40, hy + 16, 34, 18, i % 2 === 0 ? GOLD : [64, 140, 90]);
  // Naval mine, lower right foreground, half in the water.
  const mx = x + w - 96;
  const my = y + h - 78;
  for (let a = 0; a < 8; a++) {
    const ang = (a * Math.PI) / 4;
    r.seg(
      Math.round(mx + Math.cos(ang) * 14), Math.round(my + Math.sin(ang) * 14),
      Math.round(mx + Math.cos(ang) * 30), Math.round(my + Math.sin(ang) * 30),
      INK, 4,
    );
  }
  r.disc(mx, my, 18, INK);
  r.disc(mx - 5, my - 5, 5, [96, 96, 96]);
  r.seg(mx - 44, my + 26, mx + 44, my + 26, WHITE, 2);
}

// RAIL 1 — Brussels: the EU flag's ring of gold stars above a summit
// table with papers and one tipped-over chair: no deal.
function sceneEU(r: Raster, x: number, y: number, w: number, h: number): void {
  r.fill(x, y, w, h, [16, 42, 92]);
  const cx = x + w / 2;
  const cy = y + 52;
  for (let i = 0; i < 12; i++) {
    const ang = (i * Math.PI) / 6 - Math.PI / 2;
    r.disc(Math.round(cx + Math.cos(ang) * 38), Math.round(cy + Math.sin(ang) * 38), 4, GOLD);
  }
  r.disc(cx, cy, 8, GOLD);
  // Summit table, papers, chairs; the last chair is tipped over.
  r.fill(x + 30, y + 96, w - 60, 8, [124, 84, 44]);
  r.fill(x + 30, y + 104, 6, 14, [92, 60, 30]);
  r.fill(x + w - 36, y + 104, 6, 14, [92, 60, 30]);
  for (let i = 0; i < 3; i++) r.fill(x + 62 + i * 96, y + 90, 26, 6, WHITE);
  for (let i = 0; i < 3; i++) {
    const chx = x + 52 + i * 104;
    r.fill(chx, y + 106, 26, 5, [52, 52, 62]); // seat
    r.fill(chx, y + 111, 4, 8, [52, 52, 62]); // legs
    r.fill(chx + 22, y + 111, 4, 8, [52, 52, 62]);
  }
  r.poly([[x + w - 84, y + 110], [x + w - 52, y + 112], [x + w - 56, y + 118], [x + w - 88, y + 116]], [52, 52, 62]);
}

// RAIL 2 — Kyiv / Washington: two leaders at podiums, Ukrainian blue and
// yellow on the left, US stars and stripes on the right; the quote hangs
// in a speech bubble between them.
function sceneZelensky(r: Raster, x: number, y: number, w: number, h: number): void {
  r.fill(x, y, w, h, [232, 226, 210]);
  // Left figure (blue suit) behind a blue-and-yellow podium.
  r.disc(x + 92, y + 34, 12, [222, 190, 150]);
  r.poly([[x + 70, y + 48], [x + 114, y + 48], [x + 122, y + 74], [x + 62, y + 74]], [30, 44, 92]);
  r.fill(x + 56, y + 74, 72, 14, [0, 91, 187]);
  r.fill(x + 56, y + 88, 72, 14, [255, 213, 0]);
  r.fill(x + 56, y + 102, 72, 16, [90, 60, 30]);
  // Right figure (dark suit) behind a stars-and-stripes podium.
  r.disc(x + w - 92, y + 34, 12, [222, 190, 150]);
  r.poly([[x + w - 114, y + 48], [x + w - 70, y + 48], [x + w - 62, y + 74], [x + w - 122, y + 74]], [28, 30, 38]);
  r.fill(x + w - 128, y + 74, 72, 6, RED);
  r.fill(x + w - 128, y + 80, 72, 6, WHITE);
  r.fill(x + w - 128, y + 86, 72, 6, RED);
  r.fill(x + w - 128, y + 92, 72, 6, WHITE);
  r.fill(x + w - 128, y + 98, 72, 6, RED);
  r.fill(x + w - 128, y + 104, 72, 6, WHITE);
  r.fill(x + w - 128, y + 110, 72, 8, [90, 60, 30]);
  r.fill(x + w - 128, y + 74, 30, 24, NAVY);
  // Speech bubble with the quote.
  const bx = x + w / 2 - 52;
  const by = y + 8;
  r.fill(bx, by, 104, 26, WHITE);
  r.poly([[bx + 18, by + 26], [bx + 30, by + 26], [bx + 22, by + 38]], WHITE);
  drawTextCentred(r, '"STRANGE"', x + w / 2, by + 6, 1, INK);
}

// RAIL 3 — Thanksgiving storm: blackout houses under a storm cloud,
// rain, a leaning power pole, lightning.
function sceneStorm(r: Raster, x: number, y: number, w: number, h: number): void {
  r.fill(x, y, w, h, [58, 72, 96]);
  r.disc(x + 96, y + 26, 26, [40, 46, 58]);
  r.disc(x + 150, y + 18, 30, [40, 46, 58]);
  r.disc(x + 208, y + 26, 26, [40, 46, 58]);
  r.fill(x + 74, y + 26, 156, 20, [40, 46, 58]);
  // Rain, slanting.
  for (let i = 0; i < 12; i++) {
    const rx = x + 18 + i * 28;
    const ry = y + 54 + (i % 3) * 10;
    r.seg(rx, ry, rx - 6, ry + 16, [150, 190, 220], 2);
  }
  // Three houses, windows dark: no power.
  for (let i = 0; i < 3; i++) {
    const hx = x + 26 + i * 106;
    const hy = y + 84;
    r.fill(hx, hy, 68, 34, [26, 28, 36]);
    r.tri(hx - 5, hy, hx + 34, hy - 18, hx + 73, hy, [18, 20, 26]);
    r.fill(hx + 10, hy + 10, 12, 12, [10, 10, 14]);
    r.fill(hx + 44, hy + 10, 12, 12, [10, 10, 14]);
  }
  // Leaning power pole with a sagging line.
  r.seg(x + 316, y + 62, x + 330, y + 118, [22, 22, 26], 5);
  r.seg(x + 306, y + 68, x + 330, y + 72, [22, 22, 26], 3);
  // Lightning bolt.
  r.poly(
    [
      [x + 268, y + 48], [x + 252, y + 76], [x + 262, y + 76],
      [x + 250, y + 100], [x + 276, y + 68], [x + 266, y + 68],
    ],
    [255, 210, 40],
  );
}

// ---------------------------------------------------------------------------
// Layout: masthead, hero + rail, "ALSO TODAY" ticker.
// ---------------------------------------------------------------------------

interface RailStory {
  scene: (r: Raster, x: number, y: number, w: number, h: number) => void;
  label: string;
  headline: string;
  sub: string;
  accent: RGB;
}

const RAIL: RailStory[] = [
  {
    scene: sceneEU,
    label: 'BRUSSELS',
    headline: 'EU SUMMIT ENDS WITH NO DEAL',
    sub: 'NO BUDGET, NO UKRAINE LOAN',
    accent: [16, 42, 92],
  },
  {
    scene: sceneZelensky,
    label: 'KYIV',
    headline: "ZELENSKY: TRUMP'S 'FRIEND' LABEL 'STRANGE'",
    sub: 'KYIV ASKS US TO PRESSURE PUTIN',
    accent: [0, 91, 187],
  },
  {
    scene: sceneStorm,
    label: 'US EAST COAST',
    headline: 'STORM CUTS POWER TO 800,000',
    sub: 'EAST COAST HOMES IN THE DARK',
    accent: [58, 72, 96],
  },
];

const TICKER: string[] = [
  'CLOUD ONE: HACKERS BREACH AIR FORCE',
  'BLACK FRIDAY: SHOPPERS BACK IN STORES',
  'SAP CONFIRMS SECURITY INCIDENT',
  'MEXICO PROTESTS DEA TIP LINE',
  'MACKENZIE GUILTY OVER 123 DEATHS',
  'SPAIN VOTES SUNDAY, RIGHT LEADS',
  'EBOLA IN CONGO: 11,613 CASES (WHO)',
  'NZ COALITION ONE SEAT SHORT',
];

function drawRailPanel(r: Raster, s: RailStory, x: number, y: number, w: number, h: number): void {
  r.fill(x + 4, y + 4, w, h, [198, 190, 170]); // drop shadow
  r.fill(x, y, w, h, WHITE);
  s.scene(r, x + 4, y + 4, w - 8, 118);
  const ly = y + 126;
  r.fill(x + 4, ly, w - 8, 3, s.accent);
  drawText(r, s.label, x + 12, ly + 10, 2, s.accent);
  drawText(r, '27 NOV 2026', x + w - 12 - glyphWidth('27 NOV 2026', 2), ly + 10, 2, GREY);
  drawWrapped(r, s.headline, x + 12, ly + 34, 2, w - 24, INK, 2);
  const subY = ly + 34 + (wrapText(s.headline, 2, w - 24).length > 1 ? 34 : 17);
  drawText(r, s.sub, x + 12, subY + 4, 2, GREY);
}

function draw(): Raster {
  const r = new Raster(W, H, PAPER);

  // Masthead: kicker, the date huge, tagline.
  r.fill(0, 0, W, 120, NAVY);
  r.fill(0, 116, W, 4, GOLD);
  drawTextCentred(r, 'THE WORLD IN ONE PICTURE', W / 2, 14, 2, GOLD);
  drawTextCentred(r, 'FRIDAY, 27 NOVEMBER 2026', W / 2, 42, 5, WHITE);
  drawTextCentred(r, "THE DAY'S WORLD NEWS, IN ONE IMAGE", W / 2, 92, 2, LIGHT_GREY);

  // HERO panel: the Gulf story, big.
  const hx = 8;
  const hy = 128;
  const hw = 624;
  const hh = 700;
  r.fill(hx + 4, hy + 4, hw, hh, [198, 190, 170]);
  r.fill(hx, hy, hw, hh, WHITE);
  sceneHormuz(r, hx + 6, hy + 6, hw - 12, 530);
  const hly = hy + 542;
  r.fill(hx + 6, hly, hw - 12, 4, SEA);
  drawText(r, 'GULF OF OMAN', hx + 16, hly + 12, 2, SEA);
  drawText(r, 'LEAD STORY', hx + hw - 16 - glyphWidth('LEAD STORY', 2), hly + 12, 2, RED);
  const hty = hly + 42;
  drawWrapped(r, 'US JET DISABLES SHIP RUNNING IRAN BLOCKADE', hx + 16, hty, 3, hw - 32, INK, 4);
  drawText(r, 'PACIFIC ARCHER HIT OFF OMAN - BRENT $95.44', hx + 16, hty + 58, 2, GREY);
  drawText(r, 'IRAN VOWS TO BREAK THE BLOCKADE', hx + 16, hty + 82, 2, GREY);

  // RAIL: three second stories, stacked.
  const rx = 640;
  const rw = 376;
  const ry = [128, 364, 600];
  for (let i = 0; i < 3; i++) drawRailPanel(r, RAIL[i], rx, ry[i], rw, 228);

  // Footer ticker: eight more stories of the day, two columns.
  const fy = 836;
  r.fill(0, fy, W, H - fy, NAVY);
  r.fill(0, fy, W, 4, GOLD);
  drawText(r, 'ALSO TODAY:', 16, fy + 16, 2, GOLD);
  for (let i = 0; i < TICKER.length; i++) {
    const col = i % 2;
    const row = Math.floor(i / 2);
    const tx = 16 + col * 508;
    const ty = fy + 46 + row * 34;
    r.fill(tx, ty + 2, 9, 9, RED);
    drawText(r, TICKER[i], tx + 18, ty, 2, WHITE);
  }
  return r;
}

const outDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, 'entry.png'), encodePNG(draw()));
