// The health routes.

import { Router } from 'express';
import { getHealth } from '../../controllers/health/health.controller.ts';

export function healthRoutes(): Router {
  const router = Router();
  router.get('/health', getHealth);
  return router;
}
