# Não Clique

Projeto Integrador. O Não Clique é um apoio ao acompanhamento psicológico, formado por duas partes:

- **`nao_clique/`**: a extensão de navegador (Chrome) que bloqueia sites, anúncios e imagens adultas no computador do paciente.
- **`servidor/`**: o servidor e o painel do psicólogo, onde ficam os pacientes, o consentimento e os registros enviados pela extensão.

> Nenhum registro é compartilhado com o profissional antes da confirmação do consentimento pelo paciente.

## Pré-requisitos

- [Node.js](https://nodejs.org) (versão LTS) com npm
- Google Chrome
- Git

Para conferir se o Node está instalado:

```bash
node -v
```

## 1. Extensão (`nao_clique`)

Dentro da pasta da extensão, instale as dependências e gere o build:

```bash
cd nao_clique
npm install
npm run build
```

### Adicionar a extensão no Chrome

1. Abra `chrome://extensions`.
2. Ative o **Modo do desenvolvedor** (canto superior direito).
3. Clique em **Carregar sem compactação**.
4. Selecione a pasta gerada pelo build: `nao_clique/dist`.
5. A extensão **Não Clique** aparece na lista. Deixe-a ativada e, se quiser, fixe o ícone na barra de ferramentas.

> Se você alterar o código e rodar `npm run build` de novo, volte em `chrome://extensions` e clique no ícone de atualizar (↻) da extensão.

## 2. Servidor (`servidor`)

Em outro terminal, dentro da pasta do servidor:

```bash
cd servidor
node -v
npm test
npm start
```

Se for a primeira vez e a pasta ainda não tiver as dependências, rode `npm install` antes de `npm test`.

O painel abre em **http://127.0.0.1:3000**.

## Como usar

1. Acesse http://127.0.0.1:3000 e clique em **Criar conta** (a senha precisa ter no mínimo 10 caracteres). Depois, entre com seu e-mail e senha.
2. Em **Pacientes**, clique em **+ Cadastrar paciente**. O sistema gera um **código de vínculo**. Ele aparece só uma vez, vale por tempo limitado e só funciona uma vez.
3. No Chrome do paciente, com a extensão instalada, clique no ícone da extensão, digite o código, aceite o compartilhamento e clique em **Vincular**.
4. Depois do vínculo e do consentimento, os registros aparecem no painel do paciente (visão geral, histórico de tentativas, bloqueios e relatório).

## Ordem para rodar tudo

| Ordem | Pasta | Comandos |
|---|---|---|
| 1 | `nao_clique` | `npm install` e `npm run build` |
| 2 | `servidor` | `node -v`, `npm test` e `npm start` |

Depois, carregue a extensão no Chrome (passo "Adicionar a extensão no Chrome") e abra http://127.0.0.1:3000.

## Estrutura

```
projeto_integrador/
├── nao_clique/   # extensão do Chrome
└── servidor/     # servidor e painel do psicólogo
```

## Observações

- O projeto lida com dados de acompanhamento de pacientes. Não publique bancos de dados, arquivos `.env` nem chaves no repositório.
- O logo do painel (`assets/logo.svg`) precisa estar na pasta pública do servidor.
