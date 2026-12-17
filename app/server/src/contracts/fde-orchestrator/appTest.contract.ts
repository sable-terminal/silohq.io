// ENG-628: an app test, as the cell's browser runs it (infra/appTests.infra.ts): who operates the app, the steps a
// person would take on its page, and what must follow. General: the steps name what a person sees (a button by its
// name, a field by its label, text on the page), never how the app is built, so the same test runs against any app
// and again after it changes. The assurance FDE writes them for a use case's app pieces (ENG-627's independence holds:
// it sees the page as a person does, never the builder's plan); regression tests are kept the same way.

import { z } from 'zod';
import { testIdentityLabel } from '../auth/testMembers.contract.ts';

export const TARGET_ROLES = ['button', 'link', 'tab', 'checkbox', 'radio', 'combobox', 'textbox', 'menuitem', 'option', 'row', 'cell', 'heading'] as const;

/** Something on the page, as a person finds it: by role and name, by a field's label, or by its text. */
export const appTestTarget = z.strictObject({
  role: z.enum(TARGET_ROLES).optional(),
  name: z.string().trim().min(1).max(200).optional(),
  label: z.string().trim().min(1).max(200).optional(),
  text: z.string().trim().min(1).max(200).optional(),
}).refine((t) => t.label !== undefined || t.text !== undefined || (t.role !== undefined && t.name !== undefined),
  'a target is a field\'s label, text on the page, or a role with its name');
export type AppTestTarget = z.infer<typeof appTestTarget>;

export const appTestStep = z.discriminatedUnion('do', [
  z.strictObject({ do: z.literal('click'), target: appTestTarget }),
  z.strictObject({ do: z.literal('fill'), target: appTestTarget, value: z.string().max(1_000) }),
  z.strictObject({ do: z.literal('choose'), target: appTestTarget, option: z.string().trim().min(1).max(200) }),
  z.strictObject({ do: z.literal('see'), text: z.string().trim().min(1).max(200) }),
  z.strictObject({ do: z.literal('not_see'), text: z.string().trim().min(1).max(200) }),
]);
export type AppTestStep = z.infer<typeof appTestStep>;

/**
 * What must follow the steps.
 * - proposal: the identity proposed an Action (of this type, where named) whose values hold what the steps entered.
 * - refused: the identity is refused: the app does not open for it, or the step that would act is blocked, saying why;
 *   and nothing is proposed.
 * - shown: the steps' text is all there, and nothing is proposed.
 */
export const appTestExpectation = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('proposal'), actionTypeId: z.uuid().optional(), containing: z.array(z.string().max(1_000)).max(20).optional() }),
  z.strictObject({ kind: z.literal('refused') }),
  z.strictObject({ kind: z.literal('shown') }),
]);
export type AppTestExpectation = z.infer<typeof appTestExpectation>;

export const appTest = z.strictObject({
  /** Who operates it: a label, and the roles it holds (the organisation's roles, by id; never one that authorises). */
  as: z.strictObject({ label: testIdentityLabel, roleIds: z.array(z.uuid()).max(10) }),
  steps: z.array(appTestStep).max(30),
  expect: appTestExpectation,
});
export type AppTest = z.infer<typeof appTest>;

/** How an app test can fail, for the repair it asks for and the words a person reads. */
export const APP_TEST_FAILURES = ['not_found', 'disabled', 'no_effect', 'wrong_effect', 'not_refused', 'page_error', 'left_app', 'not_shown', 'unavailable'] as const;
export type AppTestFailure = (typeof APP_TEST_FAILURES)[number];

export const appTestStepResult = z.object({
  /** What the step did, in words. */
  did: z.string(),
  outcome: z.enum(['done', 'failed', 'refused', 'skipped']),
  detail: z.string().nullable(),
  /** Its screenshot's name in the run's evidence, where one was kept. */
  screenshot: z.string().nullable(),
});
export type AppTestStepResult = z.infer<typeof appTestStepResult>;
