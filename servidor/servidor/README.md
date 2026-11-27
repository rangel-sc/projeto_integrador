# Não Clique — servidor (passo 2)

API que recebe os eventos das extensões, guarda tudo e entrega os relatórios ao psicólogo.
**Sem dependências para instalar**: usa só o que já vem no Node.js.

## Requisito
Node.js **22.13 ou mais novo** (confira com `node -v`; baixe em nodejs.org se for mais antigo).

## Rodar
```bash
npm start          # sobe em http://127.0.0.1:3000
npm test           # roda os 14 testes automáticos
npm run seed       # (com o servidor ligado) cria psicólogo e paciente de demonstração com 30 dias de dados
```
O banco fica em `data/nao_clique.db` (SQLite). Para configurar, copie `.env.example` para `.env`.

## Como o vínculo funciona
1. O psicólogo cria o paciente (`POST /api/patients`) e recebe um **código** (ex.: `K7QM-4WXP`), válido por 7 dias e de uso único.
2. O paciente digita o código na extensão e **aceita o compartilhamento** (`POST /api/pair`). A extensão recebe um token do dispositivo.
3. A extensão envia os eventos (`POST /api/events`) e um sinal de vida (`POST /api/heartbeat`).
4. O paciente pode encerrar o vínculo quando quiser (`POST /api/unlink`). O psicólogo pode gerar um novo convite.

## Endpoints
Todos em JSON. Rotas do psicólogo usam `Authorization: Bearer <token do login>`; rotas da extensão usam o token do dispositivo.

| Método e rota | Quem | O que faz |
|---|---|---|
| `POST /api/auth/register` | psicólogo | Cria conta (`name`, `email`, `password` ≥ 10 caracteres, `clinic` opcional) |
| `POST /api/auth/login` | psicólogo | Login, devolve `token` (vale 12 h) |
| `GET /api/me` | psicólogo | Dados do psicólogo logado |
| `POST /api/patients` | psicólogo | Cria paciente (`displayName`) e devolve o `pairCode` (aparece só uma vez) |
| `GET /api/patients` | psicólogo | Lista pacientes com resumo dos últimos 7 dias e alerta `noSignal` |
| `GET /api/patients/:id` | psicólogo | Detalhes e histórico de consentimento |
| `POST /api/patients/:id/pair-code` | psicólogo | Novo código (paciente não vinculado ou que encerrou) |
| `DELETE /api/patients/:id` | psicólogo | Apaga o paciente e todos os dados dele |
| `GET /api/patients/:id/events` | psicólogo | Eventos brutos (`limit`, `before`) |
| `GET /api/patients/:id/report` | psicólogo | Relatório (`from`, `to` em AAAA-MM-DD, `tz`; padrão: 30 dias) |
| `POST /api/pair` | extensão | Vincula com `code` + `consent: true` |
| `GET /api/device/me` | extensão | Confere se o vínculo está ativo |
| `POST /api/events` | extensão | Envia até 500 eventos `{t, type, domain, count}` |
| `POST /api/heartbeat` | extensão | Sinal de vida |
| `POST /api/unlink` | extensão | Paciente encerra o vínculo |

Quando o vínculo acaba, as rotas da extensão respondem `403` com `code: "vinculo_encerrado"`.

### O que o relatório traz
Totais por tipo (`site_blocked`, `image_blocked`, `search_blocked`), `intentional` (sites + pesquisas, ou seja, ação do paciente), comparação com o período anterior de mesmo tamanho, série por dia, distribuição por hora, top 10 domínios e dias seguidos sem tentativa (`cleanStreak`).

## Privacidade e segurança (o que já está feito)
- Só chegam data/hora, tipo, domínio e contagem. Nunca URL completa, texto pesquisado ou imagem; o servidor recusa domínio com caminho ou parâmetros.
- Senhas com scrypt; tokens de dispositivo guardados só como hash; código de vínculo guardado como hash.
- Limite de tentativas no login e no código de vínculo; cada psicólogo só acessa os próprios pacientes.
- Consentimento e revogação registrados com data. O psicólogo vê quando o paciente encerrou o vínculo.
- Apagar paciente remove tudo (eliminação de dados da LGPD).

## Antes de ir para produção
HTTPS obrigatório (atrás de nginx/Caddy ou hospedagem com TLS), `AUTH_SECRET` definido, `ALLOW_REGISTRATION=false` depois do primeiro cadastro, banco PostgreSQL gerenciado com backup, política de retenção dos dados e revisão jurídica da LGPD.
