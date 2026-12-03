// Compile (spec 26; decision 2026-11-15): how many object types a question is compiled against
// when the reader's vocabulary is larger, chosen by description embeddings (schema linking),
// before widening once to the whole vocabulary where the narrowed one cannot answer. And whether a question asked again
// unchanged (the same words, the same vocabulary) reuses the plan the model gave it, for some hours (D413: the same
// question, the same answer); on unless a test scripts different replies to one question.

import { z } from 'zod';
import { parseSection, read, zBool, zPositiveInt, type Env } from './env.config.ts';

const schema = z.object({ narrowTypes: zPositiveInt(1_000).default(20), keepPlans: zBool.default(true) });

export type CompileConfig = z.output<typeof schema>;

export function loadCompileConfig(env: Env, problems: string[]): CompileConfig | undefined {
  return parseSection(schema, { narrowTypes: read(env, 'COMPILE_NARROW_TYPES'), keepPlans: read(env, 'COMPILE_KEEP_PLANS') },
    { narrowTypes: 'COMPILE_NARROW_TYPES', keepPlans: 'COMPILE_KEEP_PLANS' }, problems);
}
