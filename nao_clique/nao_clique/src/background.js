// Não Clique — service worker (Manifest V3)
import { compileRules, matchesAny } from './search-matcher.js';
import { apiFetch } from './api.js';

const PORN_THRESHOLD = 0.65;
const HENTAI_THRESHOLD = 0.65;
const SITE_DEDUPE_MS = 5000;
const IMAGE_AGGREGATE_MS = 60000;
const MAX_EVENTS = 5000;
const SYNC_BATCH = 400;
const KEEP_SYNCED_MS = 2 * 24 * 3600_000;
const DYNAMIC_RULE_BASE_ID = 10000;
const FAST_SYNC_INTERVAL_MS = 3000;
const NAV_SYNC_COOLDOWN_MS = 800;

Promise.resolve(chrome.storage.local.setAccessLevel?.({ accessLevel: 'TRUSTED_CONTEXTS' })).catch(() => {});

/* ---------- Domínios bloqueados (lista estática + bloqueios personalizados do psicólogo) ---------- */
let adultSet = null;
async function loadAdultSet() {
  if (!adultSet) {
    const res = await fetch(chrome.runtime.getURL('lists/adult-domains.json'));
    adultSet = new Set(await res.json());
  }
  return adultSet;
}

function matchesDomainSet(host, set) {
  const parts = host.toLowerCase().split('.');
  for (let i = 0; i < parts.length - 1; i++) {
    if (set.has(parts.slice(i).join('.'))) return true;
  }
  return false;
}

async function enforceOnOpenTabs(domainSet) {
  if (!domainSet.size) return;
  try {
    const tabs = await chrome.tabs.query({});
    const blockedUrl = chrome.runtime.getURL('blocked.html');
    for (const tab of tabs) {
      if (!tab.id || !tab.url || tab.url.startsWith(blockedUrl)) continue;
      let host;
      try { host = new URL(tab.url).hostname.replace(/^www\./, '').toLowerCase(); } catch { continue; }
      if (matchesDomainSet(host, domainSet)) {
        await chrome.storage.local.set({
          lastBlocked: { type: 'site', domain: host, custom: true, at: Date.now() },
        });
        chrome.tabs.update(tab.id, { url: blockedUrl }).catch(() => {});
      }
    }
  } catch {
    // ignora abas restritas
  }
}

