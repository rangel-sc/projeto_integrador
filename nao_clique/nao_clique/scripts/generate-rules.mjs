// Converte lists/*.txt em regras declarativas (public/rules/rules.json)
// e na lista usada para registrar eventos (public/lists/adult-domains.json).
import { readFile, writeFile, mkdir } from 'node:fs/promises';

const CHUNK = 1000;

async function readList(path) {
  const txt = await readFile(path, 'utf8');
  const out = new Set();
  for (let line of txt.split(/\r?\n/)) {
    line = line.replace(/#.*/, '').trim();
    if (!line) continue;
    const parts = line.split(/\s+/);
    const d = (parts.length > 1 ? parts[1] : parts[0]).toLowerCase().replace(/^www\./, '');
    if (/^[a-z0-9.-]+\.[a-z]{2,}$/.test(d)) out.add(d);
  }
  return [...out];
}
const chunks = (arr) => Array.from({ length: Math.ceil(arr.length / CHUNK) }, (_, i) => arr.slice(i * CHUNK, (i + 1) * CHUNK));

const adult = await readList('lists/adult.txt');
const ads = await readList('lists/ads.txt');
const subresources = ['sub_frame', 'image', 'media', 'script', 'stylesheet', 'font', 'xmlhttprequest', 'ping', 'other'];

const rules = [];
let id = 1;
for (const c of chunks(adult)) {
  // Página principal: redireciona para a tela de bloqueio.
  rules.push({ id: id++, priority: 2, action: { type: 'redirect', redirect: { extensionPath: '/blocked.html' } },
    condition: { requestDomains: c, resourceTypes: ['main_frame'] } });
  // Recursos desses domínios: bloqueia.
  rules.push({ id: id++, priority: 1, action: { type: 'block' },
    condition: { requestDomains: c, resourceTypes: subresources } });
}
for (const c of chunks(ads)) {
  rules.push({ id: id++, priority: 1, action: { type: 'block' },
    condition: { requestDomains: c, domainType: 'thirdParty', resourceTypes: subresources } });
}

await mkdir('public/rules', { recursive: true });
await mkdir('public/lists', { recursive: true });
await writeFile('public/rules/rules.json', JSON.stringify(rules));
await writeFile('public/lists/adult-domains.json', JSON.stringify(adult));
// Termos de pesquisa bloqueados (a sintaxe é interpretada em src/search-matcher.js).
const terms = (await readFile('lists/search-terms.txt', 'utf8'))
  .split(/\r?\n/)
  .map((l) => l.replace(/#.*/, '').trim())
  .filter(Boolean);
await writeFile('public/lists/search-terms.json', JSON.stringify(terms));

console.log(`Regras: ${rules.length} | domínios adultos: ${adult.length} | domínios de anúncios: ${ads.length} | termos de pesquisa: ${terms.length}`);
