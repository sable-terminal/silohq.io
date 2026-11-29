// An email connection's messages (D351): each custom action's message, built from its inputs by
// the manifest's body (the text, or { subject, text }; by default each input as "name: value" on
// its own line), to the addresses its manifest names and no other. The cell's mail relay sends it
// (notify, sendConnectionEmail); a message the relay takes is applied, which does not confirm it
// was delivered or read, and once sent it cannot be recalled.

import type { WriteResult } from '../../../../contracts/connect-runtime/write.contract.ts';
import type { ManifestObject } from '../../../../contracts/connect/manifest.contract.ts';
import { compileExpression } from '../../../expression-evaluator/evaluator.service.ts';
import type { ReadContext } from '../../engine.service.ts';

export interface EmailWrite {
  key: string;
  identifier?: string | undefined;
  customAction?: string | undefined;
  values: Record<string, unknown>;
}

export interface EmailOutgoing {
  key: string;
  to: string[];
  cc: string[];
  subject: string;
  text: string;
}

const MAX_TEXT = 100_000;

/** Each operation's message, or why it cannot be sent. */
export async function emailMessages(ctx: ReadContext, object: ManifestObject, operations: readonly EmailWrite[], at: Date)
  : Promise<{ messages: EmailOutgoing[]; refused: Map<string, WriteResult> }> {
  const messages: EmailOutgoing[] = [];
  const refused = new Map<string, WriteResult>();
  for (const op of operations) {
    const declared = object.writes?.custom.find((c) => c.name === op.customAction);
    const fail = (code: string) => refused.set(op.key, { key: op.key, outcome: 'failed', identifier: op.identifier ?? null, error: { meaning: 'validation', code } });
    if (declared?.email === undefined) {
      fail('write.operation_undeclared');
      continue;
    }
    let subject = declared.email.subject;
    let text: string;
    if (declared.body === undefined) {
      text = Object.entries(op.values).map(([k, v]) => `${k}: ${v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v)}`).join('\n');
    } else {
      const value = await compileExpression('write.body', 'jsonata', declared.body.jsonata)
        .evaluate({ input: op.values, identifier: op.identifier ?? null, params: ctx.params }, at);
      if (typeof value === 'string') {
        text = value;
      } else if (value !== null && typeof value === 'object' && typeof (value as { text?: unknown }).text === 'string') {
        text = (value as { text: string }).text;
        const given = (value as { subject?: unknown }).subject;
        if (typeof given === 'string' && given.trim() !== '') subject = given.trim().slice(0, 200);
      } else {
        fail('write.email_body');
        continue;
      }
    }
    if (text.trim() === '' || text.length > MAX_TEXT) {
      fail(text.trim() === '' ? 'write.email_empty' : 'write.email_too_long');
      continue;
    }
    // A subject is one line: a line break in it would be a header.
    messages.push({ key: op.key, to: declared.email.to, cc: declared.email.cc, subject: subject.replace(/[\r\n]+/g, ' '), text });
  }
  return { messages, refused };
}

/** Each operation's outcome from what the relay said. */
export function emailResults(operations: readonly EmailWrite[], refused: ReadonlyMap<string, WriteResult>,
  sent: ReadonlyMap<string, { outcome: 'sent' | 'refused' | 'unavailable'; replyCode?: number | undefined }>): WriteResult[] {
  return operations.map((op) => {
    const before = refused.get(op.key);
    if (before !== undefined) return before;
    const answer = sent.get(op.key);
    const identifier = op.identifier ?? null;
    if (answer === undefined) return { key: op.key, outcome: 'not_attempted', identifier, error: null };
    if (answer.outcome === 'sent') return { key: op.key, outcome: 'applied', identifier, error: null, email: { accepted: true } };
    return {
      key: op.key, outcome: 'failed', identifier,
      error: answer.outcome === 'refused' ? { meaning: 'validation', code: 'email.relay_refused' } : { meaning: 'upstream', code: 'email.relay_unavailable' },
    };
  });
}
