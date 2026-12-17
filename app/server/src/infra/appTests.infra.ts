// ENG-628: one app test run in the cell's browser (browserRunner.infra.ts) as one test identity. General: it opens the
// page it is given with the identity's session, takes the steps a person would (by what they see: a button's name, a
// field's label, text), watches the page for its errors and for leaving the app, then asks its caller what the
// identity proposed and judges that against the test's expectation. It keeps the evidence: a screenshot at each step,
// the console's errors and a Playwright trace, against the exact app version its caller names.
//
// It holds no app's checks; its user says what the app is, who operates it and what must follow.

import { randomBytes } from 'node:crypto';
import { readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { BrowserContext, Frame, Locator, Page } from 'playwright-core';
import type { AppTest, AppTestFailure, AppTestStep, AppTestStepResult, AppTestTarget } from '../contracts/fde-orchestrator/appTest.contract.ts';
import type { BrowserRun } from './browserRunner.infra.ts';

export interface TestProposal { id: string; actionTypeId: string; status: string; contains: boolean[] }

export interface AppTestRunInput {
  run: BrowserRun;
  /** The cell's own origin, and the session the identity was given there. */
  origin: string;
  sessionToken: string;
  /** The app's page on the origin (its path and query), and the app's id, to know when the page has left it. */
  path: string;
  appId: string;
  test: AppTest;
  /** What the identity proposed since the run started, and whether each holds these texts (its caller asks actions). */
  proposals(containing: readonly string[]): Promise<TestProposal[]>;
  /** How long a step waits for what it acts on to appear. */
  stepTimeoutMs?: number;
}

export interface AppTestRunOutcome {
  outcome: 'passed' | 'failed';
  failureClass: AppTestFailure | null;
  /** What happened, in words a person reads. */
  statement: string;
  steps: AppTestStepResult[];
  consoleErrors: string[];
  screenshots: { name: string; bytes: Buffer }[];
  trace: Buffer | null;
  mutationIds: string[];
}

const SESSION_COOKIE = '__Host-silo_session';
const SETTLE_MS = 400;

/** A step in words, for its record. */
export function describeStep(step: AppTestStep): string {
  const target = (t: AppTestTarget): string => (t.label !== undefined ? `the field "${t.label}"` : t.role !== undefined ? `the ${t.role} "${t.name}"` : `"${t.text}"`);
  switch (step.do) {
    case 'click': return `Pressed ${target(step.target)}`;
    case 'fill': return `Filled ${target(step.target)} with "${step.value}"`;
    case 'choose': return `Chose "${step.option}" in ${target(step.target)}`;
    case 'see': return `Looked for "${step.text}"`;
    case 'not_see': return `Checked "${step.text}" is not shown`;
  }
}

const CONTROLS = 'input:not([type="hidden"]), textarea, select, [contenteditable=""], [contenteditable="true"]';

/** The target in one frame, as a person finds it; for a field to fill or choose in, only a field. */
function within(frame: Frame, t: AppTestTarget, field = false): Locator {
  if (t.label !== undefined) return field ? frame.getByLabel(t.label, { exact: false }).and(frame.locator(CONTROLS)) : frame.getByLabel(t.label, { exact: false });
  if (t.role !== undefined && t.name !== undefined) return frame.getByRole(t.role, { name: t.name, exact: false });
  return frame.getByText(t.text!, { exact: false });
}

/** The first visible match in the page or any frame in it (a custom piece draws in a frame), waiting up to the timeout. */
async function locate(page: Page, t: AppTestTarget, timeoutMs: number, field = false): Promise<Locator | undefined> {
  const until = Date.now() + timeoutMs;
  for (;;) {
    for (const frame of page.frames()) {
      const all = within(frame, t, field);
      const n = await all.count().catch(() => 0);
      for (let i = 0; i < Math.min(n, 10); i++) {
        const one = all.nth(i);
        if (await one.isVisible().catch(() => false)) return one;
      }
    }
    if (Date.now() > until) return undefined;
    await page.waitForTimeout(250);
  }
}

/** Why a control is blocked, where it says (its aria-describedby), or undefined if it is not. */
async function blockedReason(target: Locator): Promise<string | undefined> {
  const aria = await target.getAttribute('aria-disabled').catch(() => null);
  const disabled = aria === 'true' || await target.isDisabled().catch(() => false);
  if (!disabled) return undefined;
  const ids = (await target.getAttribute('aria-describedby').catch(() => null))?.split(/\s+/).filter(Boolean) ?? [];
  const words: string[] = [];
  for (const id of ids) {
    const text = await target.page().locator(`[id="${id.replace(/"/g, '')}"]`).first().textContent().catch(() => null);
    if (text !== null && text.trim() !== '') words.push(text.trim());
  }
  return words.join(' ') || 'it is shown but cannot be used';
}

/** What the page shows, roughly: to say a press changed nothing. */
async function signature(page: Page): Promise<string> {
  const parts = [page.url(), String(page.frames().length)];
  for (const frame of page.frames()) parts.push(String((await frame.locator('body').innerText({ timeout: 2_000 }).catch(() => '')).length));
  parts.push(String(await page.locator('[role="dialog"], form').count().catch(() => 0)));
  return parts.join('|');
}

/** What the page says went wrong, where it says so (an alert), in words. */
async function alertText(page: Page): Promise<string | undefined> {
  for (const frame of page.frames()) {
    const alerts = frame.getByRole('alert');
    const n = await alerts.count().catch(() => 0);
    for (let i = 0; i < n; i++) {
      const text = (await alerts.nth(i).innerText({ timeout: 1_000 }).catch(() => '')).trim();
      if (text !== '') return text.replace(/\s+/g, ' ').slice(0, 300);
    }
  }
  return undefined;
}

async function settle(page: Page): Promise<void> {
  await page.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => undefined);
  await page.waitForTimeout(SETTLE_MS);
}

