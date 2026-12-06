// How a failed request is answered: an AppError with its category, code, message and fields at fault; a body that is
// not JSON, or too large, as a validation error; anything else as internal, logged here and never described to the
// caller.

import type { ErrorRequestHandler, RequestHandler } from 'express';
import { log } from '../infra/logger.infra.ts';
import { AppError, describeError, isAppError, statusOf } from '../utils/errors.util.ts';

export const notFound: RequestHandler = (_req, _res, next) => {
  next(new AppError('not_found', 'there is nothing at this address', 'route.not_found'));
};

export const answerErrors: ErrorRequestHandler = (error: unknown, req, res, _next) => {
  const type = (error as { type?: string }).type;
  const known = isAppError(error) ? error
    : type === 'entity.parse.failed' ? new AppError('validation', 'the body is not JSON', 'request.body_unreadable')
      : type === 'entity.too.large' ? new AppError('validation', 'the body is too large', 'request.body_too_large')
        : undefined;
  if (known === undefined) log('error', 'request.failed', { method: req.method, path: req.path, ...describeError(error) });
  const answer = known ?? new AppError('internal', 'something went wrong on our side', 'internal');
  res.status(statusOf(answer)).json({
    error: { category: answer.category, code: answer.code, message: answer.message, ...(answer.fields.length > 0 ? { fields: answer.fields } : {}) },
  });
};
