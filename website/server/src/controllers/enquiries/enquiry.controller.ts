// The enquiry endpoint's handler: the body checked against its contract (each field at fault named), then received.

import type { RequestHandler } from 'express';
import { enquiryRequest, enquiryResponse } from '../../contracts/enquiries/enquiry.contract.ts';
import type { EnquiryService } from '../../services/enquiries/enquiry.service.ts';
import { AppError } from '../../utils/errors.util.ts';

export function postEnquiry(service: EnquiryService): RequestHandler {
  return async (req, res, next) => {
    try {
      const parsed = enquiryRequest.safeParse(req.body);
      if (!parsed.success) {
        throw new AppError('validation', 'some of the details need another look', 'enquiry.invalid',
          parsed.error.issues.map((i) => ({ field: i.path.join('.') || 'body', message: i.message })));
      }
      res.status(201).json(enquiryResponse.parse(await service.receive(parsed.data)));
    } catch (error) {
      next(error);
    }
  };
}
