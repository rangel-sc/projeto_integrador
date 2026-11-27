const DAY = 86400000;
const TYPES = ['site_blocked', 'image_blocked', 'search_blocked'];

export function isValidDay(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(s + 'T00:00:00Z');
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

export function isValidTz(tz) {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export function addDays(day, n) {
  const d = new Date(day + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export const daysBetween = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / DAY);

const dayFormatter = (tz) => new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' });
export const todayKey = (tz, now = Date.now()) => dayFormatter(tz).format(now);

const emptyTotals = () => ({ site_blocked: 0, image_blocked: 0, search_blocked: 0 });
const withSums = (t) => ({ ...t, intentional: t.site_blocked + t.search_blocked, all: t.site_blocked + t.image_blocked + t.search_blocked });

/**
 * Monta o relatório do paciente.
 * "intentional" = tentativas de abrir site + pesquisas bloqueadas (ação do paciente).
 * Imagens bloqueadas são passivas (apareceram numa página), então ficam separadas.
 */
export function buildReport({ patient, rows, from, to, prevFrom, prevTo, tz, lastIntentionalTs, lastEvent = null, now = Date.now() }) {
  const dayF = dayFormatter(tz);
  const hourF = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', hourCycle: 'h23' });

  const byDay = new Map();
  for (let d = from; d <= to; d = addDays(d, 1)) byDay.set(d, { date: d, ...emptyTotals() });

  const totals = emptyTotals();
  const previous = emptyTotals();
  const byHour = Array(24).fill(0);
  const byHourIntentional = Array(24).fill(0); // só sites + pesquisas (ação do paciente)
  const domains = new Map();

  for (const r of rows) {
    if (!TYPES.includes(r.type)) continue;
    const day = dayF.format(r.ts);
    if (day >= from && day <= to) {
      totals[r.type] += r.count;
      byDay.get(day)[r.type] += r.count;
      const hour = parseInt(hourF.format(r.ts), 10) % 24;
      byHour[hour] += r.count;
      if (r.type !== 'image_blocked') byHourIntentional[hour] += r.count;
      const entry = domains.get(r.domain) ?? { domain: r.domain, total: 0, ...emptyTotals() };
      entry.total += r.count;
      entry[r.type] += r.count;
      domains.set(r.domain, entry);
    } else if (day >= prevFrom && day <= prevTo) {
      previous[r.type] += r.count;
    }
  }

  // Dias seguidos sem tentativa intencional (site ou pesquisa). Sem nenhuma, conta desde o consentimento.
  const refTs = lastIntentionalTs ?? patient.consentAt ?? null;
  const cleanStreak = refTs
    ? { days: Math.max(0, daysBetween(dayF.format(refTs), todayKey(tz, now))), since: dayF.format(refTs), basedOn: lastIntentionalTs ? 'ultima_tentativa' : 'consentimento' }
    : null;

  return {
    patient,
    range: { from, to, tz, days: byDay.size },
    totals: withSums(totals),
    previous: { from: prevFrom, to: prevTo, totals: withSums(previous) },
    byDay: [...byDay.values()],
    byHour,
    byHourIntentional,
    distinctDomains: domains.size,
    daysWithRecords: [...byDay.values()].filter((d) => d.site_blocked + d.image_blocked + d.search_blocked > 0).length,
    lastEvent,
    topDomains: [...domains.values()].sort((a, b) => b.total - a.total).slice(0, 10),
    cleanStreak,
  };
}
