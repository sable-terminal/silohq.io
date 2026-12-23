// Studio's organisation settings (ENG-569; contracts/studio/settings.contract.ts): whether apps may hold custom pieces.
// On unless the organisation turns them off with app.manage across it. While off: no piece is drawn
// (pieces.service.ts), each custom piece is a finding on the draft that holds it (apps.service.ts check), so it is not
// submitted, approved or rolled back to, and Silo's AI is told to write none (drafting.service.ts).

import type { StudioSettingsView } from '../../contracts/studio/settings.contract.ts';
import type { AppWidget, ValidationFinding } from '../../contracts/studio/definition.contract.ts';
import { inTransaction, type Queryable } from '../../infra/postgres.infra.ts';
import { organisationRepo } from '../../repos/iam/index.repo.ts';
import { AppError } from '../../utils/errors.util.ts';
import { allowed, demand, member, recordEvent, type Context, type StudioDeps } from './deps.service.ts';

const MANAGE = { permission: 'app.manage', organisationWide: true } as const;

/** Whether the organisation's apps may hold custom pieces. */
export async function customPiecesOn(db: Queryable, organisationId: string): Promise<boolean> {
  return (await organisationRepo.findById(db, organisationId))?.appCustomPieces ?? true;
}

/** The same, read on its own. */
export function customPiecesAllowed(deps: StudioDeps, ctx: Context): Promise<boolean> {
  const organisationId = ctx.request.organisationId!;
  return inTransaction(deps.databases.pool('control'), { organisationId }, (db) => customPiecesOn(db, organisationId));
}

export const customPiecesOff = (): AppError => new AppError('forbidden', 'custom pieces are turned off in this organisation',
  { code: 'studio.custom_pieces_off' });

/** A finding for each custom piece a definition holds, while the organisation has them off. */
export function customPieceFindings(raw: Record<string, unknown>): ValidationFinding[] {
  const pages = Array.isArray(raw['pages']) ? raw['pages'] as { widgets?: unknown }[] : [];
  return pages.flatMap((page, p) => (Array.isArray(page?.widgets) ? page.widgets as Partial<AppWidget>[] : [])
    .flatMap((w, i) => (w?.kind === 'custom' ? [{
      path: `pages.${p}.widgets.${i}`, code: 'custom_pieces_off',
      message: 'custom pieces are turned off in this organisation: show this with a widget from the catalogue, or ask an administrator to turn them on',
    }] : [])));
}

export async function readSettings(deps: StudioDeps, ctx: Context): Promise<StudioSettingsView> {
  member(ctx);
  return { customPieces: await customPiecesAllowed(deps, ctx), canChange: await allowed(deps, ctx, MANAGE) };
}

export async function setCustomPieces(deps: StudioDeps, ctx: Context, enabled: boolean): Promise<StudioSettingsView> {
  const me = member(ctx);
  await demand(deps, ctx, MANAGE);
  await inTransaction(deps.databases.pool('control'), me.request, async (db) => {
    const organisation = await organisationRepo.findById(db, me.organisationId);
    if (organisation === undefined || organisation.appCustomPieces === enabled) return;
    await organisationRepo.update(db, me.organisationId, { appCustomPieces: enabled, version: organisation.version + 1 });
    await recordEvent(db, me, ctx.correlationId, {
      event: 'app_custom_pieces_set', resource: { type: 'organisation', id: me.organisationId }, detail: { enabled },
    });
  });
  return { customPieces: enabled, canChange: true };
}
