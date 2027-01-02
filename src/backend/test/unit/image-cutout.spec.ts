import { deflateSync, inflateSync } from 'zlib';
import { removeWhiteBackground } from '../../src/modules/learning/image-cutout';

function chunk(type: string, data: Buffer): Buffer {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 'ascii');
  data.copy(out, 8);
  return out; // 测试输入不验 CRC，解码器也不验
}

function makePng(width: number, height: number, draw: (set: (x: number, y: number, r: number, g: number, b: number) => void) => void): Buffer {
  const data = Buffer.alloc(width * height * 4, 255);
  draw((x, y, r, g, b) => {
    const i = (y * width + x) * 4;
    data[i] = r; data[i + 1] = g; data[i + 2] = b; data[i + 3] = 255;
  });
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) data.copy(raw, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function readPng(buf: Buffer): { width: number; height: number; alphaAt: (x: number, y: number) => number } {
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  const idat: Buffer[] = [];
  let offset = 8;
  while (offset + 8 <= buf.length) {
    const length = buf.readUInt32BE(offset);
    const type = buf.toString('ascii', offset + 4, offset + 8);
    if (type === 'IDAT') idat.push(buf.subarray(offset + 8, offset + 8 + length));
    if (type === 'IEND') break;
    offset += 12 + length;
  }
  const raw = inflateSync(Buffer.concat(idat));
  return {
    width,
    height,
    alphaAt: (x, y) => raw[y * (width * 4 + 1) + 1 + x * 4 + 3],
  };
}

describe('removeWhiteBackground', () => {
  it('removes connected white background, keeps subject and inner white, crops', () => {
    const input = makePng(100, 80, (set) => {
      for (let y = 30; y < 50; y++) for (let x = 40; x < 70; x++) set(x, y, 30, 100, 200);
      for (let y = 38; y < 44; y++) for (let x = 50; x < 58; x++) set(x, y, 255, 255, 255); // 肚皮白
    });
    const out = readPng(removeWhiteBackground(input));
    expect(out.width).toBeLessThan(60);
    expect(out.height).toBeLessThan(50);
    expect(out.alphaAt(0, 0)).toBe(0); // 背景透明
    expect(out.alphaAt(Math.floor(out.width / 2), Math.floor(out.height / 2))).toBe(255); // 主体/肚皮保留
  });

  it('returns original for non-png and full-white input', () => {
    const junk = Buffer.from('not a png at all, definitely');
    expect(removeWhiteBackground(junk)).toBe(junk);
    const white = makePng(20, 20, () => undefined);
    expect(removeWhiteBackground(white)).toBe(white);
  });
});
