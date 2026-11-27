import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export function loadConfig(overrides = {}) {
  const env = process.env;
  const dbPath = overrides.dbPath ?? env.DB_PATH ?? 'data/nao_clique.db';

  let secret = overrides.secret ?? env.AUTH_SECRET;
  if (!secret) {
    if (env.NODE_ENV === 'production') throw new Error('Defina AUTH_SECRET em produção.');
    if (dbPath === ':memory:') {
      secret = randomBytes(32).toString('hex');
    } else {
      // Desenvolvimento: gera um segredo e guarda ao lado do banco, para os logins sobreviverem a reinícios.
      const dir = dirname(dbPath);
      mkdirSync(dir, { recursive: true });
      const file = join(dir, 'auth-secret.txt');
      if (existsSync(file)) secret = readFileSync(file, 'utf8').trim();
      else {
        secret = randomBytes(32).toString('hex');
        writeFileSync(file, secret, { mode: 0o600 });
      }
    }
  }

  return {
    port: Number(overrides.port ?? env.PORT ?? 3000),
    host: overrides.host ?? env.HOST ?? '127.0.0.1',
    dbPath,
    secret,
    corsOrigins:
      overrides.corsOrigins ??
      (env.CORS_ORIGINS ?? 'http://localhost:5173,http://127.0.0.1:5173').split(',').map((s) => s.trim()).filter(Boolean),
    allowRegistration: overrides.allowRegistration ?? env.ALLOW_REGISTRATION !== 'false',
    trustProxy: overrides.trustProxy ?? env.TRUST_PROXY === 'true',
    silent: overrides.silent ?? false,
    defaultTz: overrides.defaultTz ?? env.DEFAULT_TZ ?? 'America/Sao_Paulo',
    tokenTtlSec: 12 * 3600,
    pairCodeTtlMs: 7 * 86400000,
    offlineAlertMs: 24 * 3600000,
  };
}
