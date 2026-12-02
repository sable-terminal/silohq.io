// The organisation's inference switches (decision 2026-11-11; D71). Each lets Silo go beyond
// observed evidence in one place, and each is off until a holder of org.inference.manage turns
// it on: simulation priors from stated lead times; probabilistic record matches proposed to
// resolution's reviewers; and a probability on findings from their detector's dispositions.
// What is inferred always says so. Links found from the values are no longer a switch: always on
// (Tommy, 2026-12-02; D408), so iam.organisations.inference_links is read by nothing and goes
// when the schema next changes.

import { z } from 'zod';
import { defineContract } from '../endpoint.contract.ts';

export const inferenceSettingsView = z.object({
  simulation: z.boolean(),
  resolution: z.boolean(),
  findings: z.boolean(),
});
export type InferenceSettings = z.infer<typeof inferenceSettingsView>;

export const getInferenceSettings = defineContract({
  service: 'policy', name: 'getInferenceSettings', method: 'GET', path: '/v1/inference-settings', callers: ['gateway', 'admin-portal'],
  context: 'organisation', idempotency: 'none',
  response: inferenceSettingsView,
});

export const setInferenceSettings = defineContract({
  service: 'policy', name: 'setInferenceSettings', method: 'PATCH', path: '/v1/inference-settings', callers: ['gateway'],
  context: 'organisation', idempotency: 'none',
  body: inferenceSettingsView.partial().strict().refine((b) => Object.keys(b).length > 0, 'name a switch'),
  response: inferenceSettingsView,
});
