// An enquiry as it is kept.

export type Interest = 'demonstration' | 'pilot' | 'other';

export interface Enquiry {
  id: string;
  receivedAt: string;
  name: string;
  email: string;
  company: string;
  role: string | null;
  interest: Interest;
  message: string | null;
  /** The industry it came from, as the site names it (such as "manufacturing"); null when none was given. */
  industry: string | null;
  notifiedAt: string | null;
  notifyAttempts: number;
  lastError: string | null;
}
