// Regras de pesquisa bloqueada.
// Sintaxe de cada linha de lists/search-terms.txt:
//   palavra        -> a palavra exata
//   palavra*       -> qualquer terminação (porn* pega porno, pornô, pornografia)
//   duas palavras  -> a frase, nessa ordem
//   a|b            -> A ou B
//   x+y            -> a pesquisa precisa ter X e Y (qualquer ordem)
// Acentos e maiúsculas são ignorados.

export function normalize(s) {
  return (
    ' ' +
    String(s)
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, ' ')
      .trim() +
    ' '
  );
}

function compileAlt(alt) {
  const words = alt.trim().split(/\s+/).map((w) => {
    const star = w.endsWith('*');
    const base = normalize(w.replace(/\*/g, '')).trim();
    return base + (star ? '[a-z0-9]*' : '');
  });
  return new RegExp(' ' + words.join(' ') + ' ');
}

export function compileRules(lines) {
  const rules = [];
  for (let line of lines) {
    line = line.replace(/#.*/, '').trim();
    if (!line) continue;
    rules.push(line.split('+').map((part) => part.split('|').map(compileAlt)));
  }
  return rules;
}

export function matchesAny(rules, rawQuery) {
  const q = normalize(rawQuery);
  return rules.some((parts) => parts.every((alts) => alts.some((r) => r.test(q))));
}