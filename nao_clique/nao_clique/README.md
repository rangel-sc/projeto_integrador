# Guardião — extensão (v0.1)

## Rodar
```bash
npm install
npm run build        # gera ./dist
```
Depois: `chrome://extensions` → ativar "Modo do desenvolvedor" → "Carregar sem compactação" → escolher a pasta `dist/`.

## Modelo do nsfwjs
O build tenta copiar `mobilenet_v2` de `node_modules/nsfwjs`. Se avisar que não achou,
baixe a pasta `models/mobilenet_v2` do repositório do nsfwjs e coloque em
`public/models/mobilenet_v2/` (com `model.json` e os `.bin`). Rode o build de novo.

## Como funciona
- `public/rules/rules.json` (gerado de `lists/*.txt`): bloqueia sites adultos (redireciona para `blocked.html`) e anúncios.
- `content.css`: borra todas as `<img>` até serem classificadas.
- `content.js`: observa imagens e pede a classificação ao service worker.
- `background.js`: orquestra, aplica o limiar (Porn + Hentai + Sexy ≥ 0.5) e registra eventos em `chrome.storage.local` (`synced: false`, prontos para o backend).
- `offscreen.js`: roda o nsfwjs (TensorFlow.js/WebGL) fora do service worker.

## Ajustes importantes
- Limiar: `BLOCK_THRESHOLD` em `src/background.js`.
- Falha ao classificar: hoje a imagem é liberada (`content.js`). Para ser mais restritivo, troque por `markBlocked`.
- Privacidade: só guardamos data/hora, tipo e domínio. Nunca a URL completa nem a imagem.

## Limitações da v1
Só `<img>`: ainda não cobre `background-image` em CSS, `<video>`, `<canvas>` e SVG; GIF animado é avaliado só no primeiro quadro.
