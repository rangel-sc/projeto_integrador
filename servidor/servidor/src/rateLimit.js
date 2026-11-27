// Limitador simples em memória (suficiente para uma instância só).
export class RateLimiter {
  constructor() {
    this.hits = new Map();
    this.timer = setInterval(() => {
      const now = Date.now();
      for (const [key, v] of this.hits) if (v.resetAt <= now) this.hits.delete(key);
    }, 60_000);
    this.timer.unref();
  }
  /** Registra uma tentativa. Retorna false se passou do limite. */
  hit(key, max, windowMs) {
    const now = Date.now();
    let entry = this.hits.get(key);
    if (!entry || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + windowMs };
      this.hits.set(key, entry);
    }
    entry.count += 1;
    return entry.count <= max;
  }
  /** Só consulta, sem contar. */
  blocked(key, max) {
    const entry = this.hits.get(key);
    return !!entry && entry.resetAt > Date.now() && entry.count >= max;
  }
  reset(key) {
    this.hits.delete(key);
  }
  close() {
    clearInterval(this.timer);
  }
}
