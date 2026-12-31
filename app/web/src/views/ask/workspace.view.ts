// WS1 (8 Dec 2026): an Ask thread as a workspace, named by what it holds: its kind, then what makes it that kind.

export type ThreadWorkspace = {
  kind: 'action' | 'simulation' | 'work' | 'report' | 'investigation' | 'analysis' | 'conversation';
  answers: number; findings: number; scenarios: number; proposals: number; documents: number; kept: number; work: number;
};

const KIND: Record<ThreadWorkspace['kind'], string> = {
  action: 'Action', simulation: 'Simulation', work: 'Work', report: 'Report', investigation: 'Investigation', analysis: 'Analysis', conversation: 'Conversation',
};
const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** "Investigation · 4 findings": the kind, and the count that makes it that kind (a conversation, the kind alone). */
export function workspaceWords(w: ThreadWorkspace): string {
  const detail = w.kind === 'action' ? count(w.proposals, 'change proposed', 'changes proposed')
    : w.kind === 'simulation' ? count(w.scenarios, 'simulation', 'simulations')
      : w.kind === 'work' ? count(w.work, 'piece of work', 'pieces of work')
        : w.kind === 'report' ? count(w.documents + w.kept, 'document', 'documents')
          : w.kind === 'investigation' ? count(w.findings, 'finding', 'findings')
            : w.kind === 'analysis' ? count(w.answers, 'answer', 'answers') : '';
  return detail === '' ? KIND[w.kind] : `${KIND[w.kind]} · ${detail}`;
}

/**
 * WS2: a conversation composed into a board by the app builder (a closed catalogue of components, every figure a live
 * read): what was asked, in the person's words, and what the board is for. At most 2,000 characters, as the builder takes.
 */
export function composeFromAsk(title: string, questions: readonly string[]): string {
  const head = `A workspace for "${title}", to act on it rather than read about it. What was asked:`;
  const tail = 'Compose what helps someone act on this: the figures that matter, the records behind them, how they connect, and the Actions to take on them.';
  const lines: string[] = [];
  for (const [i, q] of questions.map((x) => x.trim()).filter((x) => x !== '').entries()) {
    const line = `${i + 1}. ${q}`;
    if ([head, ...lines, line, tail].join('\n').length > 2_000) break;
    lines.push(line);
  }
  return [head, ...lines, tail].join('\n').slice(0, 2_000);
}
