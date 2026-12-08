// The consultation endpoints' handlers: each request checked against its contract (each field at fault named), then
// handed to the service; the provider's events taken as raw bytes, so their signature can be checked.

import type { RequestHandler } from 'express';
import { consultationRequest, consultationResponse, slotsQuery, slotsResponse } from '../../contracts/consultations/consultation.contract.ts';
import type { ConsultationService } from '../../services/consultations/consultation.service.ts';
import { AppError } from '../../utils/errors.util.ts';

const invalid = (issues: { path: PropertyKey[]; message: string }[]) => new AppError('validation', 'some of the details need another look', 'consultation.invalid',
  issues.map((i) => ({ field: i.path.map(String).join('.') || 'body', message: i.message })));

export function getSlots(service: ConsultationService): RequestHandler {
  return async (req, res, next) => {
    try {
      const parsed = slotsQuery.safeParse(req.query);
      if (!parsed.success) throw invalid(parsed.error.issues);
      res.set('cache-control', 'no-store').json(slotsResponse.parse(await service.slots(parsed.data)));
    } catch (error) {
      next(error);
    }
  };
}

export function postConsultation(service: ConsultationService): RequestHandler {
  return async (req, res, next) => {
    try {
      const parsed = consultationRequest.safeParse(req.body);
      if (!parsed.success) throw invalid(parsed.error.issues);
      res.status(201).json(consultationResponse.parse(await service.book(parsed.data)));
    } catch (error) {
      next(error);
    }
  };
}

export function postEvent(service: ConsultationService): RequestHandler {
  return async (req, res, next) => {
    try {
      const body = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      await service.receiveEvent(body, req.get('x-cal-signature-256'));
      res.json({ received: true });
    } catch (error) {
      next(error);
    }
  };
}
