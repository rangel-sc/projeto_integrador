import { build } from 'esbuild';
import { cp, mkdir, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

await rm('dist', { recursive: true, force: true });
await mkdir('dist', { recursive: true });
await cp('public', 'dist', { recursive: true });

const target = 'dist/models/mobilenet_v2';
let hasLocalModel = existsSync(`${target}/model.json`);
if (!hasLocalModel) {
  const candidates = [
    'node_modules/nsfwjs/dist/models/mobilenet_v2',
    'node_modules/nsfwjs/models/mobilenet_v2',
  ];
  const found = candidates.find((p) => existsSync(`${p}/model.json`));
  if (found) {
    await cp(found, target, { recursive: true });
    hasLocalModel = true;
    console.log(`Modelo local copiado de ${found}`);
  }
}

await build({
  entryPoints: {
    background: 'src/background.js',
    content: 'src/content.js',
    offscreen: 'src/offscreen.js',
    popup: 'src/popup.js',
    blocked: 'src/blocked.js',
  },
  bundle: true,
  outdir: 'dist',
  format: 'iife',
  platform: 'browser',
  target: 'chrome116',
  minify: true,
  define: {
    'process.env.NODE_ENV': '"production"',
    __HAS_LOCAL_MODEL__: String(hasLocalModel),
  },
  logLevel: 'info',
});

// Gera os ícones PNG da extensão (16, 32, 48 e 128px)
const crcTable = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  let crc = 0xffffffff;
  for (const b of typeBuf) crc = crcTable[(crc ^ b) & 0xff] ^ (crc >>> 8);
  for (const b of data) crc = crcTable[(crc ^ b) & 0xff] ^ (crc >>> 8);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE((crc ^ 0xffffffff) >>> 0, 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}
function renderIconPng(size) {
  const raw = Buffer.alloc(size * (1 + size * 4));
  const rCorner = size * 0.28;
  for (let y = 0; y < size; y++) {
    const row = y * (1 + size * 4);
    raw[row] = 0;
    for (let x = 0; x < size; x++) {
      const px = row + 1 + x * 4;
      const dx = Math.max(0, rCorner - x, x - (size - 1 - rCorner));
      const dy = Math.max(0, rCorner - y, y - (size - 1 - rCorner));
      if (Math.hypot(dx, dy) > rCorner) continue;

      const nx = (x + 0.5) / size;
      const ny = (y + 0.5) / size;
      const inShieldY = ny >= 0.22 && ny <= 0.78;
      const halfW = ny <= 0.52 ? 0.24 : 0.24 * Math.max(0, 1 - (ny - 0.52) / 0.26);
      const isShield = inShieldY && Math.abs(nx - 0.5) <= halfW;

      raw[px] = isShield ? 255 : 107;
      raw[px + 1] = isShield ? 255 : 63;
      raw[px + 2] = isShield ? 255 : 160;
      raw[px + 3] = 255;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

await mkdir('dist/icons', { recursive: true });
for (const sz of [16, 32, 48, 128]) {
  await writeFile(`dist/icons/icon-${sz}.png`, renderIconPng(sz));
}

console.log(`Build concluído em ./dist (NSFWJS 4.4.0 · modelo local: ${hasLocalModel ? 'sim' : 'embutido'})`);