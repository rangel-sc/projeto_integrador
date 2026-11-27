// Guardião — content script
// O CSS (content.css) já deixa toda <img> borrada; aqui liberamos só as seguras.
const MIN_SIZE = 80; // ignora ícones e imagens pequenas

const seen = new WeakMap(); // img -> src já tratado

function markOk(img) {
  img.removeAttribute('data-gd-block');
  img.setAttribute('data-gd-ok', '');
}
function markBlocked(img) {
  img.removeAttribute('data-gd-ok');
  img.setAttribute('data-gd-block', '');
}

async function classify(src) {
  try {
    return await chrome.runtime.sendMessage({ type: 'classify', src });
  } catch {
    return { ok: false }; // contexto da extensão invalidado (ex.: extensão recarregada)
  }
}

function handleImg(img) {
  const src = img.currentSrc || img.src;
  if (!src) return;
  if (seen.get(img) === src) return;
  seen.set(img, src);
  img.removeAttribute('data-gd-ok');
  img.removeAttribute('data-gd-block');

  // blob:, file: etc. não são acessíveis pelo documento offscreen (v1: libera).
  if (!/^(https?:|data:)/i.test(src)) return markOk(img);

  const run = async () => {
    if (seen.get(img) !== src) return; // a imagem mudou enquanto carregava
    if (img.naturalWidth < MIN_SIZE || img.naturalHeight < MIN_SIZE) return markOk(img);
    const res = await classify(src);
    if (seen.get(img) !== src) return;
    if (!res?.ok) return markOk(img);       // falha ao classificar: libera (decisão de produto, ver README)
    res.blocked ? markBlocked(img) : markOk(img);
  };

  if (img.complete && img.naturalWidth > 0) run();
  else img.addEventListener('load', run, { once: true });
}

function scan(root) {
  if (root.nodeType !== 1) return;
  if (root.tagName === 'IMG') handleImg(root);
  root.querySelectorAll?.('img').forEach(handleImg);
}

new MutationObserver((mutations) => {
  for (const m of mutations) {
    if (m.type === 'attributes') handleImg(m.target);
    else m.addedNodes.forEach(scan);
  }
}).observe(document.documentElement, {
  childList: true,
  subtree: true,
  attributes: true,
  attributeFilter: ['src', 'srcset'],
});

document.addEventListener('DOMContentLoaded', () => scan(document.documentElement));
