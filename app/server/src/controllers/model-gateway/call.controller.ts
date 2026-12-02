// The model-gateway endpoints: contract to gateway.

import type { callModel } from '../../contracts/model-gateway/call.contract.ts';
import type { embedRecords, embedTexts } from '../../contracts/model-gateway/embedding.contract.ts';
import type { extractDocument, extractRecords, nameFields, narrateResult } from '../../contracts/model-gateway/extraction.contract.ts';
import type { transcribeAudio, transcriptionRoute } from '../../contracts/model-gateway/transcription.contract.ts';
import type { RouteHandlers } from '../../infra/http.infra.ts';
import type { ModelGateway } from '../../services/model-gateway/gateway.service.ts';

export function callController(gateway: ModelGateway): {
  callModel: RouteHandlers<typeof callModel>;
  extractDocument: RouteHandlers<typeof extractDocument>;
  extractRecords: RouteHandlers<typeof extractRecords>;
  narrateResult: RouteHandlers<typeof narrateResult>;
  nameFields: RouteHandlers<typeof nameFields>;
  embedTexts: RouteHandlers<typeof embedTexts>;
  embedRecords: RouteHandlers<typeof embedRecords>;
  transcriptionRoute: RouteHandlers<typeof transcriptionRoute>;
  transcribeAudio: RouteHandlers<typeof transcribeAudio>;
} {
  return {
    callModel: { handle: (input, ctx) => gateway.call(input.body, ctx) },
    extractDocument: { handle: (input, ctx) => gateway.extract(input.body, ctx) },
    extractRecords: { handle: (input, ctx) => gateway.extractRecords(input.body, ctx) },
    narrateResult: { handle: (input, ctx) => gateway.narrateResult(input.body, ctx) },
    nameFields: { handle: (input, ctx) => gateway.nameFields(input.body, ctx) },
    embedTexts: { handle: (input, ctx) => gateway.embed(input.body, ctx) },
    embedRecords: { handle: (input, ctx) => gateway.embedRecords(input.body, ctx) },
    transcriptionRoute: { handle: async () => gateway.transcriptionRoute() },
    transcribeAudio: { handle: (input, ctx) => gateway.transcribe(input.body, ctx) },
  };
}