let rulesChain = Promise.resolve();
function applyDynamicBlockRules(domains) {
  const run = rulesChain.then(async () => {
    try {
      const existing = await chrome.declarativeNetRequest.getDynamicRules();
      const removeRuleIds = existing.map((r) => r.id);
      const clean = [
        ...new Set(
          (domains || [])
            .map((d) =>
              String(d)
                .trim()
                .toLowerCase()
                .replace(/^https?:\/\//, '')
                .split('/')[0]
                .split(':')[0]
                .replace(/^www\./, '')
            )
            .filter((d) => /^[a-z0-9.-]+\.[a-z]{2,}$/.test(d))
        ),
      ];
      const addRules = [];
      let nextId = DYNAMIC_RULE_BASE_ID;

      if (clean.length > 0) {
        addRules.push({
          id: nextId++,
          priority: 10,
          action: { type: 'redirect', redirect: { extensionPath: '/blocked.html' } },
          condition: { requestDomains: clean, resourceTypes: ['main_frame'] },
        });
        addRules.push({
          id: nextId++,
          priority: 9,
          action: { type: 'block' },
          condition: {
            requestDomains: clean,
            resourceTypes: ['sub_frame', 'image', 'media', 'script', 'stylesheet', 'font', 'xmlhttprequest', 'ping', 'other'],
          },
        });
      }
      await chrome.declarativeNetRequest.updateDynamicRules({ removeRuleIds, addRules });
      await enforceOnOpenTabs(new Set(clean));
    } catch (e) {
      console.error('regras dinâmicas', e);
    }
  });
  rulesChain = run;
  return run;
}

let lastCustomSyncAt = 0;
let customSyncInFlight = null;

function syncCustomBlocks(token, { timeoutMs = 4000 } = {}) {
  if (!token) return Promise.resolve({ ok: false, error: 'Extensão não vinculada.' });
  if (customSyncInFlight) return customSyncInFlight;

  customSyncInFlight = (async () => {
    try {
      const res = await Promise.race([
        apiFetch('/api/device/blocks', { token }),
        new Promise((resolve) => setTimeout(() => resolve({ timeout: true }), timeoutMs)),
      ]);
      if (res?.timeout) return { ok: false, timeout: true };
      if (!res.ok) {
        await handleApiFailure(res);
        return { ok: false, error: res.networkError ? 'Sem conexão com o servidor.' : 'Falha ao sincronizar.' };
      }
      lastCustomSyncAt = Date.now();
      const domains = Array.isArray(res.data?.domains) ? res.data.domains : [];
      await chrome.storage.local.set({ customDomains: domains });
      await applyDynamicBlockRules(domains);
      return { ok: true, count: domains.length, domains };
    } finally {
      customSyncInFlight = null;
    }
  })();

  return customSyncInFlight;
}

/* ---------- Registro de eventos ---------- */
let chain = Promise.resolve();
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
      last.count += 1;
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

function clearLink() {
  return enqueue(async () => {
    await markAllSynced();
    await chrome.storage.local.remove(['link', 'sync', 'customDomains']);
    await applyDynamicBlockRules([]);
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
    await syncCustomBlocks(link.deviceToken);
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
  if (res.ok) {
    await setSyncStatus({ lastOkAt: Date.now(), lastError: null });
    await syncCustomBlocks(link.deviceToken);
  } else {
    await handleApiFailure(res);
  }
}

async function handlePair(msg) {
  const code = String(msg?.code ?? '').trim();
  if (!code) return { ok: false, error: 'Digite o código.' };
  if (msg?.consent !== true) return { ok: false, error: 'É preciso aceitar o compartilhamento para vincular.' };

  const res = await Promise.race([
    apiFetch('/api/pair', { method: 'POST', body: { code, consent: true, deviceName: 'Chrome' } }),
    new Promise((resolve) => setTimeout(() => resolve({ networkError: true }), 8000)),
  ]);

  if (res.networkError) return { ok: false, error: 'Não foi possível conectar ao servidor (127.0.0.1:3000).' };
  if (!res.ok) return { ok: false, error: res.data?.error ?? 'Não foi possível vincular.' };

  const link = {
    deviceToken: res.data.deviceToken,
    patientName: res.data.patient?.displayName ?? 'Paciente',
    psychologistName: res.data.psychologist?.name ?? 'Profissional',
    clinic: res.data.psychologist?.clinic ?? null,
    linkedAt: Date.now(),
  };

  await enqueue(async () => {
    await markAllSynced();
    await chrome.storage.local.set({ link });
  });

  syncCustomBlocks(link.deviceToken, { timeoutMs: 2500 }).catch(() => {});
  await setSyncStatus({ lastOkAt: Date.now(), lastError: null });
  return { ok: true };
}

async function handleUnlink() {
  const { link } = await chrome.storage.local.get('link');
  if (!link) return { ok: true };
  const res = await apiFetch('/api/unlink', { method: 'POST', token: link.deviceToken });
  if (res.networkError) return { ok: false, error: 'Sem conexão com o servidor. Tente de novo.' };
  if (!res.ok && res.status >= 500) return { ok: false, error: 'Erro no servidor. Tente de novo.' };
  await clearLink();
  return { ok: true };
}

async function syncNowFromStorage() {
  const { link } = await chrome.storage.local.get('link');
  if (link?.deviceToken) await syncCustomBlocks(link.deviceToken);
}

async function ensureAlarms() {
  for (const [name, periodInMinutes] of [['sync', 1], ['heartbeat', 15]]) {
    if (!(await chrome.alarms.get(name))) chrome.alarms.create(name, { periodInMinutes });
  }
}
ensureAlarms().catch(() => {});
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === 'sync' || alarm.name === 'sync-soon') syncEvents().catch(() => {});
  else if (alarm.name === 'heartbeat') heartbeat().catch(() => {});
});
chrome.runtime.onStartup.addListener(() => { syncEvents().catch(() => {}); });
chrome.runtime.onInstalled.addListener(() => { syncEvents().catch(() => {}); });

chrome.tabs.onActivated.addListener(() => { syncNowFromStorage().catch(() => {}); });
chrome.windows.onFocusChanged.addListener((winId) => {
  if (winId !== chrome.windows.WINDOW_ID_NONE) syncNowFromStorage().catch(() => {});
});
setInterval(() => { syncNowFromStorage().catch(() => {}); }, FAST_SYNC_INTERVAL_MS);

