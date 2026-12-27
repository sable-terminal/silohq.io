// The policy decision endpoints: contracts to the decision point.

import type { authorise, declassificationDecision, listHeldPermissions, listMyPermissions, listPermittedScopes, readMarkingBanner, resolveAccess } from '../../contracts/policy/decision.contract.ts';
import type { RouteHandlers } from '../../infra/http.infra.ts';
import { inTransaction } from '../../infra/postgres.infra.ts';
import { membershipRepo, permissionRepo, scopeMembershipRepo } from '../../repos/iam/index.repo.ts';
import { AppError } from '../../utils/errors.util.ts';
import { actorOf, AUDITED_DENIALS, contextOf, recordCeilingRefusal, recordDenial, type AdminDeps } from '../../services/policy/deps.service.ts';
import * as governance from '../../services/policy/governance.service.ts';

/** Callers that may ask a decision for a member who is not present: actions, for a webhook's owner (DM6, D-37). */
// actions: a webhook's delivery, for its owner (DM6). ontology: a standing answer applied for its maker (D-53, invariant 9).
const ABSENT_DECIDERS: ReadonlySet<string> = new Set(['actions', 'ontology']);

export function decisionController(deps: AdminDeps): {
  authorise: RouteHandlers<typeof authorise>;
  listHeldPermissions: RouteHandlers<typeof listHeldPermissions>;
  listPermittedScopes: RouteHandlers<typeof listPermittedScopes>;
  listMyPermissions: RouteHandlers<typeof listMyPermissions>;
  resolveAccess: RouteHandlers<typeof resolveAccess>;
  declassificationDecision: RouteHandlers<typeof declassificationDecision>;
  readMarkingBanner: RouteHandlers<typeof readMarkingBanner>;
} {
  return {
    authorise: {
      async handle(input, ctx) {
        const absent = input.body.asMembershipId;
        if (absent !== undefined && !ABSENT_DECIDERS.has(ctx.caller)) {
          throw new AppError('forbidden', 'only a webhook\'s delivery or a standing answer asks for a member who is not present', { code: 'policy.as_member_refused' });
        }
        const actor = absent === undefined ? actorOf(ctx) : { organisationId: ctx.request.organisationId!, membershipId: absent, sessionId: undefined };
        const decide = (where: { scopeId?: string | undefined; organisationWide?: boolean }) => deps.policy.decide({
          actor, permission: input.body.permission, scopeId: where.scopeId ?? input.body.scopeId, resource: input.body.resource,
          organisationWide: where.organisationWide ?? input.body.organisationWide === true, purposeSessionIds: input.body.purposeSessionIds,
          sessionless: absent !== undefined,
        });
        let reason = await decide(input.body.overMembershipId === undefined ? {} : { organisationWide: true });
        // Over a person: organisation-wide, or on a scope they belong to (as administersMember decides, 56.7).
        if (reason !== 'allowed' && input.body.overMembershipId !== undefined) {
          const scopes = await inTransaction(deps.databases.pool('control'), ctx.request,
            (db) => scopeMembershipRepo.activeScopes(db, input.body.overMembershipId!), { readOnly: true });
          for (const scope of scopes) {
            const onScope = await decide({ scopeId: scope.scopeId, organisationWide: false });
            if (onScope === 'allowed') { reason = onScope; break; }
          }
        }
        if (reason !== 'allowed') {
          ctx.logger.debug('authorisation denied', { event: 'authorisation.denied', reason });
          // spec 57.11: authorisation_denied, for refusals that are authorisation decisions.
          if (AUDITED_DENIALS.has(reason)) {
            await recordDenial(deps, actor, ctx.correlationId, { permission: input.body.permission, reason }, input.body.resource, input.body.scopeId);
          }
          // spec 52.8: every attempt by an AI FDE principal outside its ceiling, read first.
          if (actor.servicePrincipalId !== undefined && (reason === 'not_granted' || reason === 'principal_never_authorises')) {
            await recordCeilingRefusal(deps, actor, ctx.correlationId, { permission: input.body.permission, reason });
          }
        }
        return { decision: reason === 'allowed' ? 'allow' as const : 'deny' as const, reason };
      },
    },
    listHeldPermissions: {
      async handle(input, ctx) {
        // One resolution of the member for every permission asked about.
        const resolved = await deps.policy.resolve(actorOf(ctx));
        if (resolved.reason !== 'allowed') return { held: [] };
        const held: string[] = [];
        for (const permission of new Set(input.body.permissions)) {
          if (await deps.policy.decideFor(resolved.subject, { permission }) === 'allowed') held.push(permission);
        }
        return { held };
      },
    },
    listMyPermissions: {
      async handle(_input, ctx) {
        const resolved = await deps.policy.resolve(actorOf(ctx));
        const held = resolved.reason === 'allowed' ? await deps.policy.heldWhere(resolved.subject) : new Map<string, { organisationWide: boolean; scopes: string[] }>();
        const described = await inTransaction(deps.databases.pool('control'), {}, (db) => permissionRepo.listDescribed(db), { readOnly: true });
        const admins = resolved.reason !== 'allowed' ? [] : await inTransaction(deps.databases.pool('control'), contextOf(resolved.subject.actor),
          (db) => membershipRepo.superAdmins(db, 50), { readOnly: true });
        const superAdmins = admins.map((a) => a.name).filter((name) => name.length > 0).slice(0, 5);
        const superAdmin = ctx.request.membershipId !== undefined && admins.some((a) => a.membershipId === ctx.request.membershipId);
        return {
          permissions: described.map((p) => {
            const where = held.get(p.id);
            return { id: p.id, description: p.description, held: where !== undefined, inCustomRoles: p.inCustomRoles,
              organisationWide: where?.organisationWide === true, heldIn: where?.scopes ?? [] };
          }),
          superAdmins,
          superAdmin,
        };
      },
    },
    listPermittedScopes: {
      async handle(input, ctx) {
        const resolved = await deps.policy.resolve(actorOf(ctx));
        if (resolved.reason !== 'allowed') return { scopes: [] };
        const scopes = await deps.policy.scopesFor(resolved.subject, input.body.permission);
        return { scopes: scopes.map((s) => ({ id: s.id, name: s.name, parentScopeId: s.parentScopeId, depth: s.depth })) };
      },
    },
    resolveAccess: {
      async handle(input, ctx) {
        const { asMembershipId, ...body } = input.body;
        if (asMembershipId !== undefined && ctx.caller !== 'recognition' && ctx.caller !== 'warehouse-access' && !ABSENT_DECIDERS.has(ctx.caller)) {
          throw new AppError('forbidden', 'only recognition, a Data Silo stream, a webhook\'s delivery and a standing answer ask for a member who is not present', {
            code: 'policy.as_member_refused',
          });
        }
        const actor = asMembershipId === undefined ? actorOf(ctx) : { organisationId: ctx.request.organisationId!, membershipId: asMembershipId, sessionId: undefined };
        const result = await deps.policy.access({ actor, ...body, sessionless: asMembershipId !== undefined });
        return { decision: result.reason === 'allowed' ? 'allow' as const : 'deny' as const, ...result };
      },
    },
    readMarkingBanner: {
      handle: ({ body }, ctx) => governance.markingBanner(deps, ctx, body),
    },
    declassificationDecision: {
      async handle(input, ctx) {
        const reason = await governance.declassificationDecision(deps, ctx, input.body);
        return { decision: reason === 'allowed' ? 'allow' as const : 'deny' as const, reason };
      },
    },
  };
}
