import zlib from "node:zlib";

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC_TABLE[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const typeBuf = Buffer.from(type, "ascii");
  const lenBuf = Buffer.allocUnsafe(4);
  lenBuf.writeUInt32BE(data.byteLength, 0);

  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.allocUnsafe(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);

  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

interface RgbColor {
  r: number;
  g: number;
  b: number;
}

/**
 * Generates a real PNG architecture diagram using Node built-in zlib only.
 */
export function generateArchitectureDiagramPng(width = 320, height = 160): Buffer {
  const stride = 1 + width * 3;
  const raw = Buffer.alloc(stride * height);

  const setPixel = (x: number, y: number, color: RgbColor) => {
    if (x < 0 || y < 0 || x >= width || y >= height) return;
    const idx = y * stride + 1 + x * 3;
    raw[idx] = color.r;
    raw[idx + 1] = color.g;
    raw[idx + 2] = color.b;
  };

  const fillRect = (x: number, y: number, w: number, h: number, color: RgbColor) => {
    for (let py = y; py < y + h; py += 1) {
      for (let px = x; px < x + w; px += 1) {
        setPixel(px, py, color);
      }
    }
  };

  const strokeRect = (x: number, y: number, w: number, h: number, color: RgbColor) => {
    fillRect(x, y, w, 2, color);
    fillRect(x, y + h - 2, w, 2, color);
    fillRect(x, y, 2, h, color);
    fillRect(x + w - 2, y, 2, h, color);
  };

  // Dark canvas background + subtle grid lines
  fillRect(0, 0, width, height, { r: 11, g: 13, b: 19 });
  for (let gx = 40; gx < width; gx += 40) {
    fillRect(gx, 0, 1, height, { r: 24, g: 30, b: 44 });
  }
  for (let gy = 40; gy < height; gy += 40) {
    fillRect(0, gy, width, 1, { r: 24, g: 30, b: 44 });
  }

  // Box 1: Client Outbox
  fillRect(18, 48, 76, 64, { r: 24, g: 29, b: 46 });
  strokeRect(18, 48, 76, 64, { r: 99, g: 102, b: 241 });
  fillRect(30, 62, 52, 6, { r: 165, g: 180, b: 252 });
  fillRect(30, 76, 40, 4, { r: 148, g: 163, b: 184 });
  fillRect(30, 86, 46, 4, { r: 148, g: 163, b: 184 });

  // Arrow 1 -> 2
  fillRect(94, 79, 28, 2, { r: 99, g: 102, b: 241 });
  fillRect(116, 75, 4, 10, { r: 99, g: 102, b: 241 });

  // Box 2: API + WS Gateway
  fillRect(122, 42, 76, 76, { r: 30, g: 27, b: 75 });
  strokeRect(122, 42, 76, 76, { r: 129, g: 140, b: 248 });
  fillRect(134, 58, 52, 6, { r: 224, g: 231, b: 255 });
  fillRect(134, 72, 48, 4, { r: 165, g: 180, b: 252 });
  fillRect(134, 82, 42, 4, { r: 52, g: 211, b: 153 });

  // Arrow 2 -> 3
  fillRect(198, 79, 28, 2, { r: 16, g: 185, b: 129 });
  fillRect(220, 75, 4, 10, { r: 16, g: 185, b: 129 });

  // Box 3: Postgres RLS + Valkey
  fillRect(226, 48, 76, 64, { r: 15, g: 41, b: 34 });
  strokeRect(226, 48, 76, 64, { r: 16, g: 185, b: 129 });
  fillRect(238, 62, 52, 6, { r: 110, g: 231, b: 183 });
  fillRect(238, 76, 44, 4, { r: 167, g: 243, b: 208 });
  fillRect(238, 86, 38, 4, { r: 167, g: 243, b: 208 });

  const ihdr = Buffer.allocUnsafe(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // non-interlaced

  const idat = zlib.deflateSync(raw);

  return Buffer.concat([
    PNG_SIGNATURE,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", idat),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}
