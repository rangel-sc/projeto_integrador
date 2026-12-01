// Não Clique — detecção e ocultação local rápida de imagens explícitas
const MIN_SIZE = 85;
const MAX_CONCURRENCY = 6;
const cache = new Map();
const pending = new Map();
const queue = [];
let activeCount = 0;

chrome.runtime.sendMessage({ type: 'warmup' }).catch(() => {});

function getImgSrc(img) {
  return img.currentSrc || img.src || '';
}

function isNearViewport(img) {
  const rect = img.getBoundingClientRect();
  return rect.bottom >= -250 && rect.top <= window.innerHeight + 250;
}

function shouldInspect(img) {
  if (!img || img.tagName !== 'IMG') return false;
  const src = getImgSrc(img);
  if (!src || src.endsWith('.svg') || src.startsWith('data:image/svg')) return false;
  if (!src.startsWith('http://') && !src.startsWith('https://') && !src.startsWith('data:image/')) return false;
  if (img.dataset.ncCheckedSrc === src) return false;
  if (img.complete && (img.naturalWidth < MIN_SIZE || img.naturalHeight < MIN_SIZE)) return false;
  const rect = img.getBoundingClientRect();
  if (rect.width > 0 && rect.height > 0 && (rect.width < MIN_SIZE || rect.height < MIN_SIZE)) return false;
  return true;
}

function classify(src) {
  if (cache.has(src)) return Promise.resolve(cache.get(src));
  if (pending.has(src)) return pending.get(src);

  const p = chrome.runtime
    .sendMessage({ type: 'classify', src })
    .then((res) => {
      const blocked = Boolean(res?.ok && res.blocked);
      cache.set(src, blocked);
      return blocked;
    })
    .catch(() => false)
    .finally(() => pending.delete(src));

  pending.set(src, p);
  return p;
}

function pumpQueue() {
  while (activeCount < MAX_CONCURRENCY && queue.length > 0) {
    let idx = queue.findIndex((item) => item.img.isConnected && isNearViewport(item.img));
    if (idx === -1) idx = 0;
    const [task] = queue.splice(idx, 1);
    if (!task) break;

    activeCount++;
    task
      .run()
      .catch(() => {})
      .finally(() => {
        activeCount--;
        pumpQueue();
      });
  }
}

function enqueueImage(img) {
  if (!shouldInspect(img)) return;
  const src = getImgSrc(img);
  img.dataset.ncCheckedSrc = src;

  if (cache.has(src)) {
    img.classList.toggle('nc-img-blocked', cache.get(src));
    return;
  }

  const run = async () => {
    if (getImgSrc(img) !== src) return;
    const blocked = await classify(src);
    if (getImgSrc(img) !== src) return;
    img.classList.toggle('nc-img-blocked', blocked);
  };

  if (isNearViewport(img)) {
    queue.unshift({ img, run });
  } else {
    queue.push({ img, run });
  }
  pumpQueue();
}

function handleImage(img) {
  if (!img || img.tagName !== 'IMG') return;
  if (img.complete && img.naturalWidth > 0) {
    enqueueImage(img);
  } else {
    img.addEventListener('load', () => enqueueImage(img), { once: true });
  }
}

function scan(root = document) {
  if (!root || !root.querySelectorAll) return;
  if (root.tagName === 'IMG') handleImage(root);
  root.querySelectorAll('img').forEach(handleImage);
}

let scrollScheduled = false;
window.addEventListener(
  'scroll',
  () => {
    if (scrollScheduled || queue.length === 0) return;
    scrollScheduled = true;
    requestAnimationFrame(() => {
      scrollScheduled = false;
      pumpQueue();
    });
  },
  { passive: true }
);

const observer = new MutationObserver((mutations) => {
  for (const m of mutations) {
    if (m.type === 'attributes' && m.target?.tagName === 'IMG') {
      handleImage(m.target);
    } else if (m.type === 'childList') {
      for (const node of m.addedNodes) {
        if (node.nodeType === 1) scan(node);
      }
    }
  }
});

scan(document);
if (document.documentElement) {
  observer.observe(document.documentElement, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['src', 'srcset'],
  });
}