// Generates the extension icons (assets/icons/*.png) without any image dependencies.
// Design: rounded blue square with white "transcript lines" and a play-head notch.
import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const outDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'assets', 'icons');
mkdirSync(outDir, { recursive: true });

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
};

function render(size) {
  const S = 4; // supersampling
  const px = new Float64Array(size * size * 4);
  const N = size * S;
  const inRoundRect = (x, y, x0, y0, x1, y1, r) => {
    if (x < x0 || x > x1 || y < y0 || y > y1) return false;
    const cx = Math.min(Math.max(x, x0 + r), x1 - r);
    const cy = Math.min(Math.max(y, y0 + r), y1 - r);
    return (x - cx) ** 2 + (y - cy) ** 2 <= r * r;
  };
  const lines = [
    [0.22, 0.30, 0.78], [0.22, 0.44, 0.66], [0.22, 0.58, 0.74], [0.22, 0.72, 0.52],
  ];
  for (let j = 0; j < N; j++) {
    for (let i = 0; i < N; i++) {
      const x = (i + 0.5) / N, y = (j + 0.5) / N;
      let rgba = [0, 0, 0, 0];
      if (inRoundRect(x, y, 0.04, 0.04, 0.96, 0.96, 0.2)) {
        const t = y; // vertical gradient
        rgba = [35 + 10 * t, 87 - 20 * t, 197 - 30 * t, 255];
        for (const [x0, yc, x1] of lines) {
          if (inRoundRect(x, y, x0, yc - 0.045, x1, yc + 0.045, 0.045)) rgba = [255, 255, 255, 255];
        }
      }
      const idx = ((j / S | 0) * size + (i / S | 0)) * 4;
      for (let c = 0; c < 4; c++) px[idx + c] += rgba[c] / (S * S);
    }
  }
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    for (let x = 0; x < size; x++) {
      const a = px[(y * size + x) * 4 + 3];
      for (let c = 0; c < 4; c++) {
        // un-premultiply colour channels
        const v = c === 3 ? a : a > 0 ? (px[(y * size + x) * 4 + c] * 255) / a : 0;
        raw[y * (size * 4 + 1) + 1 + x * 4 + c] = Math.max(0, Math.min(255, Math.round(v)));
      }
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

for (const size of [16, 32, 48, 128]) writeFileSync(join(outDir, `icon-${size}.png`), render(size));
console.log('Icons written to', outDir);
