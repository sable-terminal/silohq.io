// The consultation routes: the times and the booking behind a limit per address; the provider's events on their own
// route, read as raw bytes before the JSON parser, so the signature is checked over exactly what was sent.

import express, { Router } from 'express';
import { getSlots, postConsultation, postEvent } from '../../controllers/consultations/consultation.controller.ts';
import { rateLimit } from '../../middleware/rateLimit.middleware.ts';
import type { ConsultationService } from '../../services/consultations/consultation.service.ts';

export function consultationRoutes(service: ConsultationService, limit: { count: number; windowMinutes: number }): Router {
  const router = Router();
  router.get('/api/v1/consultations/slots', rateLimit({ limit: 120, windowMs: 60 * 60_000 }), getSlots(service));
  router.post('/api/v1/consultations', rateLimit({ limit: limit.count, windowMs: limit.windowMinutes * 60_000 }), postConsultation(service));
  return router;
}

export function consultationEventRoutes(service: ConsultationService): Router {
  const router = Router();
  router.post('/api/v1/consultations/events', express.raw({ type: '*/*', limit: '256kb' }), postEvent(service));
  return router;
}
