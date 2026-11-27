const $ = (id) => document.getElementById(id);
const startOfDay = new Date();
startOfDay.setHours(0, 0, 0, 0);

const fmt = (ts) =>
  new Date(ts).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

async function render() {
  const { events = [], link, sync } = await chrome.storage.local.get(['events', 'link', 'sync']);

  const today = events.filter((e) => e.t >= startOfDay.getTime());
  const sum = (type) => today.filter((e) => e.type === type).reduce((n, e) => n + (e.count || 1), 0);
  $('sites').textContent = sum('site_blocked');
  $('images').textContent = sum('image_blocked');
  $('searches').textContent = sum('search_blocked');

  updatePairButton();
  $('unlinked').hidden = !!link;
  $('linked').hidden = !link;
  if (link) {
    $('psyName').textContent = link.psychologistName;
    $('clinic').textContent = link.clinic ?? '';
    $('syncInfo').textContent = sync?.lastError
      ? `Problema ao sincronizar: ${sync.lastError}`
      : sync?.lastOkAt
        ? `Última sincronização: ${fmt(sync.lastOkAt)}`
        : 'Aguardando a primeira sincronização.';
  }
}

// O botão só libera depois que o paciente aceita o compartilhamento.
function updatePairButton() {
  const ready = $('consent').checked;
  $('pair').disabled = !ready;
  $('pair').textContent = ready ? 'Vincular' : 'Aguardando consentimento';
}
$('consent').addEventListener('change', updatePairButton);

$('code').addEventListener('input', () => {
  $('code').value = $('code').value.toUpperCase();
});

$('pair').addEventListener('click', async () => {
  $('pairError').textContent = '';
  const code = $('code').value.trim();
  if (!code) { $('pairError').textContent = 'Digite o código.'; return; }
  if (!$('consent').checked) { $('pairError').textContent = 'Marque a caixa para aceitar o compartilhamento.'; return; }
  $('pair').disabled = true;
  $('pair').textContent = 'Vinculando...';
  const res = await chrome.runtime.sendMessage({ type: 'pair', code, consent: true });
  updatePairButton();
  if (!res?.ok) { $('pairError').textContent = res?.error ?? 'Não foi possível vincular.'; return; }
  $('code').value = '';
  $('consent').checked = false;
  await render();
});

// Encerrar exige um segundo clique, para não acontecer sem querer.
let confirmTimer = null;
$('unlink').addEventListener('click', async () => {
  $('unlinkError').textContent = '';
  if (!confirmTimer) {
    $('unlink').textContent = 'Clique de novo para confirmar';
    $('unlink').className = 'danger';
    confirmTimer = setTimeout(resetUnlinkButton, 5000);
    return;
  }
  resetUnlinkButton();
  $('unlink').disabled = true;
  const res = await chrome.runtime.sendMessage({ type: 'unlink' });
  $('unlink').disabled = false;
  if (!res?.ok) { $('unlinkError').textContent = res?.error ?? 'Não foi possível encerrar.'; return; }
  await render();
});
function resetUnlinkButton() {
  clearTimeout(confirmTimer);
  confirmTimer = null;
  $('unlink').textContent = 'Encerrar vínculo';
  $('unlink').className = 'secondary';
}

chrome.storage.onChanged.addListener(() => { render(); });
render();