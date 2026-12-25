// Contract deployments, started by Silo staff in the console (ENG-747, docs/siloBilling.doc.md 2.5).
//
// - An organisation for a contract is made on this cell with no members (by auth); its contract is quoted and
//   activated as any is.
// - A deployment of an active contract is one of four kinds. Shared cloud is placed at once: the organisation is on this
//   shared cell with its contract's entitlements, so its steps are done by Silo and it is ready. Dedicated, VPC-linked and
//   on site follow a checklist, each step ticked by a named member of staff; ready once every step is done.
// - Ready, the link for the customer's first administrator may be issued (by auth): valid 14 days, a new one revoking the
//   last. Staff copy it to send. Whether it was used shows from the organisation's claims and members.
// - Every start, step and issue is in the organisation's audit log, naming the member of staff.

import { auditEventMessage } from '../../contracts/audit/auditEvent.contract.ts';
import { createContractOrganisation, issueOrganisationClaim } from '../../contracts/auth/organisationClaim.contract.ts';
import { inTransaction, type Queryable } from '../../infra/postgres.infra.ts';
import type { Deployment } from '../../models/platform/deployment.model.ts';
import { contractRepo } from '../../repos/billing/index.repo.ts';
import { membershipRepo, organisationClaimRepo } from '../../repos/iam/index.repo.ts';
import { deploymentRepo, operatorRepo, outboxRepo } from '../../repos/platform/index.repo.ts';
import { AppError } from '../../utils/errors.util.ts';
import { uuidv7 } from '../../utils/id.util.ts';
import type { AdminPortalDeps, StaffContext } from './deps.service.ts';

export const DEPLOYMENT_KINDS = ['shared', 'dedicated', 'vpc_linked', 'on_site'] as const;
export type DeploymentKind = (typeof DEPLOYMENT_KINDS)[number];

interface Step { key: string; label: string; doneBy: string | null; doneAt: string | null }

/** Each kind's checklist, in order; a step Silo does itself is done when the deployment starts. */
const CHECKLISTS: Record<DeploymentKind, readonly { key: string; label: string; silo?: true }[]> = {
  shared: [
    { key: 'placed', label: 'Placed on this shared cell', silo: true },
    { key: 'entitlements', label: 'Its contract\'s seats, allowances and features applied', silo: true },
  ],
  dedicated: [
    { key: 'cell', label: 'The dedicated cell is set up for them' },
    { key: 'checks', label: 'The cell\'s installation checks have passed (operations doc)' },
    { key: 'hostname', label: 'Its hostname and certificate are in place' },
    { key: 'organisation', label: 'The organisation is created on the cell', silo: true },
  ],
  vpc_linked: [
    { key: 'placed', label: 'Placed on this cell', silo: true },
    { key: 'private_link', label: 'The customer\'s private ranges are added as a private link' },
    { key: 'link_tested', label: 'The private link is tested from the customer\'s network' },
  ],
  on_site: [
    { key: 'installed', label: 'The customer\'s operators have installed Silo' },
    { key: 'checks', label: 'Its installation checks have passed (operations doc)' },
    { key: 'organisation', label: 'The organisation is created on their install', silo: true },
  ],
};

const operatorIdOf = (ctx: StaffContext): string => ctx.staff.operator.id;

