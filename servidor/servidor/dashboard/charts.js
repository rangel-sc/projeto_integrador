// Gráficos de barras em SVG, sem biblioteca.
const NS = 'http://www.w3.org/2000/svg';

function s(tag, attrs = {}, ...children) {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  for (const c of children) el.append(c);
  return el;
}

// Passo "redondo" para a escala (1, 2, 5, 10, 20, 50...).
function niceStep(x) {
  const pow = 10 ** Math.floor(Math.log10(x));
  const n = x / pow;
  const m = n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10;
  return Math.max(1, m * pow);
}

/**
 * Barras empilhadas.
 * series: [{ className, values: [] }] (de baixo para cima); tooltips: um texto por barra.
 */
export function barChart({ labels, series, tooltips, title, labelEvery = 1, width = 720, height = 220 }) {
  const m = { l: 38, r: 8, t: 10, b: 24 };
  const pw = width - m.l - m.r;
  const ph = height - m.t - m.b;
  const n = labels.length;
  const totals = labels.map((_, i) => series.reduce((sum, sr) => sum + sr.values[i], 0));
  const maxTotal = Math.max(1, ...totals);
  const step = niceStep(maxTotal / 4);
  const top = Math.ceil(maxTotal / step) * step;
  const y = (v) => m.t + ph - (v / top) * ph;

  const svg = s('svg', { viewBox: `0 0 ${width} ${height}`, class: 'chart', role: 'img', 'aria-label': title });

  for (let v = 0; v <= top; v += step) {
    svg.append(s('line', { class: 'grid', x1: m.l, x2: width - m.r, y1: y(v), y2: y(v) }));
    svg.append(s('text', { x: m.l - 6, y: y(v) + 4, 'text-anchor': 'end' }, String(v)));
  }

  const slot = pw / n;
  const bw = Math.max(2, slot * 0.68);
  labels.forEach((label, i) => {
    const x = m.l + slot * i + (slot - bw) / 2;
    let acc = 0;
    for (const sr of series) {
      const v = sr.values[i];
      if (!v) continue;
      const yTop = y(acc + v);
      svg.append(s('rect', { class: sr.className, x, y: yTop, width: bw, height: y(acc) - yTop }));
      acc += v;
    }
    // Área transparente por cima de cada coluna: dá o tooltip nativo, mesmo para barras pequenas.
    svg.append(s('rect', { class: 'hit', x: m.l + slot * i, y: m.t, width: slot, height: ph }, s('title', {}, tooltips[i])));
    if (i % labelEvery === 0) {
      svg.append(s('text', { x: m.l + slot * i + slot / 2, y: height - 7, 'text-anchor': 'middle' }, label));
    }
  });
  return svg;
}
/**
 * Gráfico de linhas.
 * series: [{ className, values: [] }]; tooltips: um texto por ponto.
 */
export function lineChart({ labels, values, tooltips, title, labelEvery = 1, width = 720, height = 220 }) {
  const m = { l: 38, r: 8, t: 10, b: 24 };
  const pw = width - m.l - m.r;
  const ph = height - m.t - m.b;
  const n = labels.length;
  const maxVal = Math.max(1, ...values);
  const step = niceStep(maxVal / 4);
  const top = Math.ceil(maxVal / step) * step;
  const y = (v) => m.t + ph - (v / top) * ph;
  const slot = pw / n;
  const x = (i) => m.l + slot * i + slot / 2;

  const svg = s('svg', { viewBox: `0 0 ${width} ${height}`, class: 'chart', role: 'img', 'aria-label': title });

  for (let v = 0; v <= top; v += step) {
    svg.append(s('line', { class: 'grid', x1: m.l, x2: width - m.r, y1: y(v), y2: y(v) }));
    svg.append(s('text', { x: m.l - 6, y: y(v) + 4, 'text-anchor': 'end' }, String(v)));
  }

  if (n > 1) {
    svg.append(s('polyline', {
      class: 's-line', fill: 'none', stroke: '#4f94f6', 'stroke-width': 2, 'stroke-linejoin': 'round',
      points: values.map((v, i) => `${x(i)},${y(v)}`).join(' '),
    }));
  }
  values.forEach((v, i) => {
    svg.append(s('circle', { class: 's-dot', cx: x(i), cy: y(v), r: 3, fill: '#4f94f6' }));
    svg.append(s('rect', { class: 'hit', x: m.l + slot * i, y: m.t, width: slot, height: ph },
      s('title', {}, tooltips?.[i] ?? `${labels[i]}: ${v}`)));
    if (i % labelEvery === 0) {
      svg.append(s('text', { x: x(i), y: height - 7, 'text-anchor': 'middle' }, labels[i]));
    }
  });
  return svg;
}