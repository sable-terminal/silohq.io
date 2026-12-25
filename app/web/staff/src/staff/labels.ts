// What the staff console calls the states it shows (ENG-745), with each one's tone.

import type { Tone } from '../../../src/components/badge.component.tsx';

export const BILLING: Readonly<Record<string, { label: string; tone: Tone }>> = {
  active: { label: 'Active', tone: 'ok' }, past_due: { label: 'Payment overdue', tone: 'warn' }, suspended: { label: 'Suspended', tone: 'danger' },
  cancelled: { label: 'Cancelled', tone: 'neutral' },
};

export const CONTRACT: Readonly<Record<string, { label: string; tone: Tone }>> = {
  draft: { label: 'Draft', tone: 'neutral' }, awaiting_margin_approval: { label: 'Awaiting margin approval', tone: 'warn' },
  active: { label: 'Active', tone: 'ok' }, expired: { label: 'Expired', tone: 'neutral' }, terminated: { label: 'Ended', tone: 'neutral' },
};

export const ENQUIRY: Readonly<Record<string, { label: string; tone: Tone }>> = {
  new: { label: 'New', tone: 'info' }, contacted: { label: 'Contacted', tone: 'warn' }, closed: { label: 'Closed', tone: 'neutral' },
};

/** Pounds, as a contract writes them ("30000.00"), with the pence when there are any. */
export const pounds = (amount: string | number): string =>
  new Intl.NumberFormat('en-GB', { style: 'currency', currency: 'GBP', maximumFractionDigits: Number(amount) % 1 === 0 ? 0 : 2 }).format(Number(amount));

/** A fraction as a percentage, to one place: 0.4123 is 41.2%. */
export const percent = (fraction: string | number): string => `${(Number(fraction) * 100).toFixed(1)}%`;
