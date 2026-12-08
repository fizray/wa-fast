import { deflateSync } from "node:zlib";

import { nativeImage, type NativeImage } from "electron";

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const typeBuf = Buffer.from(type, "ascii");
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([lenBuf, body, crcBuf]);
}

function encodeRgbaPng(width: number, height: number, rgba: Uint8Array): Buffer {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const dstRow = y * (stride + 1);
    raw[dstRow] = 0;
    raw.set(rgba.subarray(y * stride, (y + 1) * stride), dstRow + 1);
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // 8-bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", deflateSync(raw, { level: 6 })),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function blendPixel(
  rgba: Uint8Array,
  size: number,
  x: number,
  y: number,
  r: number,
  g: number,
  b: number,
  a: number,
): void {
  if (x < 0 || y < 0 || x >= size || y >= size || a <= 0) return;
  const idx = (y * size + x) * 4;
  const srcA = Math.min(1, a);
  const dstA = rgba[idx + 3] / 255;
  const outA = srcA + dstA * (1 - srcA);
  if (outA <= 0) return;
  rgba[idx] = Math.round((r * srcA + rgba[idx] * dstA * (1 - srcA)) / outA);
  rgba[idx + 1] = Math.round((g * srcA + rgba[idx + 1] * dstA * (1 - srcA)) / outA);
  rgba[idx + 2] = Math.round((b * srcA + rgba[idx + 2] * dstA * (1 - srcA)) / outA);
  rgba[idx + 3] = Math.round(outA * 255);
}

/** Generates a crisp WhatsApp-green rounded app/tray icon with optional unread red dot. */
export function createAppIcon(size = 32, hasUnread = false): NativeImage {
  const rgba = new Uint8Array(size * size * 4);
  const cx = (size - 1) / 2;
  const cy = (size - 1) / 2;
  const radius = size * 0.44;
  const innerRing = size * 0.31;
  const ringThickness = Math.max(1.6, size * 0.075);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = x - cx;
      const dy = y - cy;
      const dist = Math.hypot(dx, dy);

      // Green speech bubble circle
      const outerCoverage = Math.min(1, Math.max(0, radius + 0.6 - dist));
      if (outerCoverage > 0) {
        blendPixel(rgba, size, x, y, 37, 211, 102, outerCoverage);
      }

      // Speech bubble tail (bottom-left)
      const tailX = cx - radius * 0.68;
      const tailY = cy + radius * 0.72;
      const tailDist = Math.hypot(x - tailX, y - tailY);
      if (tailDist < size * 0.16 && x < cx && y > cy) {
        blendPixel(rgba, size, x, y, 37, 211, 102, 1);
      }

      // Clean white inner glyph ring
      const ringDiff = Math.abs(dist - innerRing);
      const ringAlpha = Math.min(1, Math.max(0, ringThickness * 0.5 + 0.6 - ringDiff));
      if (ringAlpha > 0) {
        blendPixel(rgba, size, x, y, 255, 255, 255, ringAlpha);
      }
    }
  }

  // Unread red badge dot in top-right corner
  if (hasUnread) {
    const bx = size * 0.76;
    const by = size * 0.24;
    const br = size * 0.22;
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const d = Math.hypot(x - bx, y - by);
        const border = Math.min(1, Math.max(0, br + 1.5 - d));
        if (border > 0) blendPixel(rgba, size, x, y, 11, 20, 26, border);
        const fill = Math.min(1, Math.max(0, br - d));
        if (fill > 0) blendPixel(rgba, size, x, y, 239, 68, 68, fill);
      }
    }
  }

  return nativeImage.createFromBuffer(encodeRgbaPng(size, size, rgba));
}

// 3x5 tiny pixel bitmap digits for 16x16 Windows taskbar overlay badge
const DIGITS: Record<string, string[]> = {
  "0": ["111", "101", "101", "101", "111"],
  "1": ["010", "110", "010", "010", "111"],
  "2": ["111", "001", "111", "100", "111"],
  "3": ["111", "001", "111", "001", "111"],
  "4": ["101", "101", "111", "001", "001"],
  "5": ["111", "100", "111", "001", "111"],
  "6": ["111", "100", "111", "101", "111"],
  "7": ["111", "001", "001", "010", "010"],
  "8": ["111", "101", "111", "101", "111"],
  "9": ["111", "101", "111", "001", "111"],
  "+": ["000", "010", "111", "010", "000"],
};

const badgeCache = new Map<string, NativeImage>();

export function createUnreadBadgeIcon(count: number): NativeImage {
  const label = count > 99 ? "99+" : String(count);
  const cached = badgeCache.get(label);
  if (cached) return cached;

  const size = 16;
  const rgba = new Uint8Array(size * size * 4);
  const cx = 7.5;
  const cy = 7.5;
  const r = 7.3;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dist = Math.hypot(x - cx, y - cy);
      const alpha = Math.min(1, Math.max(0, r + 0.5 - dist));
      if (alpha > 0) blendPixel(rgba, size, x, y, 220, 38, 38, alpha);
    }
  }

  const chars = label.split("");
  const charW = 3;
  const gap = 1;
  const totalW = chars.length * charW + (chars.length - 1) * gap;
  const startX = Math.floor((size - totalW) / 2);
  const startY = 5;

  chars.forEach((ch, idx) => {
    const bmp = DIGITS[ch];
    if (!bmp) return;
    const ox = startX + idx * (charW + gap);
    for (let row = 0; row < bmp.length; row++) {
      for (let col = 0; col < bmp[row].length; col++) {
        if (bmp[row][col] === "1") {
          blendPixel(rgba, size, ox + col, startY + row, 255, 255, 255, 1);
        }
      }
    }
  });

  const img = nativeImage.createFromBuffer(encodeRgbaPng(size, size, rgba));
  if (badgeCache.size > 64) badgeCache.clear();
  badgeCache.set(label, img);
  return img;
}
