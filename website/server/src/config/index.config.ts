// The server's configuration, read once from the environment and checked. A problem is named
// by its variable, never with its value.

import { z } from 'zod';

const environment = z.object({
  HTTP_HOST: z.string().min(1).default('127.0.0.1'),
  HTTP_PORT: z.coerce.number().int().min(0).max(65_535).default(4300),
  HTTP_DRAIN_SECONDS: z.coerce.number().int().min(0).max(300).default(10),
});

export interface Config {
  http: { host: string; port: number; drainSeconds: number };
}

export class ConfigError extends Error {
  readonly problems: string[];

  constructor(problems: string[]) {
    super(`configuration refused: ${problems.join('; ')}`);
    this.name = 'ConfigError';
    this.problems = problems;
  }
}

export function loadConfig(source: Record<string, string | undefined> = process.env): Config {
  const parsed = environment.safeParse(source);
  if (!parsed.success) {
    throw new ConfigError(parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`));
  }
  const env = parsed.data;
  return { http: { host: env.HTTP_HOST, port: env.HTTP_PORT, drainSeconds: env.HTTP_DRAIN_SECONDS } };
}
