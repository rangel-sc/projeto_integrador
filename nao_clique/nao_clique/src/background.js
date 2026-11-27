// Guardião — service worker (Manifest V3)
import { compileRules, matchesAny } from './search-matcher.js';
import { apiFetch } from './api.js';

const BLOCK_THRESHOLD = 0.5;      // Porn + Hentai + Sexy >= 0.5 => bloqueia
const SITE_DEDUPE_MS = 5000;      // ignora a mesma tentativa de acesso repetida
const IMAGE_AGGREGATE_MS = 60000; // agrupa imagens bloqueadas do mesmo domínio por minuto
const MAX_EVENTS = 5000;
const SYNC_BATCH = 400;                    // eventos por envio ao servidor
const KEEP_SYNCED_MS = 2 * 24 * 3600_000;  // eventos já enviados ficam 2 dias no navegador (para o popup)

// O token do vínculo só pode ser lido por páginas da própria extensão.
Promise.resolve(chrome.storage.local.setAccessLevel?.({ accessLevel: 'TRUSTED_CONTEXTS' })).catch(() => {});

/* ---------- Lista de domínios adultos (usada só para registrar eventos;
   o bloqueio em si é feito pelas regras declarativas) ---------- */
let adultSet = null;
async function loadAdultSet() {
  if (!adultSet) {
    const res = await fetch(chrome.runtime.getURL('lists/adult-domains.json'));
    adultSet = new Set(await res.json());
  }
  return adultSet;
}
function isAdultHost(host, set) {
  const parts = host.split('.');
  for (let i = 0; i < parts.length - 1; i++) {
    if (set.has(parts.slice(i).join('.'))) return true;
  }
  return false;
}

/* ---------- Registro de eventos (fila local; sincroniza com o servidor se houver vínculo) ---------- */
let chain = Promise.resolve();
// Todas as escritas em 'events' passam por aqui, uma de cada vez, para não se atropelarem.
function enqueue(fn) {
  const run = chain.then(fn);
  chain = run.catch((e) => console.error('fila', e));
  return run;
}

function logEvent(type, domain) {
  enqueue(async () => {
    const { events = [] } = await chrome.storage.local.get('events');
    const now = Date.now();
    const last = events[events.length - 1];
    if (
      type === 'image_blocked' &&
      last && !last.synced && last.type === type && last.domain === domain &&
      now - last.t < IMAGE_AGGREGATE_MS
    ) {
      last.count += 1; // só agrega enquanto o evento ainda não foi enviado
    } else {
      events.push({ t: now, type, domain, count: 1, synced: false });
    }
    await chrome.storage.local.set({ events: events.slice(-MAX_EVENTS) });
  }).then(scheduleSync);
}

async function markAllSynced() {
  const { events = [] } = await chrome.storage.local.get('events');
  events.forEach((e) => (e.synced = true));
  await chrome.storage.local.set({ events });
}

/* ---------- Vínculo com o psicólogo e sincronização ---------- */
async function setSyncStatus(patch) {
  const { sync = {} } = await chrome.storage.local.get('sync');
  await chrome.storage.local.set({ sync: { ...sync, ...patch } });
}

// Apaga o vínculo. Tudo o que já foi registrado fica marcado como "enviado", então nada
// de antes do vínculo (ou depois de encerrá-lo) chega ao psicólogo.
function clearLink() {
  return enqueue(async () => {
    await markAllSynced();
    await chrome.storage.local.remove(['link', 'sync']);
  });
}

async function handleApiFailure(res) {
  if ((res.status === 403 && res.data?.code === 'vinculo_encerrado') || res.status === 401) {
    await clearLink();
    return;
  }
  await setSyncStatus({ lastError: res.networkError ? 'Sem conexão com o servidor.' : `Erro ${res.status} no servidor.` });
}

async function scheduleSync() {
  const { link } = await chrome.storage.local.get('link');
  if (!link) return;
  if (!(await chrome.alarms.get('sync-soon'))) chrome.alarms.create('sync-soon', { delayInMinutes: 1 });
}

