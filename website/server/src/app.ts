// The website server's application: its headers, its routes (each in src/routes/<area>/index.route.ts),
// and how anything else is answered.

import express, { type Express } from 'express';
import { answerErrors, notFound } from './middleware/errors.middleware.ts';
import { securityHeaders } from './middleware/headers.middleware.ts';
import { healthRoutes } from './routes/health/index.route.ts';

/** The most a request body may hold. */
const MAX_BODY = '64kb';

export function createApp(): Express {
  const app = express();
  app.disable('x-powered-by');
  app.use(securityHeaders);
  app.use(express.json({ limit: MAX_BODY }));
  app.use(healthRoutes());
  app.use(notFound);
  app.use(answerErrors);
  return app;
}
