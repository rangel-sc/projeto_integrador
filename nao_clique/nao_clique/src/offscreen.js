// Roda o nsfwjs 4.4.0 (TensorFlow.js) no documento offscreen com WebGL pré-aquecido.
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

      const model = __HAS_LOCAL_MODEL__
        ? await load(chrome.runtime.getURL('models/mobilenet_v2/model.json'), { size: 224 })
        : await load('MobileNetV2', { size: 224 });

      // Compila os shaders WebGL antecipadamente antes da primeira imagem real
      try {
        await model.classify(new ImageData(224, 224), 1);
      } catch {
        // ignora falha no pré-aquecimento
      }

      return model;
    })();
  }
  return modelPromise;
}

getModel().catch(() => {});

const cache = new Map();
const inFlight = new Map();
const CACHE_MAX = 800;

const canvas = document.createElement('canvas');
canvas.width = 224;
canvas.height = 224;
const ctx = canvas.getContext('2d', { willReadFrequently: false });
let inferChain = Promise.resolve();

async function runClassify(src) {
  const res = await fetch(src, { credentials: 'omit', cache: 'force-cache' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const bitmap = await createImageBitmap(await res.blob());

  const model = await getModel();
  const predictions = await (inferChain = inferChain
    .catch(() => {})
    .then(async () => {
      ctx.clearRect(0, 0, 224, 224);
      ctx.drawImage(bitmap, 0, 0, 224, 224);
      bitmap.close();
      return model.classify(canvas, 3);
    }));

  const scores = {};
  for (const p of predictions) scores[p.className] = p.probability;

  if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value);
  cache.set(src, scores);
  return scores;
}

function classify(src) {
  if (cache.has(src)) return Promise.resolve(cache.get(src));
  if (inFlight.has(src)) return inFlight.get(src);

  const p = runClassify(src).finally(() => inFlight.delete(src));
  inFlight.set(src, p);
  return p;
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.target !== 'offscreen') return false;
  if (msg.type === 'warmup') {
    getModel()
      .then(() => sendResponse({ ok: true }))
      .catch(() => sendResponse({ ok: false }));
    return true;
  }
  if (msg.type !== 'classify') return false;
  classify(msg.src)
    .then((scores) => sendResponse({ ok: true, scores }))
    .catch((e) => sendResponse({ ok: false, error: String(e) }));
  return true;
});