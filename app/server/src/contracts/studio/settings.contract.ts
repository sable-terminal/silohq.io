// Studio's organisation settings (ENG-569): whether apps may hold custom pieces, code their author or Silo's AI writes
// and Studio runs in the sandbox (piece.contract.ts). On unless the organisation turns them off. While off, no piece is
// drawn (studio.custom_pieces_off), a draft holding one has a finding for each, so it is not submitted, approved or
// rolled back to, and Silo's AI writes none. Read by any member, so the editor can say so; set with app.manage across
// the organisation, and audited.

import { z } from 'zod';
import { defineContract } from '../endpoint.contract.ts';

export const studioSettingsView = z.object({
  /** Whether apps may hold custom pieces. */
  customPieces: z.boolean(),
  /** Whether the caller may turn them on or off (app.manage across the organisation). */
  canChange: z.boolean(),
});
export type StudioSettingsView = z.infer<typeof studioSettingsView>;

export const getStudioSettings = defineContract({
  service: 'studio', name: 'getStudioSettings', method: 'GET', path: '/v1/studio/settings', callers: ['gateway'],
  context: 'organisation', idempotency: 'none',
  response: studioSettingsView,
});

/** app.manage across the organisation; setting it as it is changes nothing and records nothing. */
export const setCustomPieces = defineContract({
  service: 'studio', name: 'setCustomPieces', method: 'PUT', path: '/v1/studio/settings/custom-pieces', callers: ['gateway'],
  context: 'organisation', idempotency: 'none',
  body: z.strictObject({ enabled: z.boolean() }),
  response: studioSettingsView,
});
