// Sending an enquiry to the website server (POST /api/v1/enquiries, proxied by Next to the server). Every outcome is
// named, so the form can always tell the person what happened: sent (with a reference), a field to fix, too many, or
// not sent at all.

export type Interest = 'demonstration' | 'pilot' | 'other';

export interface Enquiry {
  name: string;
  email: string;
  company: string;
  role: string;
  interest: Interest;
  message: string;
  /** The industry the person came from or chose (an industry page's name in the address), or empty. */
  industry: string;
  /** The hidden field people leave empty. */
  website: string;
}

export type EnquiryOutcome =
  | { kind: 'sent'; reference: string }
  | { kind: 'invalid'; fields: Partial<Record<keyof Enquiry, string>> }
  | { kind: 'too_many'; message: string }
  | { kind: 'failed' };

export async function sendEnquiry(enquiry: Enquiry): Promise<EnquiryOutcome> {
  let res: Response;
  try {
    res = await fetch('/api/v1/enquiries', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(enquiry),
    });
  } catch {
    return { kind: 'failed' };
  }
  const body = (await res.json().catch(() => undefined)) as
    | { reference?: string; error?: { category?: string; message?: string; fields?: { field: string; message: string }[] } }
    | undefined;
  if (res.status === 201 && typeof body?.reference === 'string') return { kind: 'sent', reference: body.reference };
  if (res.status === 400 && body?.error?.fields !== undefined) {
    const fields: Partial<Record<keyof Enquiry, string>> = {};
    for (const f of body.error.fields) fields[f.field as keyof Enquiry] = f.message;
    return { kind: 'invalid', fields };
  }
  if (res.status === 429) return { kind: 'too_many', message: body?.error?.message ?? 'We already have several enquiries from you.' };
  return { kind: 'failed' };
}
