// Errors the server answers with: a category (which decides the HTTP status), a stable code
// a client may act on, and a message for people. Anything else is internal and is never
// described to the caller.

export type ErrorCategory = 'validation' | 'not_found' | 'internal';

const STATUS: Record<ErrorCategory, number> = { validation: 400, not_found: 404, internal: 500 };

export class AppError extends Error {
  readonly category: ErrorCategory;
  readonly code: string;

  constructor(category: ErrorCategory, message: string, code: string) {
    super(message);
    this.name = 'AppError';
    this.category = category;
    this.code = code;
  }
}

export const isAppError = (error: unknown): error is AppError => error instanceof AppError;

export const statusOf = (error: AppError): number => STATUS[error.category];

/** An error as a log line may hold it: its kind and message, never a value it carried. */
export function describeError(error: unknown): { error: string; message: string } {
  if (error instanceof Error) return { error: error.name, message: error.message };
  return { error: typeof error, message: 'not an Error' };
}
