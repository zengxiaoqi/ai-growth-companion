/**
 * 白底主体去背：文生图渠道（SenseNova U1 等）不支持透明背景时，
 * 提示词要求纯白底，这里从四边洪泛把连通的近白区域转透明，
 * 主体内部的白色（如鲨鱼肚皮、眼睛高光）因不与边缘连通而保留。
 * 去背后裁到主体包围盒，避免主体在画面里缩成一小块。
 * 只处理 8-bit RGB/RGBA 非交错 PNG（文生图接口的常规输出），
 * 用 Node 内置 zlib 解/编码，不引新依赖；任何失败返回原图，
 * 绝不让去背拖垮素材生成。
 */
import { inflateSync, deflateSync } from 'zlib';

const FULL_WHITE = 248; // >= 视为背景，完全透明并继续洪泛
const EDGE_WHITE = 230; // 介于两者之间为抗锯齿边缘，按白度给半透明

type RgbaImage = { width: number; height: number; data: Buffer };

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 'ascii');
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

function decodePng(input: Buffer): RgbaImage | null {
  if (input.length < 8 || input.readUInt32BE(0) !== 0x89504e47) return null;
  let width = 0, height = 0, bitDepth = 0, colorType = 0, interlace = 0;
  const idat: Buffer[] = [];
  let offset = 8;
  while (offset + 8 <= input.length) {
    const length = input.readUInt32BE(offset);
    const type = input.toString('ascii', offset + 4, offset + 8);
    const body = input.subarray(offset + 8, offset + 8 + length);
    if (type === 'IHDR') {
      width = body.readUInt32BE(0); height = body.readUInt32BE(4);
      bitDepth = body[8]; colorType = body[9]; interlace = body[12];
    } else if (type === 'IDAT') idat.push(Buffer.from(body));
    else if (type === 'IEND') break;
    offset += 12 + length;
  }
  if (!width || !height || bitDepth !== 8 || interlace !== 0) return null;
  const channels = colorType === 6 ? 4 : colorType === 2 ? 3 : 0;
  if (!channels || !idat.length) return null;
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  if (raw.length < (stride + 1) * height) return null;
  const data = Buffer.alloc(width * height * 4);
  const prev = Buffer.alloc(stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const row = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const cur = Buffer.alloc(stride);
    for (let i = 0; i < stride; i++) {
      const a = i >= channels ? cur[i - channels] : 0;
      const b = prev[i];
      const c = i >= channels ? prev[i - channels] : 0;
      let v = row[i];
      if (filter === 1) v = (v + a) & 0xff;
      else if (filter === 2) v = (v + b) & 0xff;
      else if (filter === 3) v = (v + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        v = (v + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c)) & 0xff;
      } else if (filter !== 0) return null;
      cur[i] = v;
    }
    cur.copy(prev);
    for (let x = 0; x < width; x++) {
      const s = x * channels;
      const d = (y * width + x) * 4;
      data[d] = cur[s]; data[d + 1] = cur[s + 1]; data[d + 2] = cur[s + 2];
      data[d + 3] = channels === 4 ? cur[s + 3] : 255;
    }
  }
  return { width, height, data };
}

function encodePng(img: RgbaImage): Buffer {
  const { width, height, data } = img;
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter: none
    data.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 6; // 8-bit RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 6 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

export function removeWhiteBackground(input: Buffer): Buffer {
  try {
    const img = decodePng(input);
    if (!img) return input;
    const { width, height, data } = img;
    const whiteness = (i: number) => Math.min(data[i], data[i + 1], data[i + 2]);
    const visited = new Uint8Array(width * height);
    const queue: number[] = [];
    const push = (x: number, y: number) => {
      if (x < 0 || y < 0 || x >= width || y >= height) return;
      const p = y * width + x;
      if (visited[p]) return;
      visited[p] = 1;
      queue.push(p);
    };
    for (let x = 0; x < width; x++) { push(x, 0); push(x, height - 1); }
    for (let y = 0; y < height; y++) { push(0, y); push(width - 1, y); }
    let removed = 0;
    while (queue.length) {
      const p = queue.pop() as number;
      const i = p * 4;
      const w = whiteness(i);
      if (w >= FULL_WHITE && data[i + 3] > 0) {
        data[i + 3] = 0;
        removed++;
        const x = p % width;
        const y = (p - x) / width;
        push(x + 1, y); push(x - 1, y); push(x, y + 1); push(x, y - 1);
      } else if (w >= EDGE_WHITE && data[i + 3] > 0) {
        // 边缘羽化：越白越透明，不再向内洪泛
        data[i + 3] = Math.round(((FULL_WHITE - w) / (FULL_WHITE - EDGE_WHITE)) * 255);
      }
    }
    if (!removed) return input; // 没有白底（已是透明图/满幅图），原样返回
    // 裁到不透明主体包围盒（留 8px 边距）
    let minX = width, minY = height, maxX = -1, maxY = -1;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        if (data[(y * width + x) * 4 + 3] > 16) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
    if (maxX < 0) return input; // 全白图，去背无意义
    const pad = 8;
    minX = Math.max(0, minX - pad); minY = Math.max(0, minY - pad);
    maxX = Math.min(width - 1, maxX + pad); maxY = Math.min(height - 1, maxY + pad);
    const outW = maxX - minX + 1;
    const outH = maxY - minY + 1;
    const outData = Buffer.alloc(outW * outH * 4);
    for (let y = minY; y <= maxY; y++) {
      const srcStart = (y * width + minX) * 4;
      data.copy(outData, (y - minY) * outW * 4, srcStart, srcStart + outW * 4);
    }
    return encodePng({ width: outW, height: outH, data: outData });
  } catch {
    return input;
  }
}
