// schema-inference's endpoint: parsed input to the inference service and back.

import type { inferConnection, readConnectionInference, startConnectionInference } from '../../contracts/schema-inference/inference.contract.ts';
import type { RouteHandlers } from '../../infra/http.infra.ts';
import { AppError } from '../../utils/errors.util.ts';
import type { SchemaInference } from '../../services/schema-inference/schemaInference.service.ts';

export function inferenceController(inference: SchemaInference) {
  return {
    inferConnection: {
      handle: ({ body }, ctx) => {
        // D378: only a rebuild reads a candidate version of a live connection's connector.
        if (body.manifestId !== undefined && ctx.caller !== 'connector-builder') {
          throw new AppError('forbidden', 'only a rebuild probes a version not yet applied', { code: 'inference.candidate_refused' });
        }
        return inference.infer(ctx, body);
      },
    } satisfies RouteHandlers<typeof inferConnection>,
    // Background work (4 Dec 2026): asked for, followed as a job, and read once done.
    startConnectionInference: { handle: ({ body }, ctx) => inference.startInfer(ctx, body) } satisfies RouteHandlers<typeof startConnectionInference>,
    readConnectionInference: { handle: ({ params }, ctx) => inference.readInference(ctx, params.probeRunId) } satisfies RouteHandlers<typeof readConnectionInference>,
  };
}
