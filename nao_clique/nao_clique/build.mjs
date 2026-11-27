import { build } from 'esbuild';
import { cp, mkdir, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';

await rm('dist', { recursive: true, force: true });
await mkdir('dist', { recursive: true });
await cp('public', 'dist', { recursive: true });

await build({
  entryPoints: {
    background: 'src/background.js',
    content: 'src/content.js',
    offscreen: 'src/offscreen.js',
    popup: 'src/popup.js',
  },
  bundle: true,
  outdir: 'dist',
  format: 'iife',
  platform: 'browser',
  target: 'chrome116',
  minify: true,
  define: { 'process.env.NODE_ENV': '"production"' },
  logLevel: 'info',
});

// Modelo do nsfwjs empacotado na extensão (a extensão não pode carregar código remoto).
const target = 'dist/models/mobilenet_v2';
if (!existsSync(`${target}/model.json`)) {
  const candidates = [
    'node_modules/nsfwjs/dist/models/mobilenet_v2',
    'node_modules/nsfwjs/models/mobilenet_v2',
  ];
  const found = candidates.find((p) => existsSync(`${p}/model.json`));
  if (found) {
    await cp(found, target, { recursive: true });
    console.log(`Modelo copiado de ${found}`);
  } else {
    console.warn(
      '\n⚠️  Modelo não encontrado. Baixe a pasta models/mobilenet_v2 do repositório do nsfwjs\n' +
        '   e coloque em public/models/mobilenet_v2/ (com model.json e os arquivos .bin), depois rode o build de novo.\n'
    );
  }
}
console.log('Build concluído em ./dist');
