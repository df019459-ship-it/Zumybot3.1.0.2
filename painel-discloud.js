import { fileURLToPath } from 'node:url';

const pagina = fileURLToPath(
  new URL('./public/index.html', import.meta.url)
);

export function instalarPainel(app) {
  // Registre antes da rota app.get('/') que já existe no server.js.
  app.get('/', (_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    res.sendFile(pagina, error => {
      if (error) next(error);
    });
  });
}