/** Whether the page is still on the app it was opened on. */
function onApp(page: Page, origin: string, appPath: string, appId: string): boolean {
  try {
    const now = new URL(page.url());
    const opened = new URL(appPath, origin);
    return now.origin === new URL(origin).origin && now.pathname === opened.pathname && now.searchParams.get('app') === appId;
  } catch {
    return false;
  }
}

export async function runAppTest(input: AppTestRunInput): Promise<AppTestRunOutcome> {
  const timeoutMs = input.stepTimeoutMs ?? 10_000;
  const started = new Date(Date.now() - 1_000).toISOString();
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  const screenshots: { name: string; bytes: Buffer }[] = [];
  const steps: AppTestStepResult[] = [];
  let openRefused = false;
  let context: BrowserContext | undefined;
  let trace: Buffer | null = null;
  const expectation = input.test.expect;

  const finish = (failureClass: AppTestFailure | null, statement: string, mutationIds: string[] = []): AppTestRunOutcome => ({
    outcome: failureClass === null ? 'passed' : 'failed', failureClass, statement, steps, consoleErrors: consoleErrors.slice(0, 50), screenshots, trace: null, mutationIds,
  });

  const operate = async (): Promise<AppTestRunOutcome> => {
    context = await input.run.browser.newContext({ locale: 'en-GB', viewport: { width: 1280, height: 900 }, serviceWorkers: 'block' });
    // Host-only (no leading dot), as the gateway sets it: a __Host- cookie names no domain of its own.
    await context.addCookies([{ name: SESSION_COOKIE, value: input.sessionToken, domain: new URL(input.origin).hostname, path: '/', secure: true, httpOnly: true, sameSite: 'Strict' }]);
    await context.tracing.start({ screenshots: true, snapshots: true });
    const page = await context.newPage();
    page.on('console', (message) => {
      if (message.type() === 'error' && consoleErrors.length < 50) consoleErrors.push(message.text().slice(0, 500));
    });
    page.on('pageerror', (error) => {
      if (pageErrors.length < 20) pageErrors.push(error.message.slice(0, 500));
    });
    page.on('response', (response) => {
      if (response.status() >= 400 && new URL(response.url()).pathname.endsWith(`/studio/apps/${input.appId}/open`)) openRefused = true;
    });
    const shoot = async (name: string): Promise<string | null> => {
      const bytes = await page.screenshot({ type: 'jpeg', quality: 70, fullPage: false }).catch(() => undefined);
      if (bytes === undefined) return null;
      screenshots.push({ name, bytes });
      return name;
    };

    await page.goto(new URL(input.path, input.origin).toString(), { waitUntil: 'domcontentloaded', timeout: 30_000 });
    await settle(page);
    if (!onApp(page, input.origin, input.path, input.appId)) {
      steps.push({ did: 'Opened the app', outcome: 'failed', detail: `the page went to ${new URL(page.url()).pathname} instead`, screenshot: await shoot('opened.jpg') });
      return finish('unavailable', 'The test identity\'s session was not accepted: the app did not open for it, so nothing about the app was learnt.');
    }
    steps.push({ did: 'Opened the app', outcome: openRefused ? 'refused' : 'done', detail: openRefused ? 'the app did not open for this identity' : null, screenshot: await shoot('opened.jpg') });

    let refusedAt: string | undefined = openRefused ? `the app did not open for it${await alertText(page).then((t) => (t === undefined ? '' : `; the page says "${t}"`))}` : undefined;
    const filled: string[] = [];
    // A press that changed nothing on the page, said with what follows it.
    let unchanged: string | undefined;
    for (const [i, step] of input.test.steps.entries()) {
      const did = describeStep(step);
      const name = `step-${String(i + 1).padStart(2, '0')}.jpg`;
      if (refusedAt !== undefined) {
        steps.push({ did, outcome: 'skipped', detail: 'refused before it', screenshot: null });
        continue;
      }
      if (step.do === 'see' || step.do === 'not_see') {
        const found = await locate(page, { text: step.text }, step.do === 'see' ? timeoutMs : 1_500);
        const ok = step.do === 'see' ? found !== undefined : found === undefined;
        steps.push({ did, outcome: ok ? 'done' : 'failed', detail: ok ? null : step.do === 'see' ? 'it is not on the page' : 'it is on the page', screenshot: await shoot(name) });
        if (!ok) return finish('not_shown', step.do === 'see' ? `"${step.text}" is not on the page.` : `"${step.text}" is on the page, and should not be.`);
        continue;
      }
      const target = await locate(page, step.target, timeoutMs, step.do !== 'click');
      if (target === undefined) {
        steps.push({ did, outcome: 'failed', detail: 'it is not on the page', screenshot: await shoot(name) });
        if (expectation.kind === 'refused') {
          refusedAt = 'what it would use is not on the page for it';
          continue;
        }
        return finish('not_found', `${did}: it is not on the page${unchanged === undefined ? '' : ` (${unchanged}, before it, changed nothing on the page)`}.`);
      }
      const blocked = await blockedReason(target);
      if (blocked !== undefined) {
        steps.push({ did, outcome: 'refused', detail: blocked, screenshot: await shoot(name) });
        if (expectation.kind === 'refused') {
          refusedAt = blocked;
          continue;
        }
        return finish('disabled', `${did}: it cannot be used (${blocked}).`);
      }
      const before = step.do === 'click' ? await signature(page) : undefined;
      try {
        if (step.do === 'click') await target.click({ timeout: timeoutMs });
        else if (step.do === 'fill') {
          await target.fill(step.value, { timeout: timeoutMs });
          filled.push(step.value);
        } else {
          await target.selectOption({ label: step.option }, { timeout: timeoutMs });
          filled.push(step.option);
        }
      } catch (error) {
        steps.push({ did, outcome: 'failed', detail: (error instanceof Error ? error.message.split('\n')[0]! : 'it could not be done').slice(0, 300), screenshot: await shoot(name) });
        return finish('not_found', `${did}: it could not be done.`);
      }
      await settle(page);
      const still = before !== undefined && before === await signature(page);
      unchanged = still ? did : undefined;
      steps.push({ did, outcome: 'done', detail: still ? 'pressing it changed nothing on the page' : null, screenshot: await shoot(name) });
      if (!onApp(page, input.origin, input.path, input.appId)) return finish('left_app', `${did}: the page left the app (to ${new URL(page.url()).pathname}).`);
      if (pageErrors.length > 0) return finish('page_error', `${did}: the page failed (${pageErrors[0]}).`);
    }
    if (pageErrors.length > 0) return finish('page_error', `The page failed: ${pageErrors[0]}.`);

    // What followed: asked of actions, as the identity's proposals since the test began. Silo's own refusal of one is a
    // refusal, not an effect.
    const containing = expectation.kind === 'proposal' ? expectation.containing ?? filled : [];
    const proposals = await input.proposals(containing);
    const ids = proposals.map((p) => p.id);
    const made = proposals.filter((p) => p.status !== 'refused');
    const alert = await alertText(page);
    if (expectation.kind === 'proposal') {
      if (made.length === 0) {
        const said = alert === undefined ? '' : ` The page says: "${alert}".`;
        return finish('no_effect', proposals.length > 0
          ? `Every step was taken, and what was proposed was refused.${said}`
          : `Every step was taken, and nothing was proposed: what the app submits reaches no Action${unchanged === undefined ? '' : ` (${unchanged} changed nothing on the page)`}.${said}`, ids);
      }
      const right = made.filter((p) => expectation.actionTypeId === undefined || p.actionTypeId === expectation.actionTypeId);
      if (right.length === 0) return finish('wrong_effect', 'An Action was proposed, but not the one the test expects.', ids);
      if (!right.some((p) => p.contains.every(Boolean))) {
        return finish('wrong_effect', right.some((p) => p.contains.some(Boolean))
          ? 'The Action was proposed, but without all of what was entered.'
          : 'The form was submitted and the Action proposed, but it writes nothing of what was entered.', ids);
      }
      return finish(null, 'The app proposed the Action with what was entered; the proposal stays a preview (a test identity\'s never runs).', ids);
    }
    if (expectation.kind === 'refused') {
      if (made.length > 0) return finish('not_refused', 'The identity should have been refused, and it proposed a change.', ids);
      const reason = refusedAt ?? (proposals.length > 0 ? `Silo refused what it proposed${alert === undefined ? '' : `: "${alert}"`}` : undefined);
      if (reason === undefined) return finish('not_refused', 'The identity should have been refused, and every step worked for it.', ids);
      return finish(null, `Refused, as it should be: ${reason}.`, ids);
    }
    if (made.length > 0) return finish('wrong_effect', 'The app should only show, and it proposed a change.', ids);
    return finish(null, 'Everything the test looks for is shown, and nothing was proposed.', ids);
  };

  let outcome: AppTestRunOutcome;
  try {
    outcome = await operate();
  } catch (error) {
    outcome = finish('unavailable', `The browser could not finish the test: ${(error instanceof Error ? error.message.split('\n')[0]! : 'unknown').slice(0, 300)}.`);
  } finally {
    if (context !== undefined) {
      const file = path.join(tmpdir(), `silo-trace-${randomBytes(8).toString('hex')}.zip`);
      try {
        await context.tracing.stop({ path: file });
        trace = await readFile(file);
      } catch {
        trace = null;
      } finally {
        await rm(file, { force: true }).catch(() => undefined);
      }
      await context.close().catch(() => undefined);
    }
  }
  return { ...outcome, trace };
}