async function markSynced(batch) {
  const sent = new Map(batch.map((e) => [`${e.t}|${e.type}|${e.domain}`, e.count]));
  const { events = [] } = await chrome.storage.local.get('events');
  for (const e of events) {
    const key = `${e.t}|${e.type}|${e.domain}`;
    // Se a contagem cresceu durante o envio, continua pendente e vai de novo (o servidor guarda o maior valor).
    if (sent.has(key) && e.count === sent.get(key)) e.synced = true;
  }
  await chrome.storage.local.set({ events });
}

async function prune() {
  const { events = [] } = await chrome.storage.local.get('events');
  const cutoff = Date.now() - KEEP_SYNCED_MS;
  const kept = events.filter((e) => !(e.synced && e.t < cutoff));
  if (kept.length !== events.length) await chrome.storage.local.set({ events: kept });
}

let syncing = false;
async function syncEvents() {
  if (syncing) return;
  syncing = true;
  try {
    const { link } = await chrome.storage.local.get('link');
    if (!link) return;
    const { events = [] } = await chrome.storage.local.get('events');
    const pending = events.filter((e) => !e.synced);
    for (let i = 0; i < pending.length; i += SYNC_BATCH) {
      const batch = pending.slice(i, i + SYNC_BATCH);
      const res = await apiFetch('/api/events', {
        method: 'POST',
        token: link.deviceToken,
        body: { events: batch.map(({ t, type, domain, count }) => ({ t, type, domain, count })) },
      });
      if (!res.ok) return handleApiFailure(res);
      await enqueue(() => markSynced(batch));
      await setSyncStatus({ lastOkAt: Date.now(), lastError: null });
    }
    await enqueue(prune);
  } finally {
    syncing = false;
  }
}

async function heartbeat() {
  const { link } = await chrome.storage.local.get('link');
  if (!link) return;
  const res = await apiFetch('/api/heartbeat', { method: 'POST', token: link.deviceToken });
  if (res.ok) await setSyncStatus({ lastOkAt: Date.now(), lastError: null });
  else await handleApiFailure(res);
}

async function handlePair(msg) {
  const code = String(msg.code ?? '').trim();
  if (!code) return { ok: false, error: 'Digite o código.' };
  if (msg.consent !== true) return { ok: false, error: 'É preciso aceitar o compartilhamento para vincular.' };
  const res = await apiFetch('/api/pair', { method: 'POST', body: { code, consent: true, deviceName: 'Chrome' } });
  if (res.networkError) return { ok: false, error: 'Não foi possível conectar ao servidor. Verifique a internet.' };
  if (!res.ok) return { ok: false, error: res.data?.error ?? 'Não foi possível vincular.' };
  const link = {
    deviceToken: res.data.deviceToken,
    patientName: res.data.patient.displayName,
    psychologistName: res.data.psychologist.name,
    clinic: res.data.psychologist.clinic ?? null,
    linkedAt: Date.now(),
  };
  await enqueue(async () => {
    await markAllSynced(); // o histórico anterior ao vínculo não é compartilhado
    await chrome.storage.local.set({ link });
  });
  await setSyncStatus({ lastOkAt: Date.now(), lastError: null });
  return { ok: true };
}

async function handleUnlink() {
  const { link } = await chrome.storage.local.get('link');
  if (!link) return { ok: true };
  const res = await apiFetch('/api/unlink', { method: 'POST', token: link.deviceToken });
  if (res.networkError) return { ok: false, error: 'Sem conexão com o servidor. Tente de novo.' };
  if (!res.ok && res.status >= 500) return { ok: false, error: 'Erro no servidor. Tente de novo.' };
  await clearLink(); // 401/403 = o servidor já tinha encerrado; limpamos do nosso lado também
  return { ok: true };
}

async function ensureAlarms() {
  for (const [name, periodInMinutes] of [['sync', 5], ['heartbeat', 30]]) {
    if (!(await chrome.alarms.get(name))) chrome.alarms.create(name, { periodInMinutes });
  }
}
ensureAlarms();
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === 'sync' || alarm.name === 'sync-soon') syncEvents();
  else if (alarm.name === 'heartbeat') heartbeat();
});
chrome.runtime.onStartup.addListener(() => { syncEvents(); });

