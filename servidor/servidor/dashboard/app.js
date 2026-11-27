import { barChart, lineChart } from './charts.js';

const TZ = Intl.DateTimeFormat().resolvedOptions().timeZone || 'America/Sao_Paulo';
const view = document.getElementById('view');
let renderId = 0;

/* ---------- utilidades ---------- */
// Cria elementos sem usar innerHTML: todo texto entra como texto, nunca como HTML.
function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, v);
  }
  for (const c of children.flat(Infinity)) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

const dayFmt = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });
const dateTimeFmt = new Intl.DateTimeFormat('pt-BR', { timeZone: TZ, dateStyle: 'short', timeStyle: 'short' });
const todayKey = () => dayFmt.format(new Date());
const addDays = (day, n) => {
  const d = new Date(day + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const fmtDay = (day) => day.split('-').reverse().join('/');
const fmtShort = (day) => `${day.slice(8)}/${day.slice(5, 7)}`;
const fmtDateTime = (ts) => dateTimeFmt.format(ts);
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

function relTime(ts) {
  if (!ts) return 'nunca';
  const min = Math.round((Date.now() - ts) / 60000);
  if (min < 1) return 'agora';
  if (min < 60) return `há ${min} min`;
  const hours = Math.round(min / 60);
  if (hours < 24) return `há ${hours} h`;
  return `há ${plural(Math.round(hours / 24), 'dia', 'dias')}`;
}

/* ---------- sessão e API ---------- */
let session = null;
try { session = JSON.parse(sessionStorage.getItem('session') || 'null'); } catch { /* ignora */ }
function setSession(s) {
  session = s;
  if (s) sessionStorage.setItem('session', JSON.stringify(s));
  else sessionStorage.removeItem('session');
}

class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function api(method, path, body) {
  let res;
  try {
    res = await fetch(path, {
      method,
      headers: { 'Content-Type': 'application/json', ...(session ? { Authorization: `Bearer ${session.token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, 'Não foi possível conectar ao servidor.');
  }
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { /* sem corpo */ }
  if (res.status === 401 && session && !path.startsWith('/api/auth/')) {
    setSession(null);
    location.hash = '#/login';
    throw new ApiError(401, 'Sua sessão expirou. Entre novamente.');
  }
  if (!res.ok) throw new ApiError(res.status, data?.error ?? 'Erro inesperado.');
  return data;
}

/* ---------- janelas (modal) ---------- */
function openModal(onClose) {
  const dlg = h('dialog');
  dlg.set = (...nodes) =>
    dlg.replaceChildren(...nodes, h('div', { class: 'actions' }, h('button', { type: 'button', onclick: () => dlg.close() }, 'Fechar')));
  dlg.addEventListener('close', () => {
    dlg.remove();
    onClose?.();
  });
  document.body.append(dlg);
  dlg.showModal();
  return dlg;
}

function codePanel({ patient, pairCode, pairCodeExpiresAt }) {
  const copy = h('button', {
    type: 'button',
    onclick: async () => {
      try {
        await navigator.clipboard.writeText(pairCode);
        copy.textContent = 'Copiado!';
      } catch {
        copy.textContent = 'Selecione o código e copie';
      }
    },
  }, 'Copiar código');
  return h('div', {},
    h('h2', {}, `Código de vínculo de ${patient.displayName}`),
    h('div', { class: 'code' }, pairCode),
    h('div', { class: 'actions' }, copy),
    h('p', { class: 'small muted' }, `Vale até ${fmtDateTime(pairCodeExpiresAt)} e só funciona uma vez.`),
    h('ol', { class: 'steps' },
      h('li', {}, 'No Chrome do paciente, instale a extensão Não Clique.'),
      h('li', {}, 'Clique no ícone da extensão.'),
      h('li', {}, 'Digite o código, aceite o compartilhamento e clique em “Vincular”.')),
    h('p', { class: 'small muted' }, 'Este código aparece só agora. Se perder, gere outro na página do paciente.'));
}

function openNewPatientModal(onClose) {
  const dlg = openModal(onClose);
  const err = h('div', { class: 'error', role: 'alert' });
  const name = h('input', { type: 'text', required: true, maxlength: 80, placeholder: 'Nome ou apelido' });
  const submit = h('button', { class: 'primary', type: 'submit' }, 'Criar e gerar código');
  const form = h('form', {
    onsubmit: async (e) => {
      e.preventDefault();
      err.textContent = '';
      submit.disabled = true;
      try {
        dlg.set(codePanel(await api('POST', '/api/patients', { displayName: name.value })));
      } catch (ex) {
        err.textContent = ex.message;
        submit.disabled = false;
      }
    },
  },
  h('h2', {}, 'Novo paciente'),
  h('label', {}, 'Nome do paciente'),
  name,
  h('div', { class: 'hint' }, 'Pode ser um apelido ou as iniciais. Esse nome só aparece para você.'),
  err,
  h('div', { class: 'actions' }, submit));
  dlg.set(form);
  name.focus();
}

/* ---------- login e cadastro ---------- */
function renderAuth() {
  renderId++;
  let mode = 'login';
  const card = h('div', { class: 'card auth' });

  const draw = () => {
    const err = h('div', { class: 'error', role: 'alert' });
    const name = h('input', { type: 'text', required: true, maxlength: 100, autocomplete: 'name' });
    const clinic = h('input', { type: 'text', maxlength: 150, autocomplete: 'organization' });
    const email = h('input', { type: 'email', required: true, autocomplete: 'username' });
    const password = h('input', {
      type: 'password', required: true,
      autocomplete: mode === 'login' ? 'current-password' : 'new-password',
      minlength: mode === 'register' ? 10 : null,
    });
    const submit = h('button', { class: 'primary', type: 'submit' }, mode === 'login' ? 'Entrar' : 'Criar conta');
    const form = h('form', {
      onsubmit: async (e) => {
        e.preventDefault();
        err.textContent = '';
        submit.disabled = true;
        try {
          const data = mode === 'login'
            ? await api('POST', '/api/auth/login', { email: email.value, password: password.value })
            : await api('POST', '/api/auth/register', { name: name.value, clinic: clinic.value || undefined, email: email.value, password: password.value });
          setSession({ token: data.token, psychologist: data.psychologist });
          location.hash = '#/patients';
          route();
        } catch (ex) {
          err.textContent = ex.message;
          submit.disabled = false;
        }
      },
    },
    mode === 'register' && [h('label', {}, 'Nome'), name, h('label', {}, 'Clínica (opcional)'), clinic],
    h('label', {}, 'E-mail'), email,
    h('label', {}, 'Senha'), password,
    mode === 'register' && h('div', { class: 'hint' }, 'Mínimo de 10 caracteres.'),
    err, submit);

    const tab = (m, label) => h('button', { type: 'button', class: mode === m ? 'active' : null, onclick: () => { mode = m; draw(); } }, label);
    card.replaceChildren(
      h('img', { src: 'assets/logo.svg', alt: 'Não Clique', class: 'auth-logo' }),
      h('p', { class: 'muted' }, 'Painel do psicólogo'),
      h('div', { class: 'tabs' }, tab('login', 'Entrar'), tab('register', 'Criar conta')),
      form);
  };
  draw();
  view.replaceChildren(card);
}

/* ---------- formatação específica das telas ---------- */
const MONTHS = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
const WEEKDAYS = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
const DAY_MS = 86400000;
const timeFmt = new Intl.DateTimeFormat('pt-BR', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const fmtDM = (day) => `${day.slice(8)} ${MONTHS[Number(day.slice(5, 7)) - 1]}`;
const fmtDMY = (day) => `${fmtDM(day)} ${day.slice(0, 4)}`;
const fmtDMHM = (ts) => `${fmtDM(dayFmt.format(ts))} · ${timeFmt.format(ts)}`;
const fmtRange = (from, to) =>
  from.slice(0, 7) === to.slice(0, 7) ? `${from.slice(8)}–${fmtDMY(to)}` : `${fmtDM(from)} – ${fmtDMY(to)}`;
const weekday = (day) => WEEKDAYS[new Date(day + 'T12:00:00Z').getUTCDay()];
const tzLabel = () => (TZ === 'America/Sao_Paulo' ? 'Brasília (UTC−3)' : TZ);
const patientCode = (p) => `NC-${String(p.id).padStart(3, '0')}`; // provisório até o servidor guardar o código (passo 4)
const sinceOf = (p) => fmtDM(dayFmt.format(p.consentAt ?? p.createdAt));

/* ---------- lista de pacientes ---------- */
// Extensão "sincronizada" = sinal nas últimas 24 h; passou disso = "irregular" (mostra os dias).
function extensionState(p) {
  if (p.status === 'invited') return { text: 'Aguardando vínculo', cls: 't-warn', regular: null };
  if (p.status === 'revoked') return { text: 'Vínculo encerrado', cls: 't-muted', regular: null };
  const idle = p.lastSeenAt ? Date.now() - p.lastSeenAt : Infinity;
  if (idle <= DAY_MS) return { text: 'Sincronizada', cls: 't-ok', regular: true };
  const days = Number.isFinite(idle) ? Math.max(1, Math.floor(idle / DAY_MS)) : null;
  return { text: days ? `Irregular · ${days} ${days === 1 ? 'dia' : 'dias'}` : 'Irregular · sem sinal', cls: 't-warn', regular: false };
}
const consentState = (p) =>
  p.status === 'active' ? { text: 'Registrado', cls: 't-ok' }
    : p.status === 'revoked' ? { text: 'Encerrado', cls: 't-muted' }
      : { text: 'Pendente', cls: 't-warn' };
const blocks7 = (p) => p.last7days.site_blocked + p.last7days.search_blocked + p.last7days.image_blocked;

const kpi = (label, value, hint) =>
  h('div', { class: 'stat' }, h('div', { class: 'label' }, label), h('div', { class: 'value' }, value), hint && h('div', { class: 'small muted' }, hint));

async function renderPatients() {
  const my = ++renderId;
  view.replaceChildren(h('p', { class: 'muted' }, 'Carregando...'));
  const { patients } = await api('GET', '/api/patients');
  if (my !== renderId) return;

  const to = todayKey();
  const active = patients.filter((p) => p.status === 'active');
  const regular = active.filter((p) => extensionState(p).regular === true).length;
  const irregular = active.length - regular;
  const totalBlocks = patients.reduce((n, p) => n + blocks7(p), 0);
  const withRecords = patients.filter((p) => blocks7(p) > 0).length;
  const pending = patients.filter((p) => p.status === 'invited').length;

  const newBtn = h('button', { class: 'primary', type: 'button', onclick: () => openNewPatientModal(() => renderPatients()) }, '+ Cadastrar paciente');

  const tbody = h('tbody');
  const search = h('input', { type: 'search', placeholder: 'Buscar por código ou identificação', 'aria-label': 'Buscar paciente', class: 'search' });
  const draw = () => {
    const q = search.value.trim().toLowerCase();
    const list = patients.filter((p) => !q || p.displayName.toLowerCase().includes(q) || patientCode(p).toLowerCase().includes(q));
    if (!list.length) {
      tbody.replaceChildren(h('tr', {}, h('td', { colspan: 6, class: 'empty' }, patients.length ? 'Nenhum paciente encontrado.' : 'Você ainda não tem pacientes. Clique em “+ Cadastrar paciente”.')));
      return;
    }
    tbody.replaceChildren(...list.map((p) => {
      const c = consentState(p);
      const e = extensionState(p);
      return h('tr', {},
        h('td', {}, h('div', { class: 'strong' }, p.displayName), h('div', { class: 'small muted' }, `${patientCode(p)} · Desde ${sinceOf(p)}`)),
        h('td', { class: c.cls }, c.text),
        h('td', { class: e.cls }, e.text),
        h('td', {}, p.status === 'invited' ? '—' : blocks7(p)),
        h('td', {}, p.lastEventAt ? fmtDMHM(p.lastEventAt) : 'Sem registros'),
        h('td', { class: 'act' }, p.status === 'invited'
          ? h('a', { class: 'arrow', href: `#/patients/${p.id}` }, 'Ver vínculo →')
          : h('a', { class: 'btn', href: `#/patients/${p.id}` }, 'Ver paciente')));
    }));
  };
  search.addEventListener('input', draw);
  draw();

  view.replaceChildren(
    h('div', { class: 'page-head' },
      h('div', {}, h('h1', {}, 'Seus pacientes'), h('p', {}, 'Acompanhe registros da extensão com contexto, consentimento e privacidade.')),
      newBtn),
    h('div', { class: 'overview-line' },
      h('span', { class: 'eyebrow' }, 'Visão geral do acompanhamento'),
      h('span', { class: 'small muted' }, `${fmtRange(addDays(to, -6), to)} · Horário de ${tzLabel()}`)),
    h('div', { class: 'stats' },
      kpi('Pacientes cadastrados', patients.length, 'Identificação por código'),
      kpi('Extensões vinculadas', active.length, `${regular} ${regular === 1 ? 'regular' : 'regulares'} · ${irregular} ${irregular === 1 ? 'irregular' : 'irregulares'}`),
      kpi('Tentativas bloqueadas', totalBlocks, `${withRecords} ${withRecords === 1 ? 'paciente' : 'pacientes'} com registros`),
      kpi('Vínculo pendente', pending, pending ? 'Convite ainda não concluído' : 'Nenhum convite em aberto')),
    h('div', { class: 'card' },
      h('div', { class: 'card-head' }, h('h2', {}, 'Pacientes em acompanhamento'), search),
      h('div', { class: 'table-wrap' }, h('table', {},
        h('thead', {}, h('tr', {}, ['Paciente', 'Consentimento', 'Extensão', 'Bloqueios', 'Último registro', ''].map((t) => h('th', {}, t)))),
        tbody))));
}

/* ---------- acompanhamento individual ---------- */
const presetPeriod = (days) => {
  const to = todayKey();
  return { preset: days, from: addDays(to, -(days - 1)), to };
};
let period = presetPeriod(7); // o período escolhido vale para todas as abas

const EVENT_LABELS = {
  site_blocked: 'Tentou abrir site bloqueado',
  search_blocked: 'Pesquisa bloqueada',
  image_blocked: 'Imagens bloqueadas na página',
};
const TABS = [['overview', 'Visão geral'], ['attempts', 'Tentativas'], ['blocks', 'Bloqueios'], ['report', 'Relatório']];

function openPeriodModal(onApply) {
  const dlg = openModal();
  const today = todayKey();
  const from = h('input', { type: 'date', value: period.from, max: today });
  const to = h('input', { type: 'date', value: period.to, max: today });
  const err = h('div', { class: 'error', role: 'alert' });
  const apply = (p) => { dlg.close(); onApply(p); };
  dlg.set(
    h('h2', {}, 'Período'),
    h('div', { class: 'actions left' }, ...[7, 30, 90].map((n) => h('button', { type: 'button', class: period.preset === n ? 'active' : null, onclick: () => apply(presetPeriod(n)) }, `${n} dias`))),
    h('label', {}, 'Ou escolha as datas'),
    h('div', { class: 'inline-form' }, from, h('span', {}, 'até'), to,
      h('button', { type: 'button', class: 'primary', onclick: () => {
        if (!from.value || !to.value || from.value > to.value) { err.textContent = 'Confira as datas.'; return; }
        apply({ preset: null, from: from.value, to: to.value });
      } }, 'Aplicar')),
    err);
}

function statusStrip(p) {
  if (p.status === 'invited') {
    return h('div', { class: 'banner warn' }, 'Aguardando consentimento e vínculo. Nenhum registro deste paciente está disponível no painel.');
  }
  if (p.status === 'revoked') {
    return h('div', { class: 'banner warn' }, `Vínculo encerrado pelo paciente${p.revokedAt ? ` em ${fmtDMY(dayFmt.format(p.revokedAt))}` : ''}. Os dados abaixo são do período em que o acompanhamento estava ativo.`);
  }
  return h('div', { class: 'banner ok strip' },
    h('strong', {}, 'Extensão vinculada'),
    h('span', {}, `Consentimento registrado · ${p.consentAt ? fmtDMY(dayFmt.format(p.consentAt)) : '—'}`),
    h('span', {}, p.lastSeenAt ? `Sincronizada em ${fmtDMHM(p.lastSeenAt)}` : 'Aguardando a primeira sincronização'));
}

function overviewTab(report) {
  const { totals: t, byDay, byHourIntentional, distinctDomains, daysWithRecords, lastEvent } = report;
  const short = byDay.length <= 7;
  const labels = byDay.map((d) => (short ? weekday(d.date) : fmtShort(d.date)));
  const every = short ? 1 : Math.ceil(byDay.length / 12);

  const attempts = byDay.map((d) => d.site_blocked + d.search_blocked);
  const attemptsChart = barChart({
    title: 'Tentativas bloqueadas por dia', labels, labelEvery: every, width: 480, height: 240,
    series: [{ className: 's-bar', values: attempts }],
    tooltips: byDay.map((d, i) => `${fmtDay(d.date)}: ${plural(attempts[i], 'tentativa', 'tentativas')}`),
  });
  const imagesChart = lineChart({ title: 'Imagens ocultadas por dia', width: 480, height: 240, labels, values: byDay.map((d) => d.image_blocked) });

  // Faixa de 6 h com mais tentativas (0–6, 6–12, 12–18, 18–24).
  const bands = [0, 6, 12, 18].map((s) => ({ s, n: byHourIntentional.slice(s, s + 6).reduce((a, b) => a + b, 0) }));
  const peak = bands.reduce((a, b) => (b.n > a.n ? b : a));

  return [
    h('div', { class: 'stats' },
      kpi('Tentativas de acesso bloqueadas', t.intentional, 'Somente eventos de navegação'),
      kpi('Domínios distintos', distinctDomains, 'Domínios com bloqueios no período'),
      kpi('Dias com registros', `${daysWithRecords} de ${byDay.length}`, 'Coleta disponível no período'),
      kpi('Imagens ocultadas', t.image_blocked, 'Contadas separadamente dos acessos')),
    h('div', { class: 'cols two' },
      h('div', { class: 'card' }, h('h2', {}, 'Tentativas bloqueadas por dia'), h('p', { class: 'small muted' }, `Eventos de navegação bloqueados · total ${t.intentional}`), attemptsChart),
      h('div', { class: 'card' }, h('h2', {}, 'Imagens ocultadas por dia'), h('p', { class: 'small muted' }, `Eventos de ocultação de imagens · total ${t.image_blocked}`), imagesChart)),
    h('div', { class: 'cols two' },
      h('div', { class: 'card' },
        h('h2', {}, peak.n ? `Maior volume entre ${peak.s}h e ${peak.s + 6}h` : 'Maior volume'),
        h('p', { class: 'small muted' }, peak.n ? `${peak.n} das ${t.intentional} tentativas registradas. Fuso: ${tzLabel()}.` : 'Ainda não há tentativas neste período.')),
      h('div', { class: 'card' },
        h('h2', {}, lastEvent ? `Último registro · ${fmtDMHM(lastEvent.ts).replace(' · ', ', ')}` : 'Último registro'),
        h('p', { class: 'small muted' }, lastEvent ? `${lastEvent.domain} · ${EVENT_LABELS[lastEvent.type] ?? lastEvent.type}` : 'Nenhum registro até agora.'))),
  ];
}

function attemptsTab(patientId, firstPage) {
  const tbody = h('tbody');
  const moreBtn = h('button', { type: 'button' }, 'Ver mais');
  let last = null;
  const add = (list) => {
    for (const e of list) {
      tbody.append(h('tr', {}, h('td', {}, fmtDMHM(e.ts)), h('td', {}, e.domain), h('td', {}, EVENT_LABELS[e.type] ?? e.type), h('td', { class: 'num' }, e.count)));
    }
    if (list.length) last = list[list.length - 1].ts;
    moreBtn.hidden = list.length < 50;
  };
  moreBtn.addEventListener('click', async () => {
    moreBtn.disabled = true;
    try { add((await api('GET', `/api/patients/${patientId}/events?limit=50&before=${last}`)).events); }
    catch (ex) { alert(ex.message); }
    moreBtn.disabled = false;
  });
  add(firstPage);
  return [h('div', { class: 'card' },
    h('h2', {}, 'Histórico de tentativas'),
    firstPage.length
      ? h('div', { class: 'table-wrap' }, h('table', {},
        h('thead', {}, h('tr', {}, ['Data e horário', 'Domínio registrado', 'Evento', 'Qtd.'].map((t, i) => h('th', { class: i === 3 ? 'num' : null }, t)))), tbody))
      : h('p', { class: 'muted' }, 'Nenhum evento registrado ainda.'),
    moreBtn)];
}

function blocksTab(patientId, initialBlocks, rerender) {
  let blocks = [...initialBlocks];
  const domainInput = h('input', {
    type: 'text',
    required: true,
    placeholder: 'Ex.: instagram.com ou cole o link completo',
    autocomplete: 'off',
  });
  const reasonInput = h('input', {
    type: 'text',
    maxlength: 160,
    placeholder: 'Motivo ou gatilho clínico (opcional)',
  });
  const err = h('div', { class: 'error', role: 'alert' });
  const submit = h('button', { class: 'primary', type: 'submit' }, '+ Adicionar bloqueio');
  const tbody = h('tbody');
  const listWrap = h('div', {});

  const drawList = () => {
    if (!blocks.length) {
      listWrap.replaceChildren(
        h('p', { class: 'muted empty' }, 'Nenhum domínio personalizado cadastrado. A lista padrão de conteúdo adulto e pesquisas continua ativa.')
      );
      return;
    }
    tbody.replaceChildren(
      ...blocks.map((b) =>
        h('tr', {},
          h('td', {}, h('span', { class: 'strong' }, b.domain)),
          h('td', {}, b.reason || h('span', { class: 'muted' }, '—')),
          h('td', {}, fmtDMHM(b.createdAt)),
          h('td', { class: 'act' },
            h('button', {
              type: 'button',
              class: 'danger small-btn',
              onclick: async () => {
                try {
                  await api('DELETE', `/api/patients/${patientId}/blocks/${b.id}`);
                  blocks = blocks.filter((item) => item.id !== b.id);
                  drawList();
                } catch (ex) {
                  alert(ex.message);
                }
              },
            }, 'Remover')
          )
        )
      )
    );
    listWrap.replaceChildren(
      h('div', { class: 'table-wrap' },
        h('table', {},
          h('thead', {}, h('tr', {}, ['Domínio bloqueado', 'Observação', 'Adicionado em', ''].map((t) => h('th', {}, t)))),
          tbody
        )
      )
    );
  };

  drawList();

  const form = h('form', {
    onsubmit: async (e) => {
      e.preventDefault();
      err.textContent = '';
      submit.disabled = true;
      try {
        const res = await api('POST', `/api/patients/${patientId}/blocks`, {
          domain: domainInput.value,
          reason: reasonInput.value.trim() || undefined,
        });
        blocks.unshift(res.block);
        domainInput.value = '';
        reasonInput.value = '';
        drawList();
      } catch (ex) {
        err.textContent = ex.message;
      } finally {
        submit.disabled = false;
      }
    },
  },
  h('div', { class: 'cols two' },
    h('div', {}, h('label', {}, 'Site ou domínio'), domainInput),
    h('div', {}, h('label', {}, 'Observação clínica (opcional)'), reasonInput)
  ),
  err,
  h('div', { class: 'actions', style: 'margin-top: 12px' }, submit));

  return [
    h('div', { class: 'card' },
      h('h2', {}, 'Cadastrar site para bloqueio'),
      h('p', { class: 'small muted' }, 'Os domínios adicionados aqui são sincronizados automaticamente com a extensão do paciente e bloqueados em conjunto com o filtro padrão de conteúdo adulto.'),
      form
    ),
    h('div', { class: 'card' },
      h('div', { class: 'card-head' },
        h('h2', {}, 'Bloqueios personalizados ativos'),
        h('button', { type: 'button', onclick: rerender }, 'Atualizar')
      ),
      listWrap
    ),
  ];
}

function deltaBadge(curr, prev, invertGood = true) {
  const diff = curr - prev;
  if (diff === 0) return h('div', { class: 'delta flat' }, 'Igual ao período anterior');
  const sign = diff > 0 ? '+' : '';
  const good = invertGood ? diff < 0 : diff > 0;
  return h(
    'div',
    { class: `delta ${good ? 'down' : 'up'}` },
    `${sign}${diff} vs. período anterior (${prev})`
  );
}

function reportTab(p, report) {
  const { range, totals: t, previous: prev, byHourIntentional, topDomains, cleanStreak, daysWithRecords } = report;
  const pt = prev.totals;

  const hourLabels = Array.from({ length: 24 }, (_, i) => `${String(i).padStart(2, '0')}h`);
  const hourChart = barChart({
    title: 'Tentativas intencionais por horário do dia',
    labels: hourLabels,
    labelEvery: 3,
    width: 520,
    height: 220,
    series: [{ className: 's-bar', values: byHourIntentional }],
    tooltips: byHourIntentional.map((v, i) => `${String(i).padStart(2, '0')}h–${String((i + 1) % 24).padStart(2, '0')}h: ${plural(v, 'tentativa', 'tentativas')}`),
  });

  const streakText = cleanStreak
    ? `${plural(cleanStreak.days, 'dia', 'dias')}`
    : '—';
  const streakHint = cleanStreak
    ? (cleanStreak.basedOn === 'ultima_tentativa'
        ? `Desde a última tentativa (${fmtDMY(cleanStreak.since)})`
        : `Desde o consentimento (${fmtDMY(cleanStreak.since)})`)
    : 'Sem data de referência';

  const notesInput = h('textarea', {
    rows: 4,
    placeholder: 'Registre aqui observações clínicas ou pontos para discutir em sessão (incluído apenas na impressão/PDF)...',
  });

  const printBtn = h('button', {
    type: 'button',
    class: 'primary no-print',
    onclick: () => window.print(),
  }, 'Imprimir / Salvar PDF');

  return [
    // Cabeçalho exclusivo para impressão/PDF
    h('div', { class: 'print-only card' },
      h('div', { class: 'page-head', style: 'margin-bottom: 8px' },
        h('div', {},
          h('strong', { style: 'font-size: 1.1rem' }, 'Não Clique · Relatório de Acompanhamento'),
          h('div', { class: 'small muted' }, `Profissional: ${session?.psychologist?.name ?? ''}${session?.psychologist?.clinic ? ` · ${session.psychologist.clinic}` : ''}`)
        ),
        h('div', { class: 'small muted', style: 'text-align: right' },
          h('div', {}, `Emitido em ${fmtDateTime(Date.now())}`),
          h('div', {}, `Fuso: ${tzLabel()}`)
        )
      ),
      h('p', { class: 'small', style: 'margin: 0' },
        `Paciente: ${p.displayName} (${patientCode(p)}) · Período: ${fmtRange(range.from, range.to)} (${plural(range.days, 'dia', 'dias')})`
      )
    ),

    // Cabeçalho da aba no painel
    h('div', { class: 'card' },
      h('div', { class: 'card-head' },
        h('div', {},
          h('h2', { style: 'margin-bottom: 4px' }, 'Síntese clínica do período'),
          h('p', { class: 'small muted', style: 'margin: 0' },
            `${fmtRange(range.from, range.to)} (${plural(range.days, 'dia', 'dias')}) · Comparado com ${fmtRange(prev.from, prev.to)}`
          )
        ),
        printBtn
      ),
      h('div', { class: 'stats', style: 'margin-bottom: 0' },
        h('div', { class: 'stat' },
          h('div', { class: 'label' }, 'Sequência sem tentativas'),
          h('div', { class: 'value' }, streakText),
          h('div', { class: 'small muted' }, streakHint)
        ),
        h('div', { class: 'stat' },
          h('div', { class: 'label' }, 'Tentativas intencionais'),
          h('div', { class: 'value' }, t.intentional),
          deltaBadge(t.intentional, pt.intentional, true)
        ),
        h('div', { class: 'stat' },
          h('div', { class: 'label' }, 'Sites / Pesquisas bloqueadas'),
          h('div', { class: 'value' }, `${t.site_blocked} / ${t.search_blocked}`),
          h('div', { class: 'small muted' }, `${daysWithRecords} de ${range.days} dias com atividade`)
        ),
        h('div', { class: 'stat' },
          h('div', { class: 'label' }, 'Imagens ocultadas (passivo)'),
          h('div', { class: 'value' }, t.image_blocked),
          deltaBadge(t.image_blocked, pt.image_blocked, true)
        )
      )
    ),

    // Horários de maior vulnerabilidade + Comparativo detalhado
    h('div', { class: 'cols two' },
      h('div', { class: 'card' },
        h('h2', {}, 'Distribuição por horário (tentativas intencionais)'),
        h('p', { class: 'small muted' }, `Ajuda a identificar horários de maior gatilho no fuso ${tzLabel()}.`),
        hourChart
      ),
      h('div', { class: 'card' },
        h('h2', {}, 'Comparativo com o período anterior'),
        h('p', { class: 'small muted' }, `${fmtRange(prev.from, prev.to)} vs. ${fmtRange(range.from, range.to)}`),
        h('div', { class: 'table-wrap' },
          h('table', {},
            h('thead', {},
              h('tr', {}, ['Indicador', 'Anterior', 'Atual', 'Variação'].map((label, i) =>
                h('th', { class: i > 0 ? 'num' : null }, label)
              ))
            ),
            h('tbody', {},
              ...[
                ['Sites bloqueados', pt.site_blocked, t.site_blocked],
                ['Pesquisas bloqueadas', pt.search_blocked, t.search_blocked],
                ['Total intencional', pt.intentional, t.intentional],
                ['Imagens ocultadas', pt.image_blocked, t.image_blocked],
              ].map(([label, a, b]) => {
                const diff = b - a;
                const diffStr = diff === 0 ? '0' : `${diff > 0 ? '+' : ''}${diff}`;
                return h('tr', {},
                  h('td', {}, label),
                  h('td', { class: 'num' }, a),
                  h('td', { class: 'num strong' }, b),
                  h('td', { class: `num ${diff < 0 ? 't-ok' : diff > 0 ? 't-warn' : 't-muted'}` }, diffStr)
                );
              })
            )
          )
        )
      )
    ),

    // Domínios mais frequentes
    h('div', { class: 'card' },
      h('h2', {}, 'Principais domínios registrados no período'),
      topDomains.length
        ? h('div', { class: 'table-wrap' },
            h('table', {},
              h('thead', {},
                h('tr', {}, ['Domínio', 'Sites', 'Pesquisas', 'Imagens', 'Total'].map((label, i) =>
                  h('th', { class: i > 0 ? 'num' : null }, label)
                ))
              ),
              h('tbody', {},
                ...topDomains.map((d) =>
                  h('tr', {},
                    h('td', { class: 'strong' }, d.domain),
                    h('td', { class: 'num' }, d.site_blocked),
                    h('td', { class: 'num' }, d.search_blocked),
                    h('td', { class: 'num' }, d.image_blocked),
                    h('td', { class: 'num strong' }, d.total)
                  )
                )
              )
            )
          )
        : h('p', { class: 'muted' }, 'Nenhum domínio bloqueado no período selecionado.')
    ),

    // Notas clínicas para impressão
    h('div', { class: 'card' },
      h('h2', {}, 'Anotações clínicas da sessão'),
      h('p', { class: 'small muted no-print' }, 'Este campo não é enviado ao servidor e aparece apenas na versão impressa ou salva em PDF.'),
      notesInput
    ),
  ];
}

async function renderReports() {
  const my = ++renderId;
  view.replaceChildren(h('p', { class: 'muted' }, 'Carregando relatórios...'));
  const { patients } = await api('GET', '/api/patients');
  if (my !== renderId) return;

  const eligible = patients.filter((p) => p.status !== 'invited');

  view.replaceChildren(
    h('div', { class: 'page-head' },
      h('div', {},
        h('h1', {}, 'Relatórios individuais'),
        h('p', {}, 'Selecione um paciente vinculado para visualizar métricas comparativas e exportar em PDF.')
      )
    ),
    h('div', { class: 'card' },
      eligible.length
        ? h('div', { class: 'table-wrap' },
            h('table', {},
              h('thead', {},
                h('tr', {}, ['Paciente', 'Status', 'Últimos 7 dias (tentativas)', 'Último registro', ''].map((t) => h('th', {}, t)))
              ),
              h('tbody', {},
                ...eligible.map((p) => {
                  const intentional7 = p.last7days.site_blocked + p.last7days.search_blocked;
                  return h('tr', {},
                    h('td', {},
                      h('div', { class: 'strong' }, p.displayName),
                      h('div', { class: 'small muted' }, `${patientCode(p)} · Desde ${sinceOf(p)}`)
                    ),
                    h('td', {},
                      h('span', { class: `badge ${p.status}` }, p.status === 'active' ? 'Ativo' : 'Encerrado')
                    ),
                    h('td', {}, `${plural(intentional7, 'tentativa', 'tentativas')} · ${plural(p.last7days.image_blocked, 'imagem', 'imagens')}`),
                    h('td', {}, p.lastEventAt ? fmtDMHM(p.lastEventAt) : 'Sem registros'),
                    h('td', { class: 'act' },
                      h('a', { class: 'btn primary', href: `#/patients/${p.id}/report` }, 'Abrir relatório')
                    )
                  );
                })
              )
            )
          )
        : h('p', { class: 'muted empty' }, 'Nenhum paciente com consentimento registrado ainda. Assim que um paciente vincular a extensão, o relatório ficará disponível aqui.')
    )
  );
}
async function renderAttempts() {
  const my = ++renderId;
  view.replaceChildren(h('p', { class: 'muted' }, 'Carregando histórico de tentativas...'));
  const { patients } = await api('GET', '/api/patients');
  if (my !== renderId) return;

  const eligible = patients.filter((p) => p.status !== 'invited');

  view.replaceChildren(
    h('div', { class: 'page-head' },
      h('div', {},
        h('h1', {}, 'Histórico de tentativas'),
        h('p', {}, 'Selecione um paciente vinculado para visualizar a linha do tempo detalhada de sites, pesquisas e imagens bloqueadas.')
      )
    ),
    h('div', { class: 'card' },
      eligible.length
        ? h('div', { class: 'table-wrap' },
            h('table', {},
              h('thead', {},
                h('tr', {}, ['Paciente', 'Status', 'Últimos 7 dias (navegação)', 'Imagens ocultadas (7d)', 'Último registro', ''].map((t) => h('th', {}, t)))
              ),
              h('tbody', {},
                ...eligible.map((p) =>
                  h('tr', {},
                    h('td', {},
                      h('div', { class: 'strong' }, p.displayName),
                      h('div', { class: 'small muted' }, `${patientCode(p)} · Desde ${sinceOf(p)}`)
                    ),
                    h('td', {},
                      h('span', { class: `badge ${p.status}` }, p.status === 'active' ? 'Ativo' : 'Encerrado')
                    ),
                    h('td', {}, `${plural(p.last7days.site_blocked, 'site', 'sites')} · ${plural(p.last7days.search_blocked, 'pesquisa', 'pesquisas')}`),
                    h('td', {}, plural(p.last7days.image_blocked, 'imagem', 'imagens')),
                    h('td', {}, p.lastEventAt ? fmtDMHM(p.lastEventAt) : 'Sem registros'),
                    h('td', { class: 'act' },
                      h('a', { class: 'btn primary', href: `#/patients/${p.id}/attempts` }, 'Ver tentativas')
                    )
                  )
                )
              )
            )
          )
        : h('p', { class: 'muted empty' }, 'Nenhum paciente com consentimento registrado ainda. Assim que um paciente vincular a extensão, o histórico de tentativas ficará disponível aqui.')
    )
  );
}

async function renderPatient(id, tab = 'overview') {
  const my = ++renderId;
  view.replaceChildren(h('p', { class: 'muted' }, 'Carregando...'));
  const { patient: p } = await api('GET', `/api/patients/${id}`);
  if (my !== renderId) return;
  if (!TABS.some(([key]) => key === tab)) tab = 'overview';

  let report = null;
  let events = [];
  let blocks = [];
  if (p.status !== 'invited') {
    const wantEvents = tab === 'attempts';
    const wantBlocks = tab === 'blocks';
    [report, events, blocks] = await Promise.all([
      api('GET', `/api/patients/${id}/report?from=${period.from}&to=${period.to}&tz=${encodeURIComponent(TZ)}`),
      wantEvents ? api('GET', `/api/patients/${id}/events?limit=50`).then((r) => r.events) : [],
      wantBlocks ? api('GET', `/api/patients/${id}/blocks`).then((r) => r.blocks) : [],
    ]);
    if (my !== renderId) return;
  }
  const rerender = () => renderPatient(id, tab).catch(renderError);

  const newCode = async () => {
    try {
      const r = await api('POST', `/api/patients/${id}/pair-code`, {});
      openModal(rerender).set(codePanel(r));
    } catch (ex) { alert(ex.message); }
  };
  const remove = async () => {
    if (!confirm(`Apagar ${p.displayName}? Isso remove o paciente e todos os dados dele. Não dá para desfazer.`)) return;
    try {
      await api('DELETE', `/api/patients/${id}`);
      location.hash = '#/patients';
    } catch (ex) { alert(ex.message); }
  };

  const range = report?.range ?? period;
  const head = h('div', { class: 'page-head' },
    h('div', {},
      h('a', { href: '#/patients', class: 'small no-print' }, '← Voltar aos pacientes'),
      h('h1', {}, p.displayName),
      h('p', {}, `${patientCode(p)} · Acompanhamento desde ${fmtDMY(dayFmt.format(p.consentAt ?? p.createdAt))}`)),
    h('div', { class: 'actions no-print' },
      p.status !== 'invited' && h('button', { type: 'button', onclick: () => openPeriodModal((np) => { period = np; rerender(); }) }, fmtRange(range.from, range.to)),
      p.status !== 'invited' && h('a', { class: 'btn primary', href: `#/patients/${id}/report` }, 'Preparar relatório')));

  const tabs = h('div', { class: 'tabs card' }, TABS.map(([key, label]) =>
    h('a', { class: `btn${key === tab ? ' active' : ''}`, href: key === 'overview' ? `#/patients/${id}` : `#/patients/${id}/${key}` }, label)));

  const body = [];
  if (p.status === 'invited') {
    body.push(statusStrip(p), h('div', { class: 'card' },
      h('h2', {}, 'Aguardando o paciente vincular a extensão'),
      h('p', {}, 'Assim que ele digitar o código e aceitar o compartilhamento, os registros aparecem aqui.'),
      h('p', { class: 'muted small' }, p.pairCodePending ? 'Há um código válido. Se ele foi perdido, gere outro.' : 'O código anterior expirou. Gere um novo.')));
  } else if (tab === 'overview') {
    body.push(statusStrip(p), ...overviewTab(report));
  } else if (tab === 'attempts') {
    body.push(...attemptsTab(id, events));
  } else if (tab === 'blocks') {
    body.push(...blocksTab(id, blocks, rerender));
  } else {
    body.push(...reportTab(p, report));
  }

  body.push(h('div', { class: 'card manage no-print' },
    h('h2', {}, 'Gerenciar paciente'),
    h('div', { class: 'actions' },
      p.status !== 'active' && h('button', { type: 'button', onclick: newCode }, 'Novo código de convite'),
      report && tab === 'overview' && h('button', { type: 'button', onclick: () => window.print() }, 'Imprimir / salvar PDF'),
      h('button', { type: 'button', class: 'danger', onclick: remove }, 'Apagar paciente'))));

  view.replaceChildren(head, p.status === 'invited' ? '' : tabs, ...body);
}

/* ---------- navegação ---------- */
function renderError(e) {
  if (e?.status === 401) return;
  view.replaceChildren(h('div', { class: 'card' },
    h('h2', {}, e?.status === 404 ? 'Não encontrado' : 'Algo deu errado'),
    h('p', {}, e?.message || 'Erro inesperado.'),
    h('a', { class: 'btn', href: '#/patients' }, 'Voltar aos pacientes')));
}

// Marca o item do menu e escreve o caminho (breadcrumb) da barra superior.
function setShell(section, crumbs) {
  document.querySelectorAll('#nav a').forEach((a) => a.classList.toggle('active', a.dataset.nav === section));
  document.getElementById('crumbs').textContent = crumbs;
}

function renderSoon(title) {
  renderId++;
  view.replaceChildren(
    h('div', { class: 'page-head' }, h('h1', {}, title)),
    h('div', { class: 'card empty' }, h('p', {}, 'Esta tela ainda está em construção.')));
}

async function route() {
  document.body.classList.toggle('public', !session);
  if (!session) return renderAuth();
  document.getElementById('whoName').textContent = session.psychologist.name;
  document.getElementById('whoRole').textContent = session.psychologist.clinic || 'Psicólogo(a)';
  const parts = (location.hash || '#/').slice(2).split('/').filter(Boolean);
  try {
    if (parts[0] === 'patients' && parts[1]) {
      setShell('patients', 'Pacientes / Acompanhamento individual');
      await renderPatient(parts[1], parts[2]);
    } else if (parts[0] === 'attempts') {
      setShell('attempts', 'Acompanhamento / Histórico de tentativas');
      await renderAttempts();
    } else if (parts[0] === 'reports') {
      setShell('reports', 'Acompanhamento / Relatórios');
      await renderReports();
    } else {
      setShell('patients', 'Acompanhamento / Pacientes');
      await renderPatients();
    }
  } catch (e) {
    renderError(e);
  }
}

document.getElementById('logout').addEventListener('click', () => {
  setSession(null);
  location.hash = '#/login';
  route();
});
window.addEventListener('hashchange', route);
route();