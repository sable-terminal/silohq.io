// A finding's next step (ENG-561), in words: what is left to do about it and who does it. A finding with no fix yet is
// fixed by asking the AI engineer ("Fix it"); one with a fix shows where the fix stands: questions the AI engineer is waiting on,
// the build, the figures to check, its proposals to decide, done, or stopped. Pure: the page says it, the person acts.

import type { Output } from '../../api/client.api.ts';
import { plural } from '../../utils/format.util.ts';

export type FindingFix = Output<'listFindingFixes'>['fixes'][number]['useCase'];
type Piece = FindingFix['pieces'][number];

export type NextKind = 'fix' | 'ask' | 'answer' | 'build' | 'check' | 'decide' | 'wait' | 'fixed' | 'stopped';

export interface NextStep {
  kind: NextKind;
  /** Short, for a list row or a button: "Answer 2 questions". */
  label: string;
  /** What it means, in a sentence. */
  detail: string;
  /** Whether the reader is the one to act (else it waits on someone or on Silo). */
  yours: boolean;
}

export interface Reader {
  membershipId: string | undefined;
  /** May ask the AI engineer for a fix: it sees the AI engineer and the organisation has an engagement running. */
  canFix: boolean;
  nameOf: (membershipId: string | null) => string;
}

const UNDECIDED: ReadonlySet<string> = new Set(['pending', 'deferred']);
const ACCEPTED: ReadonlySet<string> = new Set(['accepted', 'accepted_edited']);

/** A proposal still to be decided. */
export const undecided = (p: Piece): boolean => p.proposalId !== null && p.proposalStatus !== null && UNDECIDED.has(p.proposalStatus);

const names = (ids: readonly string[], reader: Reader): string => {
  const said = [...new Set(ids)].map((id) => reader.nameOf(id));
  return said.length <= 1 ? (said[0] ?? 'someone') : `${said.slice(0, -1).join(', ')} and ${said[said.length - 1]}`;
};

function noFix(reader: Reader, again: boolean): NextStep {
  return reader.canFix
    ? { kind: 'fix', yours: true, label: again ? 'Have it fixed again' : 'Have it fixed',
      detail: `${again ? 'Nothing the last fix proposed was accepted. ' : ''}The AI engineer works out a fix for every record this can happen to: it asks what it cannot know, then proposes an app that tracks it and the Actions that fix it, for you to accept.` }
    : { kind: 'ask', yours: true, label: 'Ask about it', detail: 'Ask Silo what is behind it. Someone who can use the AI engineer can have it fixed.' };
}

/** The finding's next step, from its fix (if one was asked for) and who is reading. */
export function nextStepOf(fix: FindingFix | undefined, reader: Reader): NextStep {
  if (fix === undefined || fix.status === 'abandoned') return noFix(reader, false);
  const mine = reader.membershipId !== undefined && fix.requestedBy === reader.membershipId;
  const open = (...phases: FindingFix['questions'][number]['phase'][]) => fix.questions.filter((q) => phases.includes(q.phase) && q.status === 'open');
  const forMe = (qs: FindingFix['questions']) => qs.filter((q) => q.askedOf === reader.membershipId || mine);
  switch (fix.status) {
    case 'compiling':
      return { kind: 'wait', yours: false, label: 'Being worked out', detail: 'The AI engineer is reading it against your systems. Its questions come here.' };
    case 'asking': {
      const asked = open('before_build');
      const theirs = forMe(asked);
      // ENG-626: what the fix must do, confirmed by the person who asked for it before anything is built.
      const toConfirm = fix.requirements.filter((r) => r.status === 'proposed').length;
      if (theirs.length > 0) return { kind: 'answer', yours: true, label: `Answer ${plural(theirs.length, 'question')}`, detail: 'The AI engineer needs these answered to build the fix.' };
      if (toConfirm > 0 && mine) return { kind: 'answer', yours: true, label: `Confirm what it must do (${toConfirm})`, detail: 'Read what the fix must do, change or withdraw any that is not right, then confirm. Nothing is built before.' };
      return asked.length > 0
        ? { kind: 'wait', yours: false, label: `Waiting for ${names(asked.map((q) => q.askedOf), reader)}`, detail: 'They are asked what the AI engineer cannot work out for itself.' }
        : { kind: 'wait', yours: false, label: `Waiting for ${reader.nameOf(fix.requestedBy)}`, detail: 'They confirm what the fix must do before it is built.' };
    }
    case 'ready':
      return mine
        ? { kind: 'build', yours: true, label: 'Build the fix', detail: 'Every question is answered. It drafts each piece, tries it, and checks its figures with you before proposing anything.' }
        : { kind: 'wait', yours: false, label: `Ready for ${reader.nameOf(fix.requestedBy)} to build`, detail: 'Every question is answered; the person who asked for the fix builds it.' };
    case 'building':
    case 'assuring':
    case 'verifying':
    case 'repairing':
    case 'presenting':
      return { kind: 'wait', yours: false, label: 'Being built', detail: 'The AI engineer is drafting and trying each piece. Nothing changes in your systems until someone accepts it.' };
    case 'confirming': {
      const checks = open('figure', 'acceptance');
      const theirs = forMe(checks);
      const figuresOnly = theirs.every((q) => q.phase === 'figure');
      return theirs.length > 0
        ? { kind: 'check', yours: true, label: figuresOnly ? `Check ${plural(theirs.length, 'figure')}` : `Check what it built (${theirs.length})`,
          detail: figuresOnly ? 'Say whether each figure it worked out is right before it proposes anything.'
            : 'Say whether each figure it worked out is right, and whether what it built does what it must, before it proposes anything.' }
        : { kind: 'wait', yours: false, label: `Waiting for ${names(checks.map((q) => q.askedOf), reader)}`, detail: 'They are checking what the fix built.' };
    }
    case 'blocked':
      // ENG-626: the release check held it back: nothing is proposed as finished until what it must do is done.
      return mine
        ? { kind: 'build', yours: true, label: 'Held back: see why', detail: 'Not everything the fix must do is done. Build it again, or change, withdraw or waive a requirement, with your reason.' }
        : { kind: 'wait', yours: false, label: 'Held back', detail: `Not everything the fix must do is done; ${reader.nameOf(fix.requestedBy)} decides what happens next.` };
    case 'presented': {
      const left = fix.pieces.filter(undecided);
      if (left.length > 0) return { kind: 'decide', yours: true, label: `Decide the fix (${left.length})`, detail: `${plural(left.length, 'proposal')} to accept or reject. Nothing changes until one is accepted.` };
      if (fix.pieces.some((p) => p.proposalStatus !== null && ACCEPTED.has(p.proposalStatus))) {
        return { kind: 'fixed', yours: false, label: 'Fixed', detail: 'What was accepted is in place. Silo\'s next scan says whether this is still found.' };
      }
      return noFix(reader, true);
    }
    case 'failed':
      return { kind: 'stopped', yours: true, label: 'The fix stopped', detail: `${fix.failure ?? 'Something went wrong'}. Ask for it again, or ask Silo about it.` };
  }
}
