import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';

async function startApp(extra = {}) {
  const app = createApp({ dbPath: ':memory:', secret: 'segredo-de-teste', silent: true, ...extra });
  const port = await app.listen(0, '127.0.0.1');
  const base = `http://127.0.0.1:${port}`;
  const api = async (method, path, body, token) => {
    const res = await fetch(base + path, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const raw = await res.text();
    return { status: res.status, body: raw ? JSON.parse(raw) : null };
  };
  return { app, api };
}

async function setup() {
  const ctx = await startApp();
  const reg = await ctx.api('POST', '/api/auth/register', { name: 'Dra. Ana', email: 'ana@clinica.com', password: 'senha-bem-longa-1', clinic: 'Clínica Mente' });
  assert.equal(reg.status, 201);
  const token = reg.body.token;
  const created = await ctx.api('POST', '/api/patients', { displayName: 'Paciente A' }, token);
  assert.equal(created.status, 201);
  return { ...ctx, token, patientId: created.body.patient.id, pairCode: created.body.pairCode };
}

async function pair(ctx) {
  const r = await ctx.api('POST', '/api/pair', { code: ctx.pairCode, consent: true, deviceName: 'PC da casa' });
  assert.equal(r.status, 200);
  return r.body.deviceToken;
}

test('cadastro e login do psicólogo', async () => {
  const { app, api } = await startApp();
  try {
    assert.equal((await api('POST', '/api/auth/register', { name: 'A', email: 'x@y.com', password: 'senha-bem-longa-1' })).status, 400); // nome curto
    assert.equal((await api('POST', '/api/auth/register', { name: 'Ana', email: 'ruim', password: 'senha-bem-longa-1' })).status, 400);
    assert.equal((await api('POST', '/api/auth/register', { name: 'Ana', email: 'ana@x.com', password: 'curta' })).status, 400);
    const ok = await api('POST', '/api/auth/register', { name: 'Ana', email: 'Ana@X.com', password: 'senha-bem-longa-1' });
    assert.equal(ok.status, 201);
    assert.equal((await api('POST', '/api/auth/register', { name: 'Ana', email: 'ana@x.com', password: 'senha-bem-longa-1' })).status, 409);

    assert.equal((await api('POST', '/api/auth/login', { email: 'ana@x.com', password: 'errada-errada' })).status, 401);
    const login = await api('POST', '/api/auth/login', { email: 'ana@x.com', password: 'senha-bem-longa-1' });
    assert.equal(login.status, 200);
    assert.equal((await api('GET', '/api/me')).status, 401);
    const me = await api('GET', '/api/me', undefined, login.body.token);
    assert.equal(me.body.psychologist.email, 'ana@x.com');
    assert.equal((await api('GET', '/api/me', undefined, login.body.token + 'x')).status, 401);
  } finally { await app.close(); }
});

test('cadastro pode ser desativado', async () => {
  const { app, api } = await startApp({ allowRegistration: false });
  try {
    assert.equal((await api('POST', '/api/auth/register', { name: 'Ana', email: 'ana@x.com', password: 'senha-bem-longa-1' })).status, 403);
  } finally { await app.close(); }
});

test('login bloqueia depois de muitas tentativas erradas', async () => {
  const { app, api } = await startApp();
  try {
    await api('POST', '/api/auth/register', { name: 'Ana', email: 'ana@x.com', password: 'senha-bem-longa-1' });
    for (let i = 0; i < 8; i++) assert.equal((await api('POST', '/api/auth/login', { email: 'ana@x.com', password: 'errada-errada' })).status, 401);
    assert.equal((await api('POST', '/api/auth/login', { email: 'ana@x.com', password: 'senha-bem-longa-1' })).status, 429);
  } finally { await app.close(); }
});

test('vínculo: código inválido, sem consentimento, uso único', async () => {
  const ctx = await setup();
  try {
    assert.equal((await ctx.api('POST', '/api/pair', { code: 'AAAA-BBBB', consent: true })).status, 400);
    assert.equal((await ctx.api('POST', '/api/pair', { code: ctx.pairCode, consent: false })).status, 400);
    assert.equal((await ctx.api('POST', '/api/pair', { code: ctx.pairCode })).status, 400);
    const deviceToken = await pair(ctx);
    assert.match(deviceToken, /^dev_/);
    // o mesmo código não funciona duas vezes
    assert.equal((await ctx.api('POST', '/api/pair', { code: ctx.pairCode, consent: true })).status, 400);
    const detail = await ctx.api('GET', `/api/patients/${ctx.patientId}`, undefined, ctx.token);
    assert.equal(detail.body.patient.status, 'active');
    assert.equal(detail.body.consents[0].action, 'granted');
    const me = await ctx.api('GET', '/api/device/me', undefined, deviceToken);
    assert.equal(me.body.psychologist.name, 'Dra. Ana');
  } finally { await ctx.app.close(); }
});

test('código aceita minúsculas e sem hífen', async () => {
  const ctx = await setup();
  try {
    const r = await ctx.api('POST', '/api/pair', { code: ctx.pairCode.replace('-', '').toLowerCase(), consent: true });
    assert.equal(r.status, 200);
  } finally { await ctx.app.close(); }
});

test('código expirado é recusado', async () => {
  const ctx = await setup();
  try {
    ctx.app.db.prepare('UPDATE patients SET pair_code_expires = ? WHERE id = ?').run(Date.now() - 1000, ctx.patientId);
    assert.equal((await ctx.api('POST', '/api/pair', { code: ctx.pairCode, consent: true })).status, 400);
    const novo = await ctx.api('POST', `/api/patients/${ctx.patientId}/pair-code`, {}, ctx.token);
    assert.equal(novo.status, 200);
    assert.equal((await ctx.api('POST', '/api/pair', { code: novo.body.pairCode, consent: true })).status, 200);
  } finally { await ctx.app.close(); }
});

test('tentativas erradas de código são limitadas', async () => {
  const ctx = await setup();
  try {
    for (let i = 0; i < 10; i++) assert.equal((await ctx.api('POST', '/api/pair', { code: 'ZZZZ-ZZZZ', consent: true })).status, 400);
    assert.equal((await ctx.api('POST', '/api/pair', { code: ctx.pairCode, consent: true })).status, 429);
  } finally { await ctx.app.close(); }
});

test('eventos: envio, idempotência, atualização de contagem e rejeições', async () => {
  const ctx = await setup();
  try {
    const dev = await pair(ctx);
    const now = Date.now();
    const events = [
      { t: now - 3600_000, type: 'site_blocked', domain: 'xvideos.com', count: 1 },
      { t: now - 3000_000, type: 'image_blocked', domain: 'google.com', count: 5 },
      { t: now - 2000_000, type: 'search_blocked', domain: 'google.com', count: 1 },
    ];
    const first = await ctx.api('POST', '/api/events', { events }, dev);
    assert.deepEqual(first.body, { accepted: 3, rejected: 0 });
    await ctx.api('POST', '/api/events', { events }, dev); // reenvio não duplica
    const upd = await ctx.api('POST', '/api/events', { events: [{ ...events[1], count: 9 }] }, dev); // contagem cresceu
    assert.equal(upd.body.accepted, 1);

    const bad = await ctx.api('POST', '/api/events', {
      events: [
        { t: now, type: 'virus', domain: 'a.com', count: 1 },
        { t: 'ontem', type: 'site_blocked', domain: 'a.com', count: 1 },
        { t: now, type: 'site_blocked', domain: 'http://a.com/caminho?q=segredo', count: 1 },
        { t: now - 90 * 86400000, type: 'site_blocked', domain: 'a.com', count: 1 },
        { t: now, type: 'site_blocked', domain: 'a.com', count: -3 },
      ],
    }, dev);
    assert.deepEqual(bad.body, { accepted: 0, rejected: 5 });
    assert.equal((await ctx.api('POST', '/api/events', { events: [] }, dev)).status, 400);
    assert.equal((await ctx.api('POST', '/api/events', { events }, 'dev_falso')).status, 401);
    assert.equal((await ctx.api('POST', '/api/events', { events })).status, 401);

    const list = await ctx.api('GET', `/api/patients/${ctx.patientId}/events`, undefined, ctx.token);
    assert.equal(list.body.events.length, 3);
    assert.equal(list.body.events.find((e) => e.type === 'image_blocked').count, 9);
  } finally { await ctx.app.close(); }
});

test('relatório: totais, dias, horas, domínios e sequência limpa', async () => {
  const ctx = await setup();
  try {
    const dev = await pair(ctx);
    const now = Date.now();
    const H = 3600_000;
    await ctx.api('POST', '/api/events', {
      events: [
        { t: now - 2 * H, type: 'site_blocked', domain: 'xvideos.com', count: 1 },
        { t: now - 3 * H, type: 'site_blocked', domain: 'xvideos.com', count: 1 },
        { t: now - 4 * H, type: 'search_blocked', domain: 'google.com', count: 1 },
        { t: now - 5 * H, type: 'image_blocked', domain: 'google.com', count: 12 },
        { t: now - 10 * 86400000, type: 'site_blocked', domain: 'xnxx.com', count: 1 },
      ],
    }, dev);
    const r = await ctx.api('GET', `/api/patients/${ctx.patientId}/report`, undefined, ctx.token);
    assert.equal(r.status, 200);
    const rep = r.body;
    assert.equal(rep.range.days, 30);
    assert.equal(rep.byDay.length, 30);
    assert.equal(rep.totals.site_blocked, 3);
    assert.equal(rep.totals.search_blocked, 1);
    assert.equal(rep.totals.image_blocked, 12);
    assert.equal(rep.totals.intentional, 4);
    assert.equal(rep.totals.all, 16);
    assert.equal(rep.byDay.reduce((n, d) => n + d.site_blocked + d.search_blocked + d.image_blocked, 0), 16);
    assert.equal(rep.byHour.reduce((a, b) => a + b, 0), 16);
    assert.equal(rep.topDomains[0].domain, 'google.com');
    assert.equal(rep.topDomains[0].total, 13);
    assert.equal(rep.cleanStreak.basedOn, 'ultima_tentativa');
    assert.ok(rep.cleanStreak.days <= 1);
    assert.equal(rep.previous.totals.all, 0);
    assert.equal(rep.byHourIntentional.reduce((a, b) => a + b, 0), 4);
    assert.equal(rep.distinctDomains, rep.topDomains.length);
    assert.ok(rep.daysWithRecords >= 1 && rep.daysWithRecords <= 30);
    assert.ok(rep.lastEvent && typeof rep.lastEvent.domain === 'string');

    // período anterior
    const anterior = await ctx.api('GET', `/api/patients/${ctx.patientId}/report?from=${rep.range.from}&to=${rep.range.to}&tz=UTC`, undefined, ctx.token);
    assert.equal(anterior.status, 200);

    // validações
    assert.equal((await ctx.api('GET', `/api/patients/${ctx.patientId}/report?from=2026-13-40`, undefined, ctx.token)).status, 400);
    assert.equal((await ctx.api('GET', `/api/patients/${ctx.patientId}/report?tz=Marte/Olimpo`, undefined, ctx.token)).status, 400);
    assert.equal((await ctx.api('GET', `/api/patients/${ctx.patientId}/report?from=2020-01-01&to=2026-01-01`, undefined, ctx.token)).status, 400);
  } finally { await ctx.app.close(); }
});

test('um psicólogo não enxerga pacientes de outro', async () => {
  const ctx = await setup();
  try {
    const other = await ctx.api('POST', '/api/auth/register', { name: 'Dr. Bruno', email: 'bruno@clinica.com', password: 'senha-bem-longa-2' });
    const t2 = other.body.token;
    assert.equal((await ctx.api('GET', `/api/patients/${ctx.patientId}`, undefined, t2)).status, 404);
    assert.equal((await ctx.api('GET', `/api/patients/${ctx.patientId}/report`, undefined, t2)).status, 404);
    assert.equal((await ctx.api('GET', `/api/patients/${ctx.patientId}/events`, undefined, t2)).status, 404);
    assert.equal((await ctx.api('POST', `/api/patients/${ctx.patientId}/pair-code`, {}, t2)).status, 404);
    assert.equal((await ctx.api('DELETE', `/api/patients/${ctx.patientId}`, undefined, t2)).status, 404);
    assert.deepEqual((await ctx.api('GET', '/api/patients', undefined, t2)).body.patients, []);
    assert.equal((await ctx.api('GET', '/api/patients', undefined, ctx.token)).body.patients.length, 1);
    // token de dispositivo não abre rotas de psicólogo
    const dev = await pair(ctx);
    assert.equal((await ctx.api('GET', '/api/patients', undefined, dev)).status, 401);
  } finally { await ctx.app.close(); }
});

test('paciente encerra o vínculo e o psicólogo pode convidar de novo', async () => {
  const ctx = await setup();
  try {
    const dev = await pair(ctx);
    const unlink = await ctx.api('POST', '/api/unlink', {}, dev);
    assert.equal(unlink.status, 200);
    const after = await ctx.api('POST', '/api/events', { events: [{ t: Date.now(), type: 'site_blocked', domain: 'a.com', count: 1 }] }, dev);
    assert.equal(after.status, 403);
    assert.equal(after.body.code, 'vinculo_encerrado');
    const detail = await ctx.api('GET', `/api/patients/${ctx.patientId}`, undefined, ctx.token);
    assert.equal(detail.body.patient.status, 'revoked');
    assert.ok(detail.body.consents.some((c) => c.action === 'revoked'));

    const novo = await ctx.api('POST', `/api/patients/${ctx.patientId}/pair-code`, {}, ctx.token);
    assert.equal(novo.status, 200);
    const repair = await ctx.api('POST', '/api/pair', { code: novo.body.pairCode, consent: true });
    assert.equal(repair.status, 200);
    // o token antigo continua inválido (vínculo encerrado)
    const antigo = await ctx.api('GET', '/api/device/me', undefined, dev);
    assert.equal(antigo.status, 403);
    assert.equal(antigo.body.code, 'vinculo_encerrado');
  } finally { await ctx.app.close(); }
});

test('apagar paciente remove todos os dados e invalida o dispositivo', async () => {
  const ctx = await setup();
  try {
    const dev = await pair(ctx);
    await ctx.api('POST', '/api/events', { events: [{ t: Date.now() - 1000, type: 'site_blocked', domain: 'a.com', count: 1 }] }, dev);
    assert.equal((await ctx.api('DELETE', `/api/patients/${ctx.patientId}`, undefined, ctx.token)).status, 204);
    for (const table of ['patients', 'devices', 'events', 'consent_log'])
      assert.equal(ctx.app.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n, 0, table);
    assert.equal((await ctx.api('GET', '/api/device/me', undefined, dev)).status, 401);
  } finally { await ctx.app.close(); }
});

test('lista de pacientes: resumo de 7 dias e alerta de sem sinal', async () => {
  const ctx = await setup();
  try {
    const dev = await pair(ctx);
    await ctx.api('POST', '/api/events', { events: [{ t: Date.now() - 1000, type: 'site_blocked', domain: 'a.com', count: 2 }] }, dev);
    let list = await ctx.api('GET', '/api/patients', undefined, ctx.token);
    assert.equal(list.body.patients[0].last7days.site_blocked, 2);
    assert.equal(list.body.patients[0].noSignal, false);
    ctx.app.db.prepare('UPDATE patients SET last_seen_at = ? WHERE id = ?').run(Date.now() - 48 * 3600_000, ctx.patientId);
    list = await ctx.api('GET', '/api/patients', undefined, ctx.token);
    assert.equal(list.body.patients[0].noSignal, true);
    await ctx.api('POST', '/api/heartbeat', {}, dev);
    list = await ctx.api('GET', '/api/patients', undefined, ctx.token);
    assert.equal(list.body.patients[0].noSignal, false);
  } finally { await ctx.app.close(); }
});

test('segurança básica: CORS só para origens permitidas, JSON inválido e rota inexistente', async () => {
  const { app, api } = await startApp({ corsOrigins: ['http://localhost:5173'] });
  try {
    const base = `http://127.0.0.1:${app.server.address().port}`;
    const ok = await fetch(base + '/health', { headers: { Origin: 'http://localhost:5173' } });
    assert.equal(ok.headers.get('access-control-allow-origin'), 'http://localhost:5173');
    const no = await fetch(base + '/health', { headers: { Origin: 'http://malicioso.com' } });
    assert.equal(no.headers.get('access-control-allow-origin'), null);
    assert.equal(ok.headers.get('x-content-type-options'), 'nosniff');
    const bad = await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{nao-e-json' });
    assert.equal(bad.status, 400);
    assert.equal((await api('GET', '/api/nao-existe')).status, 404);
  } finally { await app.close(); }
});
