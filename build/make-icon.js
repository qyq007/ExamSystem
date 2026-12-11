'use strict';
/**
 * 生成应用图标 build/icon.png（1024×1024，RGBA）
 * 纯 Node 手写 PNG，不依赖任何图形库。
 * 运行： node build/make-icon.js
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const SIZE = 1024;
const SS = 2;                     // 超采样倍数（抗锯齿）
const W = SIZE * SS;

function lerp(a, b, t) { return a + (b - a) * t; }
function clamp01(v) { return v < 0 ? 0 : (v > 1 ? 1 : v); }

/** 圆角矩形内部判定 */
function inRoundRect(x, y, x0, y0, x1, y1, r) {
  if (x < x0 || x > x1 || y < y0 || y > y1) return false;
  const cx = Math.min(Math.max(x, x0 + r), x1 - r);
  const cy = Math.min(Math.max(y, y0 + r), y1 - r);
  const dx = x - cx, dy = y - cy;
  return dx * dx + dy * dy <= r * r;
}

/** 点到线段距离 */
function distToSeg(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1, dy = y2 - y1;
  const l2 = dx * dx + dy * dy;
  let t = l2 ? ((px - x1) * dx + (py - y1) * dy) / l2 : 0;
  t = Math.max(0, Math.min(1, t));
  const qx = x1 + t * dx, qy = y1 + t * dy;
  return Math.hypot(px - qx, py - qy);
}

const buf = Buffer.alloc(W * W * 4);

for (let y = 0; y < W; y++) {
  for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 4;
    let r = 0, g = 0, b = 0, a = 0;

    // 背景圆角方块 + 竖向渐变
    if (inRoundRect(x, y, 40, 40, W - 40, W - 40, 210 * SS)) {
      const t = clamp01((y - 40) / (W - 80));
      r = Math.round(lerp(58, 26, t));
      g = Math.round(lerp(122, 68, t));
      b = Math.round(lerp(180, 118, t));
      a = 255;

      // 纸张
      if (inRoundRect(x, y, 286 * SS - 0, 238 * SS, 738 * SS, 796 * SS, 42 * SS)) {
        r = 252; g = 253; b = 255;

        // 三条灰线
        const lineYs = [352, 432, 512];
        for (let k = 0; k < lineYs.length; k++) {
          const ly = lineYs[k] * SS;
          if (y > ly - 11 * SS && y < ly + 11 * SS && x > 360 * SS && x < 664 * SS) {
            r = 205; g = 216; b = 228;
          }
        }
        // 绿色对勾
        const d1 = distToSeg(x, y, 392 * SS, 648 * SS, 470 * SS, 722 * SS);
        const d2 = distToSeg(x, y, 470 * SS, 722 * SS, 660 * SS, 540 * SS);
        if (Math.min(d1, d2) < 26 * SS) {
          r = 22; g = 163; b = 74;
        }
      }
    }
    buf[i] = r; buf[i + 1] = g; buf[i + 2] = b; buf[i + 3] = a;
  }
}

/* ---------- 下采样 ---------- */
const out = Buffer.alloc(SIZE * SIZE * 4);
for (let y = 0; y < SIZE; y++) {
  for (let x = 0; x < SIZE; x++) {
    let r = 0, g = 0, b = 0, a = 0;
    for (let dy = 0; dy < SS; dy++) {
      for (let dx = 0; dx < SS; dx++) {
        const i = ((y * SS + dy) * W + (x * SS + dx)) * 4;
        r += buf[i]; g += buf[i + 1]; b += buf[i + 2]; a += buf[i + 3];
      }
    }
    const n = SS * SS;
    const o = (y * SIZE + x) * 4;
    out[o] = Math.round(r / n);
    out[o + 1] = Math.round(g / n);
    out[o + 2] = Math.round(b / n);
    out[o + 3] = Math.round(a / n);
  }
}

/* ---------- PNG 编码 ---------- */
function crc32(buf2) {
  let c, crc = 0xFFFFFFFF;
  for (let n = 0; n < buf2.length; n++) {
    c = (crc ^ buf2[n]) & 0xFF;
    for (let k = 0; k < 8; k++) c = c & 1 ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xFFFFFFFF) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const t = Buffer.from(type, 'ascii');
  const body = Buffer.concat([t, data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}

const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(SIZE, 0);
ihdr.writeUInt32BE(SIZE, 4);
ihdr[8] = 8;    // bit depth
ihdr[9] = 6;    // RGBA
ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;

const raw = Buffer.alloc(SIZE * (SIZE * 4 + 1));
for (let y = 0; y < SIZE; y++) {
  raw[y * (SIZE * 4 + 1)] = 0;  // filter: none
  out.copy(raw, y * (SIZE * 4 + 1) + 1, y * SIZE * 4, (y + 1) * SIZE * 4);
}

const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]),
  chunk('IHDR', ihdr),
  chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
  chunk('IEND', Buffer.alloc(0))
]);

const dest = path.join(__dirname, 'icon.png');
fs.writeFileSync(dest, png);
console.log('已生成 ' + dest + '（' + SIZE + '×' + SIZE + '，' + (png.length / 1024).toFixed(1) + ' KB）');
