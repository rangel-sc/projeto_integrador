// Não Clique — detecção e ocultação de imagens em páginas web (incluindo SPAs como X/Twitter)
const MIN_SIZE = 72;
const URL_CACHE = new Map(); // url -> boolean (true = bloqueada)
const IN_FLIGHT = new Map(); // url -> Promise<boolean>

function isAvatarOrUi(el) {
  if (!el || el.nodeType !== 1) return true;
  if (el.closest('[data-testid="Tweet-User-Avatar"], [role="navigation"], header, nav')) return true;
  const rect = el.getBoundingClientRect();
  if ((rect.width > 0 && rect.width < MIN_SIZE) || (rect.height > 0 && rect.height < MIN_SIZE)) return true;
  if (el.tagName === 'IMG' && el.complete && el.naturalWidth > 0 && (el.naturalWidth < MIN_SIZE || el.naturalHeight < MIN_SIZE)) {
    return true;
  }
  return false;
}

async function resolveFetchableSrc(rawUrl) {
  if (!rawUrl || rawUrl.startsWith('data:')) return rawUrl;
  if (!rawUrl.startsWith('blob:')) return rawUrl;
  try {
    const res = await fetch(rawUrl);
    const blob = await res.blob();
    return await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => resolve(typeof reader.result === 'string' ? reader.result : '');
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });
  } catch {
    return '';
  }
}

function classifyUrl(rawUrl) {
  if (URL_CACHE.has(rawUrl)) return Promise.resolve(URL_CACHE.get(rawUrl));
  if (IN_FLIGHT.has(rawUrl)) return IN_FLIGHT.get(rawUrl);

  const task = (async () => {
    try {
      const fetchable = await resolveFetchableSrc(rawUrl);
      if (!fetchable) return false;
      const res = await chrome.runtime.sendMessage({ type: 'classify', src: fetchable });
      const blocked = Boolean(res?.ok && res.blocked);
      URL_CACHE.set(rawUrl, blocked);
      return blocked;
    } catch {
      return false;
    } finally {
      IN_FLIGHT.delete(rawUrl);
    }
  })();

  IN_FLIGHT.set(rawUrl, task);
  return task;
}

function extractBgUrl(el) {
  const inline = el.style?.backgroundImage;
  const bg = inline && inline !== 'none' ? inline : getComputedStyle(el).backgroundImage;
  if (!bg || bg === 'none' || !bg.includes('url(')) return '';
  const match = bg.match(/url\(["']?(.*?)["']?\)/i);
  return match?.[1] || '';
}

async function inspectElement(el) {
  if (!el || el.nodeType !== 1 || isAvatarOrUi(el)) return;

  let url = '';
  if (el.tagName === 'IMG') {
    url = el.currentSrc || el.getAttribute('src') || '';
  } else {
    url = extractBgUrl(el);
  }

  if (!url || (!url.startsWith('http://') && !url.startsWith('https://') && !url.startsWith('blob:'))) return;
  if (el.dataset.ncCheckedUrl === url) return;
  el.dataset.ncCheckedUrl = url;

  if (URL_CACHE.has(url)) {
    el.classList.toggle('nc-img-blocked', URL_CACHE.get(url));
    return;
  }

  el.classList.add('nc-img-pending');
  const blocked = await classifyUrl(url);
  el.classList.remove('nc-img-pending');

  if (blocked) {
    el.classList.add('nc-img-blocked');
    const innerImg = el.tagName === 'IMG' ? null : el.querySelector('img');
    if (innerImg) innerImg.classList.add('nc-img-blocked');
  }
}

function scanTree(root = document) {
  if (!root || !root.querySelectorAll) return;
  if (root.nodeType === 1 && (root.tagName === 'IMG' || root.style?.backgroundImage)) {
    inspectElement(root);
  }
  root.querySelectorAll('img, [style*="background-image"]').forEach((el) => {
    if (el.tagName === 'IMG' && !el.complete) {
      el.addEventListener('load', () => inspectElement(el), { once: true });
    }
    inspectElement(el);
  });
}

const observer = new MutationObserver((mutations) => {
  for (const m of mutations) {
    if (m.type === 'attributes') {
      inspectElement(m.target);
    } else if (m.type === 'childList') {
      for (const node of m.addedNodes) {
        if (node.nodeType === 1) scanTree(node);
      }
    }
  }
});

function start() {
  if (!document.documentElement) return;
  scanTree(document);
  observer.observe(document.documentElement, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['src', 'srcset', 'style'],
  });
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', start, { once: true });
} else {
  start();
}