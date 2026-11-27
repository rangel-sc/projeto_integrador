import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from './config.js';
import { openDb, tx } from './db.js';
import {
  DUMMY_HASH, formatPairCode, generatePairCode, hashPassword, hashToken, newDeviceToken,
  normalizePairCode, signToken, verifyPassword, verifyToken,
} from './auth.js';
import { HttpError, applyCors, bearerToken, clientIp, readJson, sendJson, setSecurityHeaders } from './http.js';
import { RateLimiter } from './rateLimit.js';
import { addDays, buildReport, daysBetween, isValidDay, isValidTz, todayKey } from './report.js';

const DAY = 86400000;
const EVENT_TYPES = new Set(['site_blocked', 'image_blocked', 'search_blocked']);
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const DOMAIN_RE = /^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$/;

function normalizeBlockedDomain(raw) {
  if (typeof raw !== 'string') throw new HttpError(400, 'Informe o domínio do site.');
  let s = raw.trim().toLowerCase();
  s = s.replace(/^[a-z]+:\/\//, ''); // remove http:// ou https://
  s = s.split(/[/?#]/)[0];           // remove caminho, query e hash
  s = s.replace(/:\d+$/, '');        // remove porta
  s = s.replace(/^www\./, '');       // remove www.
  if (!s || !s.includes('.') || !DOMAIN_RE.test(s)) {
    throw new HttpError(400, 'Domínio inválido. Exemplo: instagram.com ou site.com.br');
  }
  return s;
}

const ok = (body, status = 200) => ({ status, body });

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};
// O dashboard não usa scripts nem estilos inline; a política abaixo bloqueia qualquer coisa fora do próprio servidor.
const DASHBOARD_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";

function text(value, min, max, label) {
  if (typeof value !== 'string') throw new HttpError(400, `${label} é obrigatório.`);
  const s = value.trim();
  if (s.length < min || s.length > max) throw new HttpError(400, `${label} deve ter entre ${min} e ${max} caracteres.`);
  return s;
}

export function createApp(overrides = {}) {
  const cfg = loadConfig(overrides);
  const db = openDb(cfg.dbPath);
  const limiter = new RateLimiter();
  const routes = [];
    const dashboardDir = resolve(overrides.dashboardDir ?? fileURLToPath(new URL('../dashboard/', import.meta.url)));

  async function serveDashboard(req, res, pathname) {
    let rel;
    try { rel = decodeURIComponent(pathname); } catch { throw new HttpError(404, 'Não encontrado.'); }
    if (rel.endsWith('/')) rel += 'index.html';
    const file = resolve(dashboardDir, '.' + rel);
    if (!file.startsWith(dashboardDir + sep)) throw new HttpError(404, 'Não encontrado.'); // bloqueia ../
    let data;
    try { data = await readFile(file); } catch { throw new HttpError(404, 'Não encontrado.'); }
    res.writeHead(200, {
      'Content-Type': MIME[extname(file)] ?? 'application/octet-stream',
      'Content-Length': data.length,
      'Content-Security-Policy': DASHBOARD_CSP,
      'X-Frame-Options': 'DENY',
    });
    res.end(data);
  }

  const route = (method, path, auth, handler) => {
    const keys = [];
    const re = new RegExp('^' + path.replace(/:([a-zA-Z]+)/g, (_, k) => (keys.push(k), '([^/]+)')) + '/?$');
    routes.push({ method, re, keys, auth, handler });
  };

  /* ---------- Autenticação ---------- */
  function authPsychologist(req) {
    const payload = verifyToken(cfg.secret, bearerToken(req));
    if (!payload || payload.typ !== 'psy') throw new HttpError(401, 'Sessão inválida ou expirada.');
    const psy = db.prepare('SELECT id, name, email, clinic FROM psychologists WHERE id = ?').get(payload.sub);
    if (!psy) throw new HttpError(401, 'Sessão inválida ou expirada.');
    return psy;
  }

  function authDevice(req) {
    const token = bearerToken(req);
    if (!token) throw new HttpError(401, 'Dispositivo não autenticado.');
    const row = db
      .prepare(
        `SELECT d.id AS device_id, d.revoked_at AS device_revoked, p.id AS patient_id, p.status, p.display_name, p.psychologist_id, p.consent_at
         FROM devices d JOIN patients p ON p.id = d.patient_id WHERE d.token_hash = ?`
      )
      .get(hashToken(token));
    if (!row) throw new HttpError(401, 'Dispositivo não autenticado.');
    // Dispositivo conhecido, mas sem vínculo ativo: a extensão usa esse código para voltar à tela de vincular.
    if (row.device_revoked || row.status !== 'active')
      throw new HttpError(403, 'O vínculo com o psicólogo foi encerrado.', 'vinculo_encerrado');
    return row;
  }

  /* ---------- Helpers ---------- */
  function publicPatient(p) {
    const lastSeen = p.last_seen_at ?? null;
    return {
      id: p.id,
      displayName: p.display_name,
      status: p.status,
      consentAt: p.consent_at ?? null,
      revokedAt: p.revoked_at ?? null,
      lastSeenAt: lastSeen,
      createdAt: p.created_at,
      pairCodePending: !!p.pair_code_hash && p.pair_code_expires > Date.now(),
      noSignal: p.status === 'active' && (!lastSeen || Date.now() - lastSeen > cfg.offlineAlertMs),
    };
  }

  function ownedPatient(psychologistId, idParam) {
    const id = Number(idParam);
    const patient = Number.isInteger(id)
      ? db.prepare('SELECT * FROM patients WHERE id = ? AND psychologist_id = ?').get(id, psychologistId)
      : null;
    if (!patient) throw new HttpError(404, 'Paciente não encontrado.');
    return patient;
  }

  function issuePairCode(patientId) {
    for (let attempt = 0; attempt < 5; attempt++) {
      const code = generatePairCode();
      try {
        db.prepare('UPDATE patients SET pair_code_hash = ?, pair_code_expires = ? WHERE id = ?').run(
          hashToken(code), Date.now() + cfg.pairCodeTtlMs, patientId
        );
        return code;
      } catch (e) {
        if (!String(e.message).includes('UNIQUE')) throw e;
      }
    }
    throw new HttpError(500, 'Não foi possível gerar o código.');
  }

  const authPayload = (psy) => ({
    token: signToken(cfg.secret, { sub: psy.id, typ: 'psy' }, cfg.tokenTtlSec),
    psychologist: { id: psy.id, name: psy.name, email: psy.email, clinic: psy.clinic ?? null },
  });

  

  /* =====================  PSICÓLOGO  ===================== */

  /* ---------- Bloqueios personalizados do paciente ---------- */
  route('GET', '/api/patients/:id/blocks', 'psy', ({ psy, params }) => {
    const patient = ownedPatient(psy.id, params.id);
    const blocks = db
      .prepare('SELECT id, domain, reason, created_at AS createdAt FROM patient_blocks WHERE patient_id = ? ORDER BY created_at DESC')
      .all(patient.id);
    return ok({ blocks });
  });

  route('POST', '/api/patients/:id/blocks', 'psy', ({ psy, params, body }) => {
    const patient = ownedPatient(psy.id, params.id);
    const domain = normalizeBlockedDomain(body.domain);
    const reason = body.reason ? text(body.reason, 1, 160, 'Observação') : null;
    const now = Date.now();
    try {
      const info = db
        .prepare('INSERT INTO patient_blocks (patient_id, domain, reason, created_at) VALUES (?, ?, ?, ?)')
        .run(patient.id, domain, reason, now);
      return ok({ block: { id: Number(info.lastInsertRowid), domain, reason, createdAt: now } }, 201);
    } catch (e) {
      if (String(e.message).includes('UNIQUE')) {
        throw new HttpError(409, 'Este domínio já está cadastrado nos bloqueios deste paciente.');
      }
      throw e;
    }
  });

  route('DELETE', '/api/patients/:id/blocks/:blockId', 'psy', ({ psy, params }) => {
    const patient = ownedPatient(psy.id, params.id);
    const blockId = Number(params.blockId);
    if (!Number.isInteger(blockId)) throw new HttpError(404, 'Bloqueio não encontrado.');
    const info = db.prepare('DELETE FROM patient_blocks WHERE id = ? AND patient_id = ?').run(blockId, patient.id);
    if (!info.changes) throw new HttpError(404, 'Bloqueio não encontrado.');
    return undefined;
  });

  route('GET', '/api/device/blocks', 'device', ({ device }) => {
    const rows = db
      .prepare('SELECT domain FROM patient_blocks WHERE patient_id = ? ORDER BY created_at DESC')
      .all(device.patient_id);
    return ok({ domains: rows.map((r) => r.domain) });
  });
  
  route('POST', '/api/auth/register', null, async ({ body, ip }) => {
    if (!cfg.allowRegistration) throw new HttpError(403, 'Cadastro desativado. Peça um convite à clínica.');
    if (!limiter.hit(`register:${ip}`, 10, 3600_000)) throw new HttpError(429, 'Muitas tentativas. Tente mais tarde.');
    const name = text(body.name, 2, 100, 'Nome');
    const email = text(body.email, 5, 200, 'E-mail').toLowerCase();
    if (!EMAIL_RE.test(email)) throw new HttpError(400, 'E-mail inválido.');
    if (typeof body.password !== 'string' || body.password.length < 10 || body.password.length > 200)
      throw new HttpError(400, 'A senha deve ter pelo menos 10 caracteres.');
    const clinic = body.clinic ? text(body.clinic, 1, 150, 'Clínica') : null;
    if (db.prepare('SELECT 1 FROM psychologists WHERE email = ?').get(email)) throw new HttpError(409, 'E-mail já cadastrado.');
    const hash = await hashPassword(body.password);
    const info = db
      .prepare('INSERT INTO psychologists (name, email, clinic, password_hash, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(name, email, clinic, hash, Date.now());
    return ok(authPayload({ id: Number(info.lastInsertRowid), name, email, clinic }), 201);
  });

  route('POST', '/api/auth/login', null, async ({ body, ip }) => {
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    const password = typeof body.password === 'string' ? body.password : '';
    if (limiter.blocked(`login-ip:${ip}`, 20) || limiter.blocked(`login-email:${email}`, 8))
      throw new HttpError(429, 'Muitas tentativas. Tente de novo em alguns minutos.');
    const psy = db.prepare('SELECT * FROM psychologists WHERE email = ?').get(email);
    const valid = await verifyPassword(password, psy ? psy.password_hash : DUMMY_HASH);
    if (!psy || !valid) {
      limiter.hit(`login-ip:${ip}`, 20, 15 * 60_000);
      limiter.hit(`login-email:${email}`, 8, 15 * 60_000);
      throw new HttpError(401, 'E-mail ou senha incorretos.');
    }
    limiter.reset(`login-email:${email}`);
    return ok(authPayload(psy));
  });

  route('GET', '/api/me', 'psy', ({ psy }) => ok({ psychologist: psy }));

  route('POST', '/api/patients', 'psy', ({ psy, body }) => {
    const displayName = text(body.displayName, 1, 80, 'Nome do paciente');
    const info = db
      .prepare('INSERT INTO patients (psychologist_id, display_name, status, created_at) VALUES (?, ?, ?, ?)')
      .run(psy.id, displayName, 'invited', Date.now());
    const id = Number(info.lastInsertRowid);
    const code = issuePairCode(id);
    const patient = db.prepare('SELECT * FROM patients WHERE id = ?').get(id);
    return ok({ patient: publicPatient(patient), pairCode: formatPairCode(code), pairCodeExpiresAt: patient.pair_code_expires }, 201);
  });

  route('GET', '/api/patients', 'psy', ({ psy }) => {
    const patients = db.prepare('SELECT * FROM patients WHERE psychologist_id = ? ORDER BY created_at DESC').all(psy.id);
    const since = Date.now() - 7 * DAY;
    const sums = db
      .prepare(
        `SELECT patient_id, type, SUM(count) AS c FROM events
         WHERE ts >= ? AND patient_id IN (SELECT id FROM patients WHERE psychologist_id = ?)
         GROUP BY patient_id, type`
      )
      .all(since, psy.id);
    const lastRows = db
      .prepare('SELECT patient_id, MAX(ts) AS ts FROM events WHERE patient_id IN (SELECT id FROM patients WHERE psychologist_id = ?) GROUP BY patient_id')
      .all(psy.id);
    const lastEventBy = new Map(lastRows.map((r) => [r.patient_id, r.ts]));
    const byPatient = new Map();
    for (const s of sums) {
      const t = byPatient.get(s.patient_id) ?? { site_blocked: 0, image_blocked: 0, search_blocked: 0 };
      t[s.type] = s.c;
      byPatient.set(s.patient_id, t);
    }
    return ok({
      patients: patients.map((p) => ({
        ...publicPatient(p),
        lastEventAt: lastEventBy.get(p.id) ?? null,
        last7days: byPatient.get(p.id) ?? { site_blocked: 0, image_blocked: 0, search_blocked: 0 },
      })),
    });
  });

  route('GET', '/api/patients/:id', 'psy', ({ psy, params }) => {
    const patient = ownedPatient(psy.id, params.id);
    const consents = db.prepare('SELECT action, at FROM consent_log WHERE patient_id = ? ORDER BY at DESC').all(patient.id);
    return ok({ patient: publicPatient(patient), consents });
  });

  // Gera um novo código (paciente ainda não vinculado ou que encerrou o vínculo).
  route('POST', '/api/patients/:id/pair-code', 'psy', ({ psy, params }) => {
    const patient = ownedPatient(psy.id, params.id);
    if (patient.status === 'active') throw new HttpError(409, 'Este paciente já está vinculado.');
    db.prepare("UPDATE patients SET status = 'invited' WHERE id = ?").run(patient.id);
    const code = issuePairCode(patient.id);
    const updated = db.prepare('SELECT * FROM patients WHERE id = ?').get(patient.id);
    return ok({ patient: publicPatient(updated), pairCode: formatPairCode(code), pairCodeExpiresAt: updated.pair_code_expires });
  });

  // Apaga o paciente e todos os dados dele (direito de eliminação da LGPD).
  route('DELETE', '/api/patients/:id', 'psy', ({ psy, params }) => {
    const patient = ownedPatient(psy.id, params.id);
    db.prepare('DELETE FROM patients WHERE id = ?').run(patient.id);
    return undefined;
  });

  route('GET', '/api/patients/:id/events', 'psy', ({ psy, params, url }) => {
    const patient = ownedPatient(psy.id, params.id);
    const limit = Math.min(Math.max(parseInt(url.searchParams.get('limit') ?? '100', 10) || 100, 1), 500);
    const before = Number(url.searchParams.get('before')) || Date.now() + 1;
    const events = db
      .prepare('SELECT ts, type, domain, count FROM events WHERE patient_id = ? AND ts < ? ORDER BY ts DESC LIMIT ?')
      .all(patient.id, before, limit);
    return ok({ events });
  });

  route('GET', '/api/patients/:id/report', 'psy', ({ psy, params, url }) => {
    const patient = ownedPatient(psy.id, params.id);
    const tz = url.searchParams.get('tz') || cfg.defaultTz;
    if (!isValidTz(tz)) throw new HttpError(400, 'Fuso horário inválido.');
    const to = url.searchParams.get('to') || todayKey(tz);
    const from = url.searchParams.get('from') || addDays(to, -29);
    if (!isValidDay(from) || !isValidDay(to)) throw new HttpError(400, 'Datas devem estar no formato AAAA-MM-DD.');
    if (from > to) throw new HttpError(400, 'A data inicial é depois da final.');
    const n = daysBetween(from, to) + 1;
    if (n > 366) throw new HttpError(400, 'O período máximo é de 366 dias.');

    const prevTo = addDays(from, -1);
    const prevFrom = addDays(prevTo, -(n - 1));
    // Margem de 1 dia para cada lado; o filtro exato por dia (no fuso pedido) é feito no relatório.
    const minTs = Date.parse(prevFrom + 'T00:00:00Z') - DAY;
    const maxTs = Date.parse(to + 'T00:00:00Z') + 2 * DAY;
    const rows = db.prepare('SELECT ts, type, domain, count FROM events WHERE patient_id = ? AND ts >= ? AND ts < ?').all(patient.id, minTs, maxTs);
    const last = db
      .prepare("SELECT MAX(ts) AS ts FROM events WHERE patient_id = ? AND type IN ('site_blocked', 'search_blocked')")
      .get(patient.id);
    const lastEvent = db
      .prepare('SELECT ts, type, domain FROM events WHERE patient_id = ? ORDER BY ts DESC LIMIT 1')
      .get(patient.id);
    return ok(buildReport({ patient: publicPatient(patient), rows, from, to, prevFrom, prevTo, tz, lastIntentionalTs: last?.ts ?? null, lastEvent: lastEvent ?? null }));
  });

  /* =====================  EXTENSÃO (PACIENTE)  ===================== */

  route('POST', '/api/pair', null, ({ body, ip }) => {
    if (limiter.blocked(`pair:${ip}`, 10)) throw new HttpError(429, 'Muitas tentativas. Tente de novo em alguns minutos.');
    const fail = (msg) => {
      limiter.hit(`pair:${ip}`, 10, 15 * 60_000);
      throw new HttpError(400, msg);
    };
    if (body.consent !== true) throw new HttpError(400, 'É preciso aceitar o compartilhamento de dados com o seu psicólogo.');
    const code = normalizePairCode(body.code);
    if (code.length !== 8) return fail('Código inválido ou expirado.');
    const patient = db
      .prepare("SELECT * FROM patients WHERE pair_code_hash = ? AND pair_code_expires > ? AND status = 'invited'")
      .get(hashToken(code), Date.now());
    if (!patient) return fail('Código inválido ou expirado.');

    const deviceName = typeof body.deviceName === 'string' ? body.deviceName.trim().slice(0, 80) : null;
    const token = newDeviceToken();
    const now = Date.now();
    tx(db, () => {
      db.prepare(
        "UPDATE patients SET status = 'active', consent_at = ?, revoked_at = NULL, pair_code_hash = NULL, pair_code_expires = NULL, last_seen_at = ? WHERE id = ?"
      ).run(now, now, patient.id);
      db.prepare('INSERT INTO devices (patient_id, token_hash, name, created_at) VALUES (?, ?, ?, ?)').run(patient.id, hashToken(token), deviceName, now);
      db.prepare("INSERT INTO consent_log (patient_id, action, at, ip) VALUES (?, 'granted', ?, ?)").run(patient.id, now, ip);
    });
    const psy = db.prepare('SELECT name, clinic FROM psychologists WHERE id = ?').get(patient.psychologist_id);
    return ok({ deviceToken: token, patient: { displayName: patient.display_name }, psychologist: { name: psy.name, clinic: psy.clinic ?? null } });
  });

  route('GET', '/api/device/me', 'device', ({ device }) => {
    const psy = db.prepare('SELECT name, clinic FROM psychologists WHERE id = ?').get(device.psychologist_id);
    return ok({ linked: true, patient: { displayName: device.display_name }, psychologist: { name: psy.name, clinic: psy.clinic ?? null }, consentAt: device.consent_at });
  });

  route('POST', '/api/heartbeat', 'device', ({ device }) => {
    db.prepare('UPDATE patients SET last_seen_at = ? WHERE id = ?').run(Date.now(), device.patient_id);
    return ok({ ok: true });
  });

  route('POST', '/api/events', 'device', ({ device, body }) => {
    if (!Array.isArray(body.events) || body.events.length === 0 || body.events.length > 500)
      throw new HttpError(400, 'Envie entre 1 e 500 eventos.');
    const now = Date.now();
    const insert = db.prepare(
      `INSERT INTO events (patient_id, device_id, ts, type, domain, count) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (device_id, ts, type, domain) DO UPDATE SET count = MAX(count, excluded.count)`
    );
    let accepted = 0;
    let rejected = 0;
    tx(db, () => {
      for (const e of body.events) {
        const valid =
          e && Number.isInteger(e.t) && e.t > now - 35 * DAY && e.t < now + 5 * 60_000 &&
          EVENT_TYPES.has(e.type) &&
          typeof e.domain === 'string' && DOMAIN_RE.test(e.domain.toLowerCase()) &&
          Number.isInteger(e.count ?? 1) && (e.count ?? 1) >= 1 && (e.count ?? 1) <= 10000;
        if (!valid) { rejected++; continue; }
        insert.run(device.patient_id, device.device_id, e.t, e.type, e.domain.toLowerCase(), e.count ?? 1);
        accepted++;
      }
      db.prepare('UPDATE patients SET last_seen_at = ? WHERE id = ?').run(now, device.patient_id);
    });
    return ok({ accepted, rejected });
  });

  // O próprio paciente encerra o vínculo (revoga o consentimento).
  route('POST', '/api/unlink', 'device', ({ device, ip }) => {
    const now = Date.now();
    tx(db, () => {
      db.prepare("UPDATE patients SET status = 'revoked', revoked_at = ? WHERE id = ?").run(now, device.patient_id);
      db.prepare('UPDATE devices SET revoked_at = ? WHERE patient_id = ? AND revoked_at IS NULL').run(now, device.patient_id);
      db.prepare("INSERT INTO consent_log (patient_id, action, at, ip) VALUES (?, 'revoked', ?, ?)").run(device.patient_id, now, ip);
    });
    return ok({ ok: true });
  });

  route('GET', '/health', null, () => ok({ ok: true }));

  /* ---------- Servidor ---------- */
  const server = createServer(async (req, res) => {
    const started = Date.now();
    let url;
    let status = 500;
    try {
      setSecurityHeaders(res);
      applyCors(req, res, cfg.corsOrigins);
      if (req.method === 'OPTIONS') {
        status = 204;
        res.writeHead(204);
        return res.end();
      }
      url = new URL(req.url, 'http://localhost');
      if (req.method === 'GET' && !url.pathname.startsWith('/api/') && url.pathname !== '/health') {
        status = 200;
        return await serveDashboard(req, res, url.pathname);
      }
      let matched = null;
      for (const r of routes) {
        if (r.method !== req.method) continue;
        const m = r.re.exec(url.pathname);
        if (m) {
          const params = {};
          r.keys.forEach((k, i) => (params[k] = decodeURIComponent(m[i + 1])));
          matched = { r, params };
          break;
        }
      }
      if (!matched) throw new HttpError(404, 'Rota não encontrada.');

      const ctx = { req, res, url, params: matched.params, ip: clientIp(req, cfg.trustProxy) };
      if (matched.r.auth === 'psy') ctx.psy = authPsychologist(req);
      if (matched.r.auth === 'device') ctx.device = authDevice(req);
      ctx.body = req.method === 'POST' ? await readJson(req) : {};

      const result = await matched.r.handler(ctx);
      if (result === undefined) {
        status = 204;
        res.writeHead(204);
        res.end();
      } else {
        status = result.status;
        sendJson(res, result.status, result.body);
      }
    } catch (e) {
      if (e instanceof HttpError) {
        status = e.status;
        sendJson(res, e.status, { error: e.message, ...(e.code ? { code: e.code } : {}) });
      } else {
        console.error('Erro inesperado:', e);
        status = 500;
        if (!res.headersSent) sendJson(res, 500, { error: 'Erro interno do servidor.' });
      }
    } finally {
      if (!cfg.silent) console.log(`${req.method} ${url?.pathname ?? req.url} ${status} ${Date.now() - started}ms`);
    }
  });

  return {
    server,
    db,
    cfg,
    listen: (port = cfg.port, host = cfg.host) =>
      new Promise((resolve) => server.listen(port, host, () => resolve(server.address().port))),
    close: () =>
      new Promise((resolve) => {
        limiter.close();
        server.close(() => {
          db.close();
          resolve();
        });
        server.closeAllConnections?.();
      }),
  };
}
