// The website server's application: its headers, its routes (each in src/routes/<area>/index.route.ts), and how
// anything else is answered.

import express, { type Express } from 'express';
import type { Config } from './config/index.config.ts';
import { answerErrors, notFound } from './middleware/errors.middleware.ts';
import { securityHeaders } from './middleware/headers.middleware.ts';
import { enquiryRoutes } from './routes/enquiries/index.route.ts';
import { healthRoutes } from './routes/health/index.route.ts';
import type { EnquiryService } from './services/enquiries/enquiry.service.ts';

/** The most a request body may hold. */
const MAX_BODY = '32kb';

export interface AppDeps {
  enquiries: EnquiryService;
}

export function createApp(config: Config, deps: AppDeps): Express {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', config.http.trustProxyHops);
  app.use(securityHeaders);
  app.use(express.json({ limit: MAX_BODY }));
  app.use(healthRoutes());
  app.use(enquiryRoutes(deps.enquiries, { count: config.enquiries.limit, windowMinutes: config.enquiries.windowMinutes }));
  app.use(notFound);
  app.use(answerErrors);
  return app;
}
