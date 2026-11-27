const badge = document.getElementById('blockBadge');
const supportBox = document.getElementById('supportBox');
const breathBtn = document.getElementById('breathBtn');
const breathCircle = document.getElementById('breathCircle');
const breathTitle = document.getElementById('breathTitle');
const breathStep = document.getElementById('breathStep');

async function initContext() {
  try {
    const { link, lastBlocked } = await chrome.storage.local.get(['link', 'lastBlocked']);
    if (lastBlocked && Date.now() - lastBlocked.at < 30_000) {
      badge.textContent = lastBlocked.custom
        ? `Bloqueio configurado · ${lastBlocked.domain}`
        : `Proteção ativa · ${lastBlocked.domain}`;
    }
    if (link?.psychologistName) {
      const clinic = link.clinic ? ` (${link.clinic})` : '';
      supportBox.textContent = `Se estiver difícil lidar com esse gatilho agora, entre em contato com ${link.psychologistName}${clinic}.`;
    }
  } catch {
    // fallback padrão mantido
  }
}

let timer = null;
breathBtn.addEventListener('click', () => {
  if (timer) {
    clearInterval(timer);
    timer = null;
    breathBtn.textContent = 'Respirar';
    breathCircle.classList.remove('expand');
    breathCircle.textContent = '4s';
    breathTitle.textContent = 'Pausa de 12 segundos';
    breathStep.textContent = 'Clique ao lado para guiar sua respiração agora.';
    return;
  }

  const phases = [
    { label: 'Inspire devagar...', expand: true },
    { label: 'Segure o ar...', expand: true },
    { label: 'Solte lentamente...', expand: false },
  ];
  let sec = 0;
  breathBtn.textContent = 'Parar';

  const tick = () => {
    const phase = phases[Math.floor(sec / 4) % phases.length];
    const rem = 4 - (sec % 4);
    breathTitle.textContent = phase.label;
    breathStep.textContent = 'Acompanhe o ritmo por alguns instantes.';
    breathCircle.textContent = `${rem}s`;
    breathCircle.classList.toggle('expand', phase.expand);
    sec++;
  };
  tick();
  timer = setInterval(tick, 1000);
});

document.getElementById('safeBack').addEventListener('click', () => {
  window.location.href = 'https://www.google.com';
});

document.getElementById('closeTab').addEventListener('click', () => {
  window.close();
});

initContext();