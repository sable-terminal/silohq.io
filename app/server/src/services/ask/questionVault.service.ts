// Where an Ask question is kept (spec 36.8; design: workspace.ask_turns.question). The
// question is a record value: it may be kept only sealed with AES-256-GCM under the
// organisation's data key, and only the credential service seals (spec 61.3, the single
// mediator): sealedQuestions asks it to, bound to the turn's row, so a sealed question moved
// to another turn does not open. questionsNotKept keeps none (the question column reads as
// purged from the start), for a build without the credential service. Nothing else about a
// turn depends on the question.
//
// D386: Silo's AI's reply, where a message was not a question over the data, is kept the same
// way (its own column, purged with the question); and both are opened again for their asker
// alone, to show the conversation and to give the model what was said.
//
// D418: the words of what Ask made (an artifact version's title and text) are kept the same way,
// bound to their version's row.

import { openRecordValues, sealRecordValues } from '../../contracts/credential/recordValue.contract.ts';
import type { ServiceClient } from '../../infra/serviceClient.infra.ts';
import { uuidv7 } from '../../utils/id.util.ts';

/** computation (ENG-625): what a computed answer ran, sealed as the question is. */
export type VaultColumn = 'question' | 'reply' | 'computation';

export interface QuestionVault {
  /** The sealed question (or reply), bound to its turn, or null when questions are not kept. */
  seal(input: { organisationId: string; threadId: string; turnId: string; question: string; column?: VaultColumn | undefined }): Promise<Buffer | null>;
  /** Sealed questions and replies opened, in order; null where one is not kept. */
  open(organisationId: string, items: readonly { turnId: string; column: VaultColumn; sealed: Buffer | null }[]): Promise<(string | null)[]>;
  /** D418: an artifact version's words, sealed bound to the version, or null when nothing is kept. */
  sealTexts(input: { organisationId: string; versionId: string; texts: string }): Promise<Buffer | null>;
  /** D418: artifact versions' words opened, in order; null where none is kept. */
  openTexts(organisationId: string, items: readonly { versionId: string; sealed: Buffer | null }[]): Promise<(string | null)[]>;
}

const ARTIFACT_TEXTS = (versionId: string) => ({ table: 'workspace.ask_artifact_versions', id: versionId, column: 'texts' });

export const questionsNotKept: QuestionVault = {
  async seal() {
    return null;
  },
  async open(_organisationId, items) {
    return items.map(() => null);
  },
  async sealTexts() {
    return null;
  },
  async openTexts(_organisationId, items) {
    return items.map(() => null);
  },
};

/** Questions sealed by the credential service under the organisation's data key, bound to their turn. */
export function sealedQuestions(services: ServiceClient): QuestionVault {
  return {
    async seal({ organisationId, turnId, question, column = 'question' }) {
      const out = await services.call(sealRecordValues, {
        body: { items: [{ binding: { table: 'workspace.ask_turns', id: turnId, column }, value: Buffer.from(question, 'utf8').toString('base64') }] },
      }, { request: { organisationId }, correlationId: uuidv7() });
      return Buffer.from(out.items[0]!, 'base64');
    },
    async open(organisationId, items) {
      const kept = items.map((x, i) => ({ ...x, i })).filter((x) => x.sealed !== null);
      const opened: (string | null)[] = items.map(() => null);
      for (let at = 0; at < kept.length; at += 5_000) {
        const part = kept.slice(at, at + 5_000);
        const out = await services.call(openRecordValues, {
          body: { items: part.map((x) => ({ binding: { table: 'workspace.ask_turns', id: x.turnId, column: x.column }, sealed: x.sealed!.toString('base64') })) },
        }, { request: { organisationId }, correlationId: uuidv7() });
        part.forEach((x, n) => { opened[x.i] = Buffer.from(out.items[n]!, 'base64').toString('utf8'); });
      }
      return opened;
    },
    async sealTexts({ organisationId, versionId, texts }) {
      const out = await services.call(sealRecordValues, {
        body: { items: [{ binding: ARTIFACT_TEXTS(versionId), value: Buffer.from(texts, 'utf8').toString('base64') }] },
      }, { request: { organisationId }, correlationId: uuidv7() });
      return Buffer.from(out.items[0]!, 'base64');
    },
    async openTexts(organisationId, items) {
      const kept = items.map((x, i) => ({ ...x, i })).filter((x) => x.sealed !== null);
      const opened: (string | null)[] = items.map(() => null);
      for (let at = 0; at < kept.length; at += 5_000) {
        const part = kept.slice(at, at + 5_000);
        const out = await services.call(openRecordValues, {
          body: { items: part.map((x) => ({ binding: ARTIFACT_TEXTS(x.versionId), sealed: x.sealed!.toString('base64') })) },
        }, { request: { organisationId }, correlationId: uuidv7() });
        part.forEach((x, n) => { opened[x.i] = Buffer.from(out.items[n]!, 'base64').toString('utf8'); });
      }
      return opened;
    },
  };
}
