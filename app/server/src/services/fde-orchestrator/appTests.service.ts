// ENG-628: app tests run in the cell's browser against one app version: the run's test identities made (auth), a
// browser opened (infra/browserRunner.infra.ts), each test operated as its identity (infra/appTests.infra.ts) with what
// followed asked of actions, then everything the run made ended, however it went: the browser and its pod, the
// identities, their sessions and roles. General: its caller says which app version, which tests and for whom; the
// assurance FDE's verify is the first (useCaseTasks.service.ts), regression tests later.

import { endTestMembers, startTestMembers } from '../../contracts/auth/testMembers.contract.ts';
import { listTestProposals } from '../../contracts/actions/mutation.contract.ts';
import type { AppTest } from '../../contracts/fde-orchestrator/appTest.contract.ts';
import { runAppTest, type AppTestRunOutcome } from '../../infra/appTests.infra.ts';
import type { BrowserRunner } from '../../infra/browserRunner.infra.ts';
import type { ServiceClient } from '../../infra/serviceClient.infra.ts';
import { AppError } from '../../utils/errors.util.ts';

export interface AppTestsInput {
  organisationId: string;
  /** The member the run is for: the identities' roles are given in their name. */
  startedBy: string;
  runId: string;
  app: { appId: string; version: number };
  tests: readonly AppTest[];
  correlationId: string;
  minutes?: number;
}

export interface AppTestResult extends AppTestRunOutcome {
  label: string;
  roleIds: string[];
}

/** The app version's page in the web client, as the tests open it. */
export const appPagePath = (appId: string, version: number): string => `/studio/apps/?app=${appId}&version=${version}`;

export async function runAppTests(services: ServiceClient, runner: BrowserRunner, input: AppTestsInput)
  : Promise<{ results: AppTestResult[]; refusedHosts: string[]; runner: BrowserRunner['kind'] }> {
  const identities = new Map<string, string[]>();
  for (const t of input.tests) {
    const roles = [...new Set(t.as.roleIds)].sort();
    const seen = identities.get(t.as.label);
    if (seen !== undefined && seen.join() !== roles.join()) {
      throw new AppError('validation', `the test identity "${t.as.label}" is given different roles by two tests`, { code: 'fde.app_test_identity_ambiguous' });
    }
    identities.set(t.as.label, roles);
  }
  const call = { request: { organisationId: input.organisationId, membershipId: input.startedBy }, correlationId: input.correlationId };
  const started = await services.call(startTestMembers, { body: {
    runId: input.runId, startedBy: input.startedBy, app: input.app, minutes: input.minutes ?? 30,
    identities: [...identities].map(([label, roleIds]) => ({ label, roleIds })),
  } }, call);
  const results: AppTestResult[] = [];
  let refusedHosts: string[] = [];
  try {
    const run = await runner.open({ timeoutMs: (input.minutes ?? 30) * 60_000 });
    try {
      for (const test of input.tests) {
        const identity = started.identities.find((i) => i.label === test.as.label)!;
        const since = new Date(Date.now() - 1_000).toISOString();
        const outcome = await runAppTest({
          run, origin: runner.origin, sessionToken: identity.sessionToken, path: appPagePath(input.app.appId, input.app.version), appId: input.app.appId, test,
          // What followed, asked as the identity itself: its own proposals since this test began.
          proposals: async (containing) => (await services.call(listTestProposals, {
            body: { membershipIds: [identity.membershipId], since, containing: [...containing] },
          }, { request: { organisationId: input.organisationId, membershipId: identity.membershipId }, correlationId: input.correlationId })).proposals,
        });
        results.push({ ...outcome, label: test.as.label, roleIds: identities.get(test.as.label)! });
      }
    } finally {
      refusedHosts = await run.close();
    }
  } finally {
    await services.call(endTestMembers, { body: { runId: input.runId } }, call).catch(() => undefined);
  }
  return { results, refusedHosts, runner: runner.kind };
}
