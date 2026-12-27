// ENG-787: how hard a question is, judged before the first model call from what Silo already knows: the question's own
// words and the vocabulary it was narrowed to. Pure, and no model is asked. At medium effort a hard question goes to the
// strongest route first instead of failing on the fast one and being sent on; an easy one stays on the fast route. A
// plan the first route gets wrong still goes to the strongest (escalation stays the safety net).
//
// The signals are the shapes the ENG-783 proof found the fast model getting wrong, said generally (never a benchmark's
// words): two fields of one record compared, a "never" or "without", a share, a condition on a total, days worked out
// between dates, a value worked out from a quantity and a price, two questions in one, and a question reaching across
// several kinds of record or several systems.

import type { ReaderAccess } from '../planner/access.service.ts';

export type DifficultySignal = 'two_fields' | 'negation' | 'share' | 'condition_on_total' | 'dates_worked_out' | 'value_worked_out'
  | 'two_questions' | 'many_types' | 'across_systems';

export interface Difficulty {
  level: 'easy' | 'hard';
  signals: DifficultySignal[];
}

const SIGNALS: readonly [DifficultySignal, RegExp][] = [
  // "arrived later than expected", "less stock on hand than their reorder level", "past their due date", "after the date we promised"
  ['two_fields', /\b(later|earlier|sooner|more|less|fewer|higher|lower|greater|bigger|smaller|longer|shorter)\b[^.?]{0,40}?\bthan\s+(its|their|the)\b|\b(before|after|above|below|over|under|past|exceed(?:s|ed|ing)?|within|beyond)\s+(its|their)\b|\b(before|after|past)\s+the\s+(date|day|time|deadline)\b|\bon or (before|after)\s+(its|their|the)\b|\bthan\s+(expected|promised|planned|agreed|scheduled|budgeted|quoted)\b/i],
  // "never invoiced", "without a contract", "not placed an order", "no service job"
  ['negation', /\b(never|without|none|no longer|not yet|not been|not ever|haven'?t|hasn'?t|didn'?t|isn'?t|aren'?t|wasn'?t|weren'?t)\b|\bnot\s+\w+ed\b|\bno\s+(?!more\b|less\b|later\b|earlier\b|one\b)\w+/i],
  // "what percentage", "the share", "rate of" (a number with a percent is a value compared with, not a share)
  ['share', /\b(percentage|per cent|proportion|what share|share of|rate of|ratio)\b|\bwhat\s+%/i],
  // "late more than 3 times", "at least twice": a condition on how often, a group's total, not a record's value
  ['condition_on_total', /\b(more|fewer|less)\s+than\s+(\d[\d,]*|once|twice)\s+times?\b|\bat\s+(least|most)\s+(\d[\d,]*\s+times|once|twice)\b/i],
  // "days late", "overdue", "on time", "lead time", "how long"
  ['dates_worked_out', /\b\d*\s*days?\s+(late|early|overdue|between|since|until|after|before)\b|\b(overdue|on time|how long|turnaround|lead time)\b|\blate\b/i],
  // "the total value of everything ordered", "what did we spend": a value from a quantity and a price
  ['value_worked_out', /\b(total value|value of|worth of|spend|spent|cost of (the )?(parts|lines|items|goods)|at (their|its) (unit )?price)\b/i],
  // two questions in one: "which ..., and how many ...?"
  ['two_questions', /\?.+\?|,?\s+and\s+(how many|how much|which|what|who|when|where)\b/i],
];

/** How many of the vocabulary's types the question names (by name, display name or plural), and from how many systems. */
function reach(question: string, access: ReaderAccess): { types: number; systems: number } {
  const words = ` ${question.toLowerCase().replace(/[^a-z0-9]+/g, ' ')} `;
  const named = [...access.types.values()].filter((t) => {
    const names = [t.type.apiName.replace(/_/g, ' '), t.type.displayName, t.type.pluralName].map((x) => x.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim());
    return names.some((n) => n.length > 2 && words.includes(` ${n} `));
  });
  const systems = new Set(named.flatMap((t) => t.type.contributingObjects.map((c) => c.connectionId)));
  return { types: named.length, systems: systems.size };
}

/** The question's difficulty: hard where any signal is present. */
export function difficultyOf(question: string, access: ReaderAccess): Difficulty {
  const signals: DifficultySignal[] = SIGNALS.filter(([, pattern]) => pattern.test(question)).map(([name]) => name);
  const { types, systems } = reach(question, access);
  if (types >= 3) signals.push('many_types');
  if (systems >= 2) signals.push('across_systems');
  return { level: signals.length > 0 ? 'hard' : 'easy', signals };
}
