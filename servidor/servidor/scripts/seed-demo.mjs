// Cria dados de demonstração pela própria API (o servidor precisa estar rodando).
//   npm start      (num terminal)
//   npm run seed   (em outro)
const BASE = process.env.BASE ?? 'http://127.0.0.1:3000';
const EMAIL = 'demo@naoclique.local';
const PASSWORD = 'demo-senha-123';
const DAY = 86400000;

async function call(method, path, body, token) {
  const res = await fetch(BASE + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const raw = await res.text();
  const data = raw ? JSON.parse(raw) : null;
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status} ${data?.error ?? ''}`);
  return data;
}

// Gerador pseudoaleatório fixo, para o demo sempre sair parecido.
let seed = 42;
const rand = () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const pick = (arr) => arr[Math.floor(rand() * arr.length)];

let auth;
try {
  auth = await call('POST', '/api/auth/register', { name: 'Dra. Demo', email: EMAIL, password: PASSWORD, clinic: 'Clínica Demonstração' });
} catch {
  auth = await call('POST', '/api/auth/login', { email: EMAIL, password: PASSWORD });
}

const created = await call('POST', '/api/patients', { displayName: 'Paciente Demo' }, auth.token);
const { deviceToken } = await call('POST', '/api/pair', { code: created.pairCode, consent: true, deviceName: 'Demo' });

const adultSites = ['xvideos.com', 'pornhub.com', 'xnxx.com', 'xhamster.com'];
const pages = ['google.com', 'reddit.com', 'twitter.com', 'imgur.com', 'pinterest.com'];
const now = Date.now();
const events = [];
for (let daysAgo = 29; daysAgo >= 0; daysAgo--) {
  const improving = daysAgo / 29; // mais tentativas no começo, menos agora
  const attempts = Math.floor(rand() * (1 + 4 * improving));
  for (let i = 0; i < attempts; i++) {
    const night = rand() < 0.6; // a maioria à noite
    const ts = now - daysAgo * DAY - Math.floor((night ? 0 : 8 * 3600_000) + rand() * 6 * 3600_000);
    events.push({ t: ts, type: rand() < 0.65 ? 'site_blocked' : 'search_blocked', domain: pick(adultSites), count: 1 });
  }
  const imageEvents = Math.floor(rand() * 3);
  for (let i = 0; i < imageEvents; i++) {
    events.push({ t: now - daysAgo * DAY - Math.floor(rand() * 12 * 3600_000), type: 'image_blocked', domain: pick(pages), count: 1 + Math.floor(rand() * 25) });
  }
}
// só eventos já ocorridos, sem repetir o mesmo instante
const unique = new Map(events.filter((e) => e.t < now).map((e) => [`${e.t}|${e.type}|${e.domain}`, e]));
const list = [...unique.values()];
for (let i = 0; i < list.length; i += 400) await call('POST', '/api/events', { events: list.slice(i, i + 400) }, deviceToken);

console.log(`\nDados de demonstração criados (${list.length} eventos).`);
console.log(`\nLogin do psicólogo:  ${EMAIL}  /  ${PASSWORD}`);
console.log(`Paciente: ${created.patient.displayName} (id ${created.patient.id})`);
console.log(`\nRelatório: GET ${BASE}/api/patients/${created.patient.id}/report  (com o token do login)\n`);
