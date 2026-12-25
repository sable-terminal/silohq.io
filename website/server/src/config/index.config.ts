// The server's configuration, read once from the environment and checked. A problem is named by its variable, never
// with its value.

import { z } from 'zod';

const optional = z.string().trim().min(1).optional();

const WEEKDAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;

/** The team's hosts, each with their own (free) Cal.com account: a JSON list, kept as one secret. */
const calcomHosts = z.string().transform((raw, ctx) => {
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    ctx.addIssue({ code: 'custom', message: 'JSON: [{"key":"tommy","apiKey":"cal_live_…","eventTypeId":123}, …]' });
    return z.NEVER;
  }
}).pipe(z.array(z.object({
  key: z.string().regex(/^[a-z][a-z0-9-]{0,39}$/, 'a short lower-case key, such as tommy'),
  apiKey: z.string().min(1),
  eventTypeId: z.number().int().positive(),
})).min(1).refine((hosts) => new Set(hosts.map((h) => h.key)).size === hosts.length, 'each host key once'));

const isTimeZone = (zone: string): boolean => {
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
};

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
  /** How long enquiries and consultations are kept after the last contact, as the privacy notice says (ENG-582). */
  RETENTION_MONTHS: z.coerce.number().int().min(1).max(120).default(24),

  /** Who is told of each enquiry, and how. Unset: enquiries are kept, nobody is emailed (said at start). */
  SMTP_HOST: optional,
  SMTP_PORT: z.coerce.number().int().min(1).max(65_535).default(587),
  SMTP_SECURITY: z.enum(['starttls', 'tls', 'none']).default('starttls'),
  SMTP_USER: optional,
  SMTP_PASSWORD: optional,
  ENQUIRY_FROM: z.email().optional(),
  ENQUIRY_TO: z.email().optional(),

  /**
   * Consultations: the hosts and their Cal.com accounts (key, API key, the consultation event type's id), as JSON.
   * Unset: the booking page says online booking is not open yet.
   */
  CALCOM_HOSTS: calcomHosts.optional(),
  CALCOM_API_URL: z.url().default('https://api.cal.com/v2'),
  /** Where a person manages their booking (Cal.com's web app). */
  CALCOM_APP_URL: z.url().default('https://app.cal.com'),
  /** The secret Cal.com signs its booking events with; unset, cancellations and reschedules are not taken. */
  CALCOM_WEBHOOK_SECRET: optional,
  /** The weekdays consultations are offered on, whatever the provider offers. */
  CONSULTATION_DAYS: z.string().default('mon,tue,fri')
    .transform((v) => v.split(',').map((d) => d.trim().toLowerCase()).filter((d) => d !== ''))
    .refine((days) => days.length > 0 && days.every((d) => (WEEKDAYS as readonly string[]).includes(d)), 'weekdays as mon,tue,wed,thu,fri,sat,sun'),
  /** The time zone those days are counted in. */
  CONSULTATION_TIME_ZONE: z.string().default('Europe/London').refine(isTimeZone, 'a time zone such as Europe/London'),
  CONSULTATION_WEEKS_AHEAD: z.coerce.number().int().min(1).max(12).default(4),
  /** Who is told of each consultation, comma-separated; the host is copied if not among them. Defaults to ENQUIRY_TO. */
  CONSULTATION_TO: z.string().optional()
    .transform((v) => v?.split(',').map((a) => a.trim()).filter((a) => a !== ''))
    .pipe(z.array(z.email('email addresses, comma-separated')).min(1).optional()),
  /** Bookings one network address may attempt in the window. */
  CONSULTATION_LIMIT: z.coerce.number().int().min(1).max(100).default(10),
  CONSULTATION_WINDOW_MINUTES: z.coerce.number().int().min(1).max(1_440).default(60),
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
  enquiries: { dbPath: string; databaseUrl: string | undefined; limit: number; windowMinutes: number; retentionMonths: number };
  /** Undefined: enquiries are kept but nobody is told by email. */
  mail: MailConfig | undefined;
  consultations: {
    /** Empty: online booking is not set up. */
    hosts: { key: string; apiKey: string; eventTypeId: number }[];
    apiUrl: string;
    appUrl: string;
    webhookSecret: string | undefined;
    days: string[];
    timeZone: string;
    weeksAhead: number;
    notifyTo: string | undefined;
    limit: number;
    windowMinutes: number;
  };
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
    enquiries: { dbPath: env.ENQUIRIES_DB_PATH, databaseUrl: env.ENQUIRIES_DATABASE_URL, limit: env.ENQUIRY_LIMIT, windowMinutes: env.ENQUIRY_WINDOW_MINUTES, retentionMonths: env.RETENTION_MONTHS },
    mail: env.SMTP_HOST === undefined ? undefined : {
      host: env.SMTP_HOST, port: env.SMTP_PORT, security: env.SMTP_SECURITY,
      auth: env.SMTP_USER === undefined || env.SMTP_PASSWORD === undefined ? undefined : { user: env.SMTP_USER, password: env.SMTP_PASSWORD },
      from: env.ENQUIRY_FROM!, to: env.ENQUIRY_TO!,
    },
    consultations: {
      hosts: env.CALCOM_HOSTS ?? [],
      apiUrl: env.CALCOM_API_URL,
      appUrl: env.CALCOM_APP_URL,
      webhookSecret: env.CALCOM_WEBHOOK_SECRET,
      days: env.CONSULTATION_DAYS,
      timeZone: env.CONSULTATION_TIME_ZONE,
      weeksAhead: env.CONSULTATION_WEEKS_AHEAD,
      notifyTo: env.CONSULTATION_TO?.join(', ') ?? env.ENQUIRY_TO,
      limit: env.CONSULTATION_LIMIT,
      windowMinutes: env.CONSULTATION_WINDOW_MINUTES,
    },
  };
}
