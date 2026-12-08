// The consultation endpoints of the website server (proxied by Next): the times that can be booked, and booking one.
// Every outcome is named, so the page can always say what happened; a booking is only ever shown as made when the
// server says the scheduling provider took it.

export interface Slot {
  start: string;
  end: string;
}

export interface Slots {
  timeZone: string;
  durationMinutes: number;
  days: string[];
  slots: Slot[];
}

export interface ConsultationDetails {
  name: string;
  email: string;
  company: string;
  jobTitle: string;
  topic: string;
  message: string;
}

export interface BookingRequest extends ConsultationDetails {
  start: string;
  timeZone: string;
  industry: string;
  originPage?: string | undefined;
  campaign?: Partial<Record<'source' | 'medium' | 'campaign' | 'term' | 'content', string>> | undefined;
  marketingConsent: boolean;
  website: string;
}

export interface Confirmation {
  reference: string;
  confirmed: boolean;
  start: string;
  end: string;
  durationMinutes: number;
  host: string | null;
  invitationTo: string;
  rescheduleUrl: string;
  cancelUrl: string;
}

type Failure =
  | { kind: 'not_set_up' }
  | { kind: 'failed' };

export type SlotsOutcome = { kind: 'slots'; slots: Slots } | Failure;

export type BookingOutcome =
  | { kind: 'booked'; confirmation: Confirmation }
  | { kind: 'invalid'; fields: Partial<Record<string, string>> }
  | { kind: 'already_booked'; message: string }
  | { kind: 'slot_unavailable' }
  | { kind: 'too_many'; message: string }
  | Failure;

type ErrorBody = { error?: { code?: string; message?: string; fields?: { field: string; message: string }[] } };

async function read(res: Response): Promise<unknown> {
  return res.json().catch(() => undefined);
}

export async function getSlots(from: string, to: string): Promise<SlotsOutcome> {
  try {
    const res = await fetch(`/api/v1/consultations/slots?${new URLSearchParams({ from, to })}`, { cache: 'no-store' });
    const body = await read(res);
    if (res.ok) return { kind: 'slots', slots: body as Slots };
    if ((body as ErrorBody | undefined)?.error?.code === 'consultation.not_set_up') return { kind: 'not_set_up' };
    return { kind: 'failed' };
  } catch {
    return { kind: 'failed' };
  }
}

export async function bookConsultation(request: BookingRequest): Promise<BookingOutcome> {
  let res: Response;
  try {
    res = await fetch('/api/v1/consultations', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(request) });
  } catch {
    return { kind: 'failed' };
  }
  const body = (await read(res)) as (Confirmation & ErrorBody) | undefined;
  if (res.status === 201 && typeof body?.reference === 'string') return { kind: 'booked', confirmation: body };
  const code = body?.error?.code;
  if (code === 'consultation.already_booked') return { kind: 'already_booked', message: body?.error?.fields?.[0]?.message ?? 'This email address already has a consultation booked.' };
  if (code === 'consultation.slot_unavailable' || code === 'consultation.time_not_offered') return { kind: 'slot_unavailable' };
  if (code === 'consultation.not_set_up') return { kind: 'not_set_up' };
  if (res.status === 429) return { kind: 'too_many', message: body?.error?.message ?? 'Too many attempts from here.' };
  if (res.status === 400 && body?.error?.fields !== undefined) {
    const fields: Partial<Record<string, string>> = {};
    for (const f of body.error.fields) fields[f.field] = f.message;
    return { kind: 'invalid', fields };
  }
  return { kind: 'failed' };
}
