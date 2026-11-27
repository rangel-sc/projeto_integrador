// Roda o nsfwjs 4.4.0 (TensorFlow.js) no documento offscreen com canvas/WebGL.
import * as tf from '@tensorflow/tfjs';
import { load } from 'nsfwjs';

tf.enableProdMode();

let modelPromise = null;
function getModel() {
  if (!modelPromise) {
    modelPromise = (async () => {
      try {
        await tf.setBackend('webgl');
      } catch {
        // cai no backend padrão (cpu/wasm)
      }
      await tf.ready();

      if (__HAS_LOCAL_MODEL__) {
        const localUrl = chrome.runtime.getURL('models/mobilenet_v2/model.json');
        return load(localUrl, { size: 224 });
      }
      return load('MobileNetV2', { size: 224 });
    })();
  }
  return modelPromise;
}

const cache = new Map();
const CACHE_MAX = 500;

async function classify(src) {
  if (cache.has(src)) return cache.get(src);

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