/* ---------- Tentativas de acessar sites bloqueados ---------- */
const lastSite = new Map();
chrome.webNavigation.onBeforeNavigate.addListener(async (d) => {
  if (d.frameId !== 0) return;
  let host;
  try { host = new URL(d.url).hostname; } catch { return; }
  const set = await loadAdultSet();
  if (!isAdultHost(host, set)) return;
  const now = Date.now();
  if (now - (lastSite.get(host) || 0) < SITE_DEDUPE_MS) return;
  lastSite.set(host, now);
  logEvent('site_blocked', host.replace(/^www\./, ''));
});

/* ---------- Pesquisas bloqueadas (Google, Bing, YouTube etc.) ---------- */
const SEARCH_DEDUPE_MS = 3000;
const SEARCH_PARAMS = ['q', 'query', 'search_query', 'search', 'text', 'keyword', 'keywords'];

let searchRules = null;
async function loadSearchRules() {
  if (!searchRules) {
    const res = await fetch(chrome.runtime.getURL('lists/search-terms.json'));
    searchRules = compileRules(await res.json());
  }
  return searchRules;
}

const lastSearch = new Map();
async function checkSearch(details) {
  if (details.frameId !== 0) return;
  let url;
  try { url = new URL(details.url); } catch { return; }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return;

  const params = url.hostname.endsWith('yahoo.com') ? [...SEARCH_PARAMS, 'p'] : SEARCH_PARAMS;
  const queries = params.map((p) => url.searchParams.get(p)).filter(Boolean);
  if (!queries.length) return;

  const rules = await loadSearchRules();
  if (!queries.some((q) => matchesAny(rules, q))) return;

  const host = url.hostname.replace(/^www\./, '');
  const now = Date.now();
  if (now - (lastSearch.get(host) || 0) > SEARCH_DEDUPE_MS) {
    lastSearch.set(host, now);
    // Guardamos só o buscador, nunca o texto pesquisado.
    logEvent('search_blocked', host);
  }
  chrome.tabs.update(details.tabId, { url: chrome.runtime.getURL('blocked-search.html') });
}
chrome.webNavigation.onBeforeNavigate.addListener(checkSearch);
chrome.webNavigation.onHistoryStateUpdated.addListener(checkSearch); // buscas que não recarregam a página

/* ---------- Documento offscreen (onde o modelo do nsfwjs roda) ---------- */
let creating = null;
async function ensureOffscreen() {
  const ctx = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] });
  if (ctx.length) return;
  if (!creating) {
    creating = chrome.offscreen
      .createDocument({
        url: 'offscreen.html',
        reasons: ['DOM_PARSER'],
        justification: 'Executar o modelo de classificação de imagens (TensorFlow.js) com canvas/WebGL.',
      })
      .finally(() => { creating = null; });
  }
  await creating;
}

async function handleClassify(msg, sender) {
  try {
    await ensureOffscreen();
    const r = await chrome.runtime.sendMessage({ target: 'offscreen', type: 'classify', src: msg.src });
    if (!r?.ok) return { ok: false };
    const s = r.scores;
    const score = (s.Porn || 0) + (s.Hentai || 0) + (s.Sexy || 0);
    const blocked = score >= BLOCK_THRESHOLD;
    if (blocked) {
      let host = '';
      try { host = new URL(sender.tab?.url || '').hostname.replace(/^www\./, ''); } catch {}
      logEvent('image_blocked', host || 'desconhecido');
    }
    return { ok: true, blocked, score };
  } catch (e) {
    console.error('classify', e);
    return { ok: false };
  }
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type === 'classify' && !msg.target) {
    handleClassify(msg, sender).then(sendResponse);
    return true;
  }
  // Vincular e encerrar só são aceitos vindos do popup da própria extensão.
  const fromPopup = typeof sender.url === 'string' && sender.url.startsWith(chrome.runtime.getURL('popup.html'));
  if (fromPopup && msg?.type === 'pair') {
    handlePair(msg).then(sendResponse);
    return true;
  }
  if (fromPopup && msg?.type === 'unlink') {
    handleUnlink().then(sendResponse);
    return true;
  }
  return false;
});