export function createDeployments(deps: AdminPortalDeps) {
  const control = deps.databases.pool('control');

  const audit = (db: Queryable, organisationId: string, correlationId: string, event: string, resource: { type: string; id: string }, detail: Record<string, string | number | boolean | null>) =>
    outboxRepo.insert(db, {
      id: uuidv7(), organisationId, topic: auditEventMessage.topic, orderingKey: organisationId, event: auditEventMessage.name,
      schemaVersion: auditEventMessage.version, correlationId,
      payload: auditEventMessage.schema.parse({
        event, actor: { kind: 'service', service: 'admin-portal' }, subjectMembershipId: null, scopeId: null, resource, purposeSessionId: null,
        operatorAccessSessionId: null, ipHash: null, detail,
      }),
    });

  async function viewOf(db: Queryable, d: Deployment) {
    const steps = d.steps as unknown as Step[];
    const names = new Map<string, string>();
    for (const id of new Set([...steps.map((s) => s.doneBy), d.startedBy, d.linkIssuedBy].filter((x): x is string => x !== null))) {
      names.set(id, (await operatorRepo.findById(db, id))?.displayName ?? 'A member of staff');
    }
    const claim = await organisationClaimRepo.latest(db);
    const members = await membershipRepo.activeIds(db);
    return {
      id: d.id, contractId: d.contractId, kind: d.kind, status: d.status, startedAt: d.createdAt, startedByName: names.get(d.startedBy)!,
      steps: steps.map((s) => ({ key: s.key, label: s.label, done: s.doneAt !== null, doneAt: s.doneAt, doneByName: s.doneAt === null ? null : s.doneBy === null ? 'Silo' : names.get(s.doneBy)! })),
      link: d.linkIssuedAt === null ? null : {
        issuedAt: d.linkIssuedAt, issuedByName: d.linkIssuedBy === null ? null : names.get(d.linkIssuedBy) ?? null, expiresAt: d.linkExpiresAt!,
        usedAt: claim?.usedAt ?? null,
      },
      /** The organisation has its first administrator: the link was used, or it had one already. */
      claimed: members.length > 0,
    };
  }

  return {
    /** An organisation for a contract, made on this cell by auth, awaiting its first administrator. */
    createOrganisation: (ctx: StaffContext, body: { name: string; slug: string; timeZone?: string | undefined }) =>
      deps.services.call(createContractOrganisation, { body: { name: body.name, slug: body.slug, timeZone: body.timeZone ?? 'Europe/London' } },
        { request: { operatorId: operatorIdOf(ctx) }, correlationId: ctx.correlationId }),

    async list(ctx: StaffContext, organisationId: string) {
      return inTransaction(control, { organisationId, operatorId: operatorIdOf(ctx) }, async (db) =>
        ({ deployments: await Promise.all((await deploymentRepo.list(db)).map((d) => viewOf(db, d))) }), { readOnly: true });
    },

    async start(ctx: StaffContext, organisationId: string, body: { contractId: string; kind: DeploymentKind }) {
      const operatorId = operatorIdOf(ctx);
      if (body.kind === 'shared' && deps.cell.shared !== true) {
        throw new AppError('conflict', 'this cell is not a shared commercial cell: deploy here as dedicated, VPC-linked or on site', { code: 'deployment.not_shared' });
      }
      return inTransaction(control, { organisationId, operatorId }, async (db) => {
        const contract = await contractRepo.findById(db, body.contractId);
        if (contract === undefined) throw new AppError('not_found', 'no such contract', { code: 'contract.not_found' });
        if (contract.status !== 'active') throw new AppError('conflict', 'a contract is deployed once it is activated', { code: 'deployment.contract_not_active' });
        const now = new Date().toISOString();
        const steps: Step[] = CHECKLISTS[body.kind].map((s) => ({ key: s.key, label: s.label, doneBy: null, doneAt: s.silo ? now : null }));
        const deployment = await deploymentRepo.insert(db, {
          id: uuidv7(), organisationId, contractId: contract.id, kind: body.kind, steps: steps as never,
          status: steps.every((s) => s.doneAt !== null) ? 'ready' : 'in_progress', startedBy: operatorId,
        });
        await audit(db, organisationId, ctx.correlationId, 'deployment_started', { type: 'deployment', id: deployment.id },
          { kind: body.kind, contract_id: contract.id, operator_id: operatorId });
        return viewOf(db, deployment);
      });
    },

    async completeStep(ctx: StaffContext, organisationId: string, deploymentId: string, key: string) {
      const operatorId = operatorIdOf(ctx);
      return inTransaction(control, { organisationId, operatorId }, async (db) => {
        const d = await deploymentRepo.lockById(db, deploymentId);
        if (d === undefined) throw new AppError('not_found', 'no such deployment', { code: 'deployment.not_found' });
        const steps = d.steps as unknown as Step[];
        const step = steps.find((s) => s.key === key);
        if (step === undefined) throw new AppError('not_found', 'this deployment has no such step', { code: 'deployment.step_unknown' });
        if (step.doneAt !== null) return viewOf(db, d);
        step.doneAt = new Date().toISOString();
        step.doneBy = operatorId;
        const saved = (await deploymentRepo.update(db, deploymentId, {
          steps: steps as never, status: steps.every((s) => s.doneAt !== null) ? 'ready' : 'in_progress',
        }))!;
        await audit(db, organisationId, ctx.correlationId, 'deployment_step_done', { type: 'deployment', id: d.id },
          { step: key, label: step.label, operator_id: operatorId });
        return viewOf(db, saved);
      });
    },

    async issueLink(ctx: StaffContext, organisationId: string, deploymentId: string) {
      const operatorId = operatorIdOf(ctx);
      const d = await inTransaction(control, { organisationId, operatorId }, (db) => deploymentRepo.findById(db, deploymentId), { readOnly: true });
      if (d === undefined) throw new AppError('not_found', 'no such deployment', { code: 'deployment.not_found' });
      if (d.status !== 'ready') throw new AppError('conflict', 'the link is issued once every step is done', { code: 'deployment.not_ready' });
      const issued = await deps.services.call(issueOrganisationClaim, {}, { request: { organisationId, operatorId }, correlationId: ctx.correlationId });
      const view = await inTransaction(control, { organisationId, operatorId }, async (db) => {
        const saved = (await deploymentRepo.update(db, deploymentId, {
          linkIssuedAt: new Date().toISOString(), linkIssuedBy: operatorId, linkExpiresAt: issued.expiresAt,
        }))!;
        return viewOf(db, saved);
      });
      return { deployment: view, url: issued.url };
    },
  };
}

export type Deployments = ReturnType<typeof createDeployments>;