/* ---------- Tentativas de acessar sites bloqueados ---------- */
const lastSite = new Map();
async function checkBlockedSite(d) {
  if (d.frameId !== 0) return;
  let url;
  try { url = new URL(d.url); } catch { return; }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return;

  const cleanHost = url.hostname.replace(/^www\./, '').toLowerCase();
  const [set, stored] = await Promise.all([
    loadAdultSet(),
    chrome.storage.local.get(['customDomains', 'link']),
  ]);

  let customDomains = stored.customDomains || [];
  let isCustom = matchesDomainSet(cleanHost, new Set(customDomains));
  const isAdult = matchesDomainSet(cleanHost, set);

  if (!isAdult && !isCustom && stored.link?.deviceToken && Date.now() - lastCustomSyncAt > NAV_SYNC_COOLDOWN_MS) {
    const fresh = await syncCustomBlocks(stored.link.deviceToken, { timeoutMs: 800 });
    if (fresh?.ok && Array.isArray(fresh.domains)) {
      customDomains = fresh.domains;
      isCustom = matchesDomainSet(cleanHost, new Set(customDomains));
    }
  }

  if (!isAdult && !isCustom) return;

  await chrome.storage.local.set({
    lastBlocked: { type: 'site', domain: cleanHost, custom: isCustom, at: Date.now() },
  });

  const now = Date.now();
  if (now - (lastSite.get(cleanHost) || 0) >= SITE_DEDUPE_MS) {
    lastSite.set(cleanHost, now);
    logEvent('site_blocked', cleanHost);
  }

  chrome.tabs.update(d.tabId, { url: chrome.runtime.getURL('blocked.html') }).catch(() => {});
}
chrome.webNavigation.onBeforeNavigate.addListener(checkBlockedSite);
chrome.webNavigation.onHistoryStateUpdated.addListener(checkBlockedSite);

/* ---------- Pesquisas bloqueadas ---------- */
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
  await chrome.storage.local.set({
    lastBlocked: { type: 'search', domain: host, at: Date.now() },
  });

  const now = Date.now();
  if (now - (lastSearch.get(host) || 0) > SEARCH_DEDUPE_MS) {
    lastSearch.set(host, now);
    logEvent('search_blocked', host);
  }
  chrome.tabs.update(details.tabId, { url: chrome.runtime.getURL('blocked-search.html') }).catch(() => {});
}
chrome.webNavigation.onBeforeNavigate.addListener(checkSearch);
chrome.webNavigation.onHistoryStateUpdated.addListener(checkSearch);

/* ---------- Documento offscreen (nsfwjs) ---------- */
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

function warmupOffscreen() {
  ensureOffscreen()
    .then(() => chrome.runtime.sendMessage({ target: 'offscreen', type: 'warmup' }))
    .catch(() => {});
}
warmupOffscreen();
chrome.webNavigation.onCommitted.addListener((d) => {
  if (d.frameId === 0 && (d.url.startsWith('http://') || d.url.startsWith('https://'))) {
    warmupOffscreen();
  }
});

async function handleClassify(msg, sender) {
  try {
    await ensureOffscreen();
    const r = await chrome.runtime.sendMessage({ target: 'offscreen', type: 'classify', src: msg.src });
    if (!r?.ok) return { ok: false };
    const s = r.scores || {};
    const porn = s.Porn || 0;
    const hentai = s.Hentai || 0;
    const sexy = s.Sexy || 0;
    const neutral = s.Neutral || 0;

    const explicit = porn + hentai;
    const score = explicit + sexy * 0.4;
    const blocked =
      neutral < 0.45 &&
      (explicit >= 0.36 || (explicit >= 0.22 && score >= 0.52));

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
  if (msg?.type === 'warmup') {
    ensureOffscreen()
      .then(() => chrome.runtime.sendMessage({ target: 'offscreen', type: 'warmup' }))
      .then(() => sendResponse({ ok: true }))
      .catch(() => sendResponse({ ok: false }));
    return true;
  }
  if (msg?.type === 'classify' && !msg.target) {
    handleClassify(msg, sender)
      .then(sendResponse)
      .catch(() => sendResponse({ ok: false }));
    return true;
  }
  if (sender.id === chrome.runtime.id && msg?.type === 'pair') {
    handlePair(msg)
      .then(sendResponse)
      .catch((e) => sendResponse({ ok: false, error: `Erro interno: ${e?.message || e}` }));
    return true;
  }
  if (sender.id === chrome.runtime.id && msg?.type === 'unlink') {
    handleUnlink()
      .then(sendResponse)
      .catch((e) => sendResponse({ ok: false, error: `Erro interno: ${e?.message || e}` }));
    return true;
  }
  if (sender.id === chrome.runtime.id && msg?.type === 'syncNow') {
    chrome.storage.local
      .get('link')
      .then(({ link }) => syncCustomBlocks(link?.deviceToken))
      .then(sendResponse)
      .catch(() => sendResponse({ ok: false, error: 'Falha ao sincronizar.' }));
    return true;
  }
  return false;
});