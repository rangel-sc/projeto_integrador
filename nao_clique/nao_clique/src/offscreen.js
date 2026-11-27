// Roda o nsfwjs (TensorFlow.js) num documento offscreen, com acesso a canvas/WebGL.
import * as tf from '@tensorflow/tfjs';
import { load } from 'nsfwjs';

let modelPromise = null;
function getModel() {
  if (!modelPromise) {
    modelPromise = (async () => {
      try { await tf.setBackend('webgl'); } catch { /* cai no backend padrão */ }
      await tf.ready();
      return load('MobileNetV2');
    })();
  }
  return modelPromise;
}

const cache = new Map(); // src -> scores
const CACHE_MAX = 500;

async function classify(src) {
  if (cache.has(src)) return cache.get(src);

  // Contexto da extensão + host_permissions: o fetch não sofre bloqueio de CORS.
  const res = await fetch(src, { credentials: 'omit' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const bitmap = await createImageBitmap(await res.blob());

  const canvas = document.createElement('canvas');
  canvas.width = 224;
  canvas.height = 224;
  canvas.getContext('2d').drawImage(bitmap, 0, 0, 224, 224);
  bitmap.close();

  const model = await getModel();
  const predictions = await model.classify(canvas, 5);
  const scores = {};
  for (const p of predictions) scores[p.className] = p.probability;

  if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value);
  cache.set(src, scores);
  return scores;
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.target !== 'offscreen' || msg.type !== 'classify') return false;
  classify(msg.src)
    .then((scores) => sendResponse({ ok: true, scores }))
    .catch((e) => sendResponse({ ok: false, error: String(e) }));
  return true;
});
