#!/usr/bin/env node
/**
 * Generates the PWA / Apple touch icons without any image dependency.
 * Accent rounded tile with a white TV glyph, rendered with 3x supersampling.
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_DIR = path.resolve(__dirname, '..', 'public', 'icons');
const APP_DIR = path.resolve(__dirname, '..', 'app');

const ACCENT = [76, 141, 255];
const DARK = [16, 17, 20];
const WHITE = [255, 255, 255];

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) crc = CRC_TABLE[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([length, body, crc]);
}

function encodePng(width, height, rgba) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0;
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  return Buffer.concat([
    signature,
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function insideRoundRect(px, py, x0, y0, x1, y1, r) {
  const dx = Math.max(x0 + r - px, 0, px - (x1 - r));
  const dy = Math.max(y0 + r - py, 0, py - (y1 - r));
  return dx * dx + dy * dy <= r * r;
}

function insideCircle(px, py, cx, cy, r) {
  return (px - cx) ** 2 + (py - cy) ** 2 <= r * r;
}

function insideTriangle(px, py, ax, ay, bx, by, cx, cy) {
  const d1 = (px - bx) * (ay - by) - (ax - bx) * (py - by);
  const d2 = (px - cx) * (by - cy) - (bx - cx) * (py - cy);
  const d3 = (px - ax) * (cy - ay) - (cx - ax) * (py - ay);
  const hasNeg = d1 < 0 || d2 < 0 || d3 < 0;
  const hasPos = d1 > 0 || d2 > 0 || d3 > 0;
  return !(hasNeg && hasPos);
}

/** Color of the icon at normalised coordinates (0..1). */
function sample(u, v, { maskable = false } = {}) {
  // Rounded tile (full-bleed square for maskable icons).
  if (maskable) {
    if (u < 0 || u > 1 || v < 0 || v > 1) return null;
  } else if (!insideRoundRect(u, v, 0, 0, 1, 1, 0.225)) {
    return null;
  }
  // Maskable icons keep the glyph inside the central 80% safe zone.
  const s = maskable ? 0.8 : 1;
  const off = (1 - s) / 2;
  const x = (u - off) / s;
  const y = (v - off) / s;

  const tile = u >= 0 && u <= 1 && v >= 0 && v <= 1;

  // Subtle darker bottom band for depth (solid, no gradient).
  let base = ACCENT;
  if (tile && v > 0.78) base = [64, 124, 234];

  // TV screen outline.
  const sIn = insideRoundRect(x, y, 0.2, 0.25, 0.8, 0.655, 0.055);
  const sOut = insideRoundRect(x, y, 0.255, 0.305, 0.745, 0.6, 0.03);
  if (sIn && !sOut) return WHITE;
  // Play triangle inside the screen.
  if (insideTriangle(x, y, 0.45, 0.385, 0.45, 0.52, 0.58, 0.4525)) return WHITE;
  // Stand + base.
  if (insideRoundRect(x, y, 0.455, 0.665, 0.545, 0.735, 0.02)) return WHITE;
  if (insideRoundRect(x, y, 0.35, 0.735, 0.65, 0.785, 0.025)) return WHITE;
  // Soft highlight dot.
  if (insideCircle(x, y, 0.69, 0.325, 0.012)) return WHITE;
  return base;
}

function render(size, options = {}) {
  const ss = 3;
  const big = size * ss;
  const rgba = Buffer.alloc(size * size * 4);
  for (let py = 0; py < size; py += 1) {
    for (let px = 0; px < size; px += 1) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let sy = 0; sy < ss; sy += 1) {
        for (let sx = 0; sx < ss; sx += 1) {
          const u = (px * ss + sx + 0.5) / big;
          const v = (py * ss + sy + 0.5) / big;
          const color = sample(u, v, options);
          if (color) {
            r += color[0];
            g += color[1];
            b += color[2];
            a += 255;
          }
        }
      }
      const n = ss * ss;
      const alpha = a / n;
      const idx = (py * size + px) * 4;
      if (a > 0) {
        // Un-premultiply so edge pixels keep their true colour.
        rgba[idx] = Math.round((r / a) * 255);
        rgba[idx + 1] = Math.round((g / a) * 255);
        rgba[idx + 2] = Math.round((b / a) * 255);
        rgba[idx + 3] = Math.round(alpha);
      }
    }
  }
  return encodePng(size, size, rgba);
}

fs.mkdirSync(OUT_DIR, { recursive: true });
const outputs = [
  ['icon-512.png', render(512)],
  ['icon-192.png', render(192)],
  ['apple-touch-icon.png', render(180, { maskable: true })],
  ['icon-maskable-512.png', render(512, { maskable: true })],
];
for (const [name, buffer] of outputs) {
  fs.writeFileSync(path.join(OUT_DIR, name), buffer);
  console.log(`wrote public/icons/${name} (${buffer.length} bytes)`);
}
fs.writeFileSync(path.join(APP_DIR, 'icon.png'), render(64));
console.log('wrote app/icon.png');
void DARK;
