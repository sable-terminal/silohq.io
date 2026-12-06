// The enquiry routes, behind a limit per address.

import { Router } from 'express';
import { postEnquiry } from '../../controllers/enquiries/enquiry.controller.ts';
import { rateLimit } from '../../middleware/rateLimit.middleware.ts';
import type { EnquiryService } from '../../services/enquiries/enquiry.service.ts';

export function enquiryRoutes(service: EnquiryService, limit: { count: number; windowMinutes: number }): Router {
  const router = Router();
  router.post('/api/v1/enquiries', rateLimit({ limit: limit.count, windowMs: limit.windowMinutes * 60_000 }), postEnquiry(service));
  return router;
}
