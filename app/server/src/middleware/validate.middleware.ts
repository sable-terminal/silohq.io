// Zod on both sides of every route: the request's path parameters, query and body against
// the route's schemas before any handler runs, and the reply against its response schema
// before it is sent. A request at fault learns the paths and rules it broke, never a value
// echoed back; a reply at fault is the cell's own failure and leaves as an internal error.

import type { RequestHandler } from 'express';
import type { z } from 'zod';
import type { Logger } from '../infra/logger.infra.ts';
import { AppError, ContractViolation, type Issue } from '../utils/errors.util.ts';
import { localsOf } from './request.middleware.ts';

export interface RequestShape {
  params: z.ZodType;
  query: z.ZodType;
  body: z.ZodType;
}

// Zod's own wording ("Too small: expected string to have >=1 characters") is for developers. A
// person reads the issue beside the field they typed in, so each rule is said in plain words; a
// schema's own message ("must be a domain name") is kept as written.
const ZOD_DEFAULT = /^(Invalid|Too (small|big)|Unrecognized|Expected|Required)\b/;
const NOUN: Record<string, [string, string]> = { string: ['character', 'characters'], array: ['item', 'items'], set: ['item', 'items'], file: ['byte', 'bytes'] };
const FORMAT: Record<string, string> = {
  email: 'must be an email address, such as name@example.com', url: 'must be a web address, such as https://example.com', uuid: 'is not a valid reference',
  guid: 'is not a valid reference', datetime: 'must be a date and time', date: 'must be a date', time: 'must be a time', ipv4: 'must be an IP address',
  ipv6: 'must be an IP address', cidrv4: 'must be a network range, such as 10.0.0.0/8', cidrv6: 'must be a network range', base64: 'is not valid encoded data',
  base64url: 'is not valid encoded data', regex: 'is not in the expected form', starts_with: 'does not start as expected', ends_with: 'does not end as expected',
  includes: 'is not in the expected form', lowercase: 'must be in lower case', uppercase: 'must be in upper case', jwt: 'is not a valid token',
};
const KIND: Record<string, string> = {
  string: 'must be text', number: 'must be a number', int: 'must be a whole number', boolean: 'must be yes or no', array: 'must be a list',
  object: 'is not in the expected form', date: 'must be a date', bigint: 'must be a whole number',
};

/** One rule broken, in the words a person reads beside the field. */
export function plainIssue(issue: z.core.$ZodIssue): string {
  if (!ZOD_DEFAULT.test(issue.message)) return issue.message;
  const i = issue as z.core.$ZodIssue & { expected?: string; origin?: string; minimum?: number | bigint; maximum?: number | bigint;
    inclusive?: boolean; format?: string; values?: readonly unknown[]; keys?: readonly string[]; divisor?: number };
  switch (i.code) {
    // An issue carries no input unless asked to, so a missing value is told by Zod's own wording.
    case 'invalid_type': return /received (undefined|null)$/.test(i.message) ? 'is required' : KIND[i.expected ?? ''] ?? 'is not the right kind of value';
    case 'too_small': {
      const n = Number(i.minimum);
      const noun = NOUN[i.origin ?? ''];
      if (noun !== undefined) return n <= 1 && i.origin === 'string' ? 'is required' : `needs at least ${n} ${n === 1 ? noun[0] : noun[1]}`;
      return i.inclusive === false ? `must be more than ${n}` : `must be at least ${n}`;
    }
    case 'too_big': {
      const n = Number(i.maximum);
      const noun = NOUN[i.origin ?? ''];
      if (noun !== undefined) return `may have at most ${n} ${n === 1 ? noun[0] : noun[1]}`;
      return i.inclusive === false ? `must be less than ${n}` : `must be at most ${n}`;
    }
    case 'invalid_format': return FORMAT[i.format ?? ''] ?? 'is not in the expected form';
    case 'invalid_value': {
      const values = (i.values ?? []).map(String);
      return values.length > 0 && values.length <= 8 ? `must be one of: ${values.join(', ')}` : 'is not one of the allowed choices';
    }
    case 'not_multiple_of': return `must be a multiple of ${i.divisor}`;
    case 'unrecognized_keys': return `has ${(i.keys ?? []).length === 1 ? 'a field' : 'fields'} Silo does not know: ${(i.keys ?? []).join(', ')}`;
    case 'invalid_union': return 'is not in any of the accepted forms';
    default: return 'is not accepted';
  }
}

export const issuesOf = (part: string, error: z.ZodError): Issue[] =>
  error.issues.slice(0, 20).map((issue) => ({ path: [part, ...issue.path.map(String)].join('.'), code: issue.code, message: plainIssue(issue) }));

const isEmptyObject = (value: unknown): boolean =>
  typeof value === 'object' && value !== null && !Array.isArray(value) && Object.keys(value).length === 0;

/**
 * The validated input, for the steps after. On a browser-facing route a route without a
 * body accepts an empty JSON object for one (emptyObjectIsNoBody).
 */
export function validateRequest(shape: RequestShape, options: { emptyObjectIsNoBody?: boolean } = {}): RequestHandler {
  return (req, res, next) => {
    let body: unknown = req.body;
    if (options.emptyObjectIsNoBody && isEmptyObject(body) && shape.body.safeParse(undefined).success) body = undefined;
    const input: Record<string, unknown> = {};
    const issues: Issue[] = [];
    for (const [part, schema, value] of [
      ['params', shape.params, req.params], ['query', shape.query, { ...req.query }], ['body', shape.body, body],
    ] as [string, z.ZodType, unknown][]) {
      const parsed = schema.safeParse(value);
      if (parsed.success) input[part] = parsed.data;
      else issues.push(...issuesOf(part, parsed.error));
    }
    if (issues.length > 0) throw new ContractViolation('the request does not match its contract', 'contract.request_invalid', issues);
    localsOf(res).input = input as { params: unknown; query: unknown; body: unknown };
    next();
  };
}

/** The reply as its schema parses it, or an internal error when it does not match. `what` names the reply in the log. */
export function checkedReply<T>(schema: z.ZodType<T>, output: unknown, log: Logger, what = 'a response'): T {
  const checked = schema.safeParse(output);
  if (!checked.success) {
    log.error(`${what} did not match its contract`, { event: 'contract.response_invalid', count: checked.error.issues.length });
    throw new AppError('internal', 'the response does not match its contract', { code: 'contract.response_invalid' });
  }
  return checked.data;
}
