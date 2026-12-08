// Errors the server answers with: a category (which decides the HTTP status), a stable code a client may act on, a
// message for people, and for a validation error the fields at fault. Anything else is internal and is never described
// to the caller.

export type ErrorCategory = 'validation' | 'unauthorised' | 'not_found' | 'conflict' | 'rate_limited' | 'internal' | 'unavailable';

const STATUS: Record<ErrorCategory, number> = {
  validation: 400, unauthorised: 401, not_found: 404, conflict: 409, rate_limited: 429, internal: 500, unavailable: 503,
};

export interface FieldIssue {
  field: string;
  message: string;
}

export class AppError extends Error {
  readonly category: ErrorCategory;
  readonly code: string;
  readonly fields: FieldIssue[];

  constructor(category: ErrorCategory, message: string, code: string, fields: FieldIssue[] = []) {
    super(message);
    this.name = 'AppError';
    this.category = category;
    this.code = code;
    this.fields = fields;
  }
}

export const isAppError = (error: unknown): error is AppError => error instanceof AppError;

export const statusOf = (error: AppError): number => STATUS[error.category];

/** An error as a log line may hold it: its kind and message, never a value it carried. */
export function describeError(error: unknown): { error: string; message: string } {
  if (error instanceof Error) return { error: error.name, message: error.message };
  return { error: typeof error, message: 'not an Error' };
}
