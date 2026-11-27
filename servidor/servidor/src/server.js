import { createApp } from './app.js';

const app = createApp();
const port = await app.listen();
console.log(`Servidor Não Clique rodando em http://${app.cfg.host}:${port}`);
console.log(`Banco de dados: ${app.cfg.dbPath}`);
if (app.cfg.allowRegistration) console.log('Cadastro de psicólogos: ABERTO (depois de criar sua conta, use ALLOW_REGISTRATION=false).');

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, async () => {
    await app.close();
    process.exit(0);
  });
}
