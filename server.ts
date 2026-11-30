import 'dotenv/config';
import express from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { nocodbRouter } from './server/routes/nocodbRoutes';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function startServer() {
  const app = express();
  const port = Number(process.env.PORT) || 3000;

  app.use(express.json({ limit: '30mb' }));
  app.use(
    (
      err: unknown,
      req: express.Request,
      res: express.Response,
      next: express.NextFunction
    ) => {
      if (
        err &&
        typeof err === 'object' &&
        'type' in err &&
        (err as { type?: string }).type === 'entity.too.large'
      ) {
        if (req.path.startsWith('/api/')) {
          res.status(413).json({
            error:
              'Os arquivos enviados no pedido excedem o tamanho máximo suportado. Tente reduzir a resolução das imagens enviadas.',
            code: 'PAYLOAD_TOO_LARGE',
          });
          return;
        }
      }
      if (err instanceof SyntaxError && req.path.startsWith('/api/')) {
        res.status(400).json({
          error: 'Formato de dados inválido na requisição.',
          code: 'INVALID_JSON',
        });
        return;
      }
      next(err);
    }
  );
  app.use('/api', nocodbRouter);

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      const indexFile = path.join(distDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Build não encontrado.');
      }
    });
  }

  app.listen(port, '0.0.0.0', () => {
    console.log(`Inside Ecobag server listening on http://0.0.0.0:${port}`);
  });
}

startServer().catch((err) => {
  console.error('Falha ao iniciar servidor Express:', err);
  process.exit(1);
});
