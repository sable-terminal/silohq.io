// The API's reference documents at the public origin (Developer Mode, ENG-724): the OpenAPI 3.1 document generated from
// the route table (services/gateway/openApi.service.ts) at /api/v1/openapi.json, and the error code reference
// (contracts/gateway/errorCodes.generated.ts) at /api/v1/error-codes.json, and the SDKs generated from the document
// (services/gateway/sdks.service.ts, ENG-728) at /api/v1/sdks/<language>. Each is built once, on first asking, with its
// compressed forms and an ETag. They hold nothing but the API's shape, so they need no session and are readable from any
// origin, as the OAuth metadata is; they are limited per address like every public request.

import { createHash } from 'node:crypto';
import { brotliCompressSync, constants, gzipSync } from 'node:zlib';
import type { Express, RequestHandler } from 'express';
import { CATEGORY_STATUS, ERROR_CODES } from '../../contracts/gateway/errorCodes.generated.ts';
import { limitPerAddress } from '../../middleware/rateLimit.middleware.ts';
import { requestLog } from '../../middleware/request.middleware.ts';
import { ERROR_CODES_PATH, OPENAPI_PATH, SDKS_PATH, SIDE_ENDPOINTS } from '../../contracts/gateway/sideEndpoints.contract.ts';
import { openApiDocument } from '../../services/gateway/openApi.service.ts';
import { SDK_LANGUAGES, sdkArchive, sdkModel, type SdkLanguage } from '../../services/gateway/sdks.service.ts';
import type { SdkModel } from '../../services/gateway/sdkModel.service.ts';
import type { EdgeDeps } from './edge.controller.ts';

interface Packed {
  body: Buffer;
  brotli: Buffer;
  gzip: Buffer;
  etag: string;
}

function pack(value: unknown): Packed {
  const body = Buffer.from(JSON.stringify(value), 'utf8');
  return {
    body,
    brotli: brotliCompressSync(body, { params: { [constants.BROTLI_PARAM_QUALITY]: 6, [constants.BROTLI_PARAM_SIZE_HINT]: body.length } }),
    gzip: gzipSync(body, { level: 6 }),
    etag: `"${createHash('sha256').update(body).digest('base64url').slice(0, 27)}"`,
  };
}

function serve(build: () => unknown): RequestHandler {
  let packed: Packed | undefined;
  return (req, res) => {
    packed ??= pack(build());
    res.setHeader('content-type', 'application/json; charset=utf-8');
    res.setHeader('access-control-allow-origin', '*');
    res.setHeader('cache-control', 'public, max-age=300');
    res.setHeader('etag', packed.etag);
    res.setHeader('vary', 'accept-encoding');
    if (req.headers['if-none-match'] === packed.etag) {
      res.status(304).end();
      return;
    }
    const accepts = String(req.headers['accept-encoding'] ?? '');
    const [encoding, body] = /(^|[\s,])br(;|,|$)/.test(accepts) ? ['br', packed.brotli]
      : /(^|[\s,])gzip(;|,|$)/.test(accepts) ? ['gzip', packed.gzip] : [undefined, packed.body];
    if (encoding !== undefined) res.setHeader('content-encoding', encoding);
    res.setHeader('content-length', String(body.length));
    res.status(200).end(req.method === 'HEAD' ? undefined : body);
  };
}

/** An SDK's archive, built once on first asking. */
function serveSdk(language: SdkLanguage, model: () => SdkModel): RequestHandler {
  let built: { name: string; body: Buffer; etag: string } | undefined;
  return (req, res) => {
    if (built === undefined) {
      const archive = sdkArchive(model(), language, new Date());
      built = { ...archive, etag: `"${createHash('sha256').update(archive.body).digest('base64url').slice(0, 27)}"` };
    }
    res.setHeader('content-type', 'application/gzip');
    res.setHeader('content-disposition', `attachment; filename="${built.name}"`);
    res.setHeader('access-control-allow-origin', '*');
    res.setHeader('cache-control', 'public, max-age=300');
    res.setHeader('etag', built.etag);
    if (req.headers['if-none-match'] === built.etag) {
      res.status(304).end();
      return;
    }
    res.setHeader('content-length', String(built.body.length));
    res.status(200).end(req.method === 'HEAD' ? undefined : built.body);
  };
}

export function mountReference(app: Express, deps: EdgeDeps): void {
  const { config, limiter } = deps;
  const log = (id: string) => requestLog(deps.logger, { id, method: 'GET', event: 'gateway.request', message: 'request' });
  app.get(OPENAPI_PATH, log('openApiDocument'), limitPerAddress(limiter, config.http.trustProxyHops),
    serve(() => openApiDocument(deps.routes, deps.publicOrigin, SIDE_ENDPOINTS)));
  app.get(ERROR_CODES_PATH, log('errorCodes'), limitPerAddress(limiter, config.http.trustProxyHops),
    serve(() => ({ categories: CATEGORY_STATUS, codes: ERROR_CODES })));
  let model: SdkModel | undefined;
  const sdkModelOnce = (): SdkModel => (model ??= sdkModel(openApiDocument(deps.routes, deps.publicOrigin, SIDE_ENDPOINTS)));
  for (const language of SDK_LANGUAGES) {
    app.get(`${SDKS_PATH}/${language}`, log('downloadSdk'), limitPerAddress(limiter, config.http.trustProxyHops), serveSdk(language, sdkModelOnce));
  }
}
