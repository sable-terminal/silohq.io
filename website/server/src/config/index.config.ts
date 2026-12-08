// The server's configuration, read once from the environment and checked. A problem is named by its variable, never
// with its value.

import { z } from 'zod';

const optional = z.string().trim().min(1).optional();

const environment = z.object({
  HTTP_HOST: z.string().min(1).default('127.0.0.1'),
  HTTP_PORT: z.coerce.number().int().min(0).max(65_535).default(4300),
  HTTP_DRAIN_SECONDS: z.coerce.number().int().min(0).max(300).default(10),
  /** Proxies in front of the server (the website's own Next server is one): how many X-Forwarded-For hops to trust. */
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(5).default(1),

  /** Where enquiries are kept on a person's machine (SQLite). Must be on storage that survives a restart or a redeploy. */
  ENQUIRIES_DB_PATH: z.string().min(1).default('data/enquiries.sqlite'),
  /** Hosted: a Postgres database for enquiries (a container's own disk does not survive a redeploy). Set, it is used. */
  ENQUIRIES_DATABASE_URL: z.string().regex(/^postgres(ql)?:\/\//, 'a postgres:// address').optional(),
  /** Enquiries one address may send in ENQUIRY_WINDOW_MINUTES. */
  ENQUIRY_LIMIT: z.coerce.number().int().min(1).max(100).default(5),
  ENQUIRY_WINDOW_MINUTES: z.coerce.number().int().min(1).max(1_440).default(60),

  /** Who is told of each enquiry, and how. Unset: enquiries are kept, nobody is emailed (said at start). */
  SMTP_HOST: optional,
  SMTP_PORT: z.coerce.number().int().min(1).max(65_535).default(587),
  SMTP_SECURITY: z.enum(['starttls', 'tls', 'none']).default('starttls'),
  SMTP_USER: optional,
  SMTP_PASSWORD: optional,
  ENQUIRY_FROM: z.email().optional(),
  ENQUIRY_TO: z.email().optional(),
}).superRefine((env, ctx) => {
  const smtp = env.SMTP_HOST !== undefined;
  for (const name of ['ENQUIRY_FROM', 'ENQUIRY_TO'] as const) {
    if (smtp && env[name] === undefined) ctx.addIssue({ code: 'custom', path: [name], message: 'required when SMTP_HOST is set' });
  }
  if ((env.SMTP_USER === undefined) !== (env.SMTP_PASSWORD === undefined)) {
    ctx.addIssue({ code: 'custom', path: ['SMTP_PASSWORD'], message: 'SMTP_USER and SMTP_PASSWORD come together' });
  }
});

export interface MailConfig {
  host: string;
  port: number;
  security: 'starttls' | 'tls' | 'none';
  auth: { user: string; password: string } | undefined;
  from: string;
  to: string;
}

export interface Config {
  http: { host: string; port: number; drainSeconds: number; trustProxyHops: number };
  /** databaseUrl: Postgres, used where set; else the SQLite file at dbPath. */
  enquiries: { dbPath: string; databaseUrl: string | undefined; limit: number; windowMinutes: number };
  /** Undefined: enquiries are kept but nobody is told by email. */
  mail: MailConfig | undefined;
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
  return {
    http: { host: env.HTTP_HOST, port: env.HTTP_PORT, drainSeconds: env.HTTP_DRAIN_SECONDS, trustProxyHops: env.TRUST_PROXY_HOPS },
    enquiries: { dbPath: env.ENQUIRIES_DB_PATH, databaseUrl: env.ENQUIRIES_DATABASE_URL, limit: env.ENQUIRY_LIMIT, windowMinutes: env.ENQUIRY_WINDOW_MINUTES },
    mail: env.SMTP_HOST === undefined ? undefined : {
      host: env.SMTP_HOST, port: env.SMTP_PORT, security: env.SMTP_SECURITY,
      auth: env.SMTP_USER === undefined || env.SMTP_PASSWORD === undefined ? undefined : { user: env.SMTP_USER, password: env.SMTP_PASSWORD },
      from: env.ENQUIRY_FROM!, to: env.ENQUIRY_TO!,
    },
  };
}
