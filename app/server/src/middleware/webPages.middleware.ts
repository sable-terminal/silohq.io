// A web client's files (services/gateway/webClient): a GET or HEAD outside the API, from the export loaded at start. The
// gateway serves the customer's web client this way beside /api, and the admin portal the staff console beside /staff
// (ENG-745), each from its own export, so neither host serves the other's pages.
//
// Pages may be opened from anywhere (a link in an email), so the API's cross-site rules do not apply; a page carries no
// data, and its policy allows only its own scripts.

import type { RequestHandler } from 'express';
import { answerFor, type WebClient } from '../services/gateway/webClient.service.ts';

/**
 * ENG-771: one byte range of a file of length size, as a video player asks for it ("bytes=0-", "bytes=100-199",
 * "bytes=-500"); undefined for none, several or one outside the file (then the whole file is sent, as a server may).
 */
export function byteRange(header: string | undefined, size: number): { start: number; end: number } | undefined {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header?.trim() ?? '');
  if (match === null || size === 0 || (match[1] === '' && match[2] === '')) return undefined;
  if (match[1] === '') {
    const suffix = Number(match[2]);
    return suffix === 0 ? undefined : { start: Math.max(0, size - suffix), end: size - 1 };
  }
  const start = Number(match[1]);
  const end = match[2] === '' ? size - 1 : Math.min(Number(match[2]), size - 1);
  return start > end || start >= size ? undefined : { start, end };
}

export interface WebPagesOptions {
  /** The API's prefix on this host: its paths never reach the pages. */
  apiPrefix: string;
  /**
   * same_origin: a page may be framed by the same host's pages (the customer's split screen, D346), and by no other site.
   * deny: never framed (the staff console). The API and every other file keep DENY from the security headers.
   */
  framing: 'same_origin' | 'deny';
}

export function webPages(client: WebClient, options: WebPagesOptions): RequestHandler {
  const { apiPrefix, framing } = options;
  return (req, res, next) => {
    if ((req.method !== 'GET' && req.method !== 'HEAD') || req.path === apiPrefix || req.path.startsWith(`${apiPrefix}/`)) {
      next();
      return;
    }
    // The path as sent: parsed as a URL, //host/... would name another host.
    const query = req.originalUrl.indexOf('?');
    const answer = answerFor(client, req.path, query === -1 ? '' : req.originalUrl.slice(query));
    if (answer === undefined) {
      next();
      return;
    }
    if (answer.kind === 'redirect') {
      res.setHeader('cache-control', 'no-cache');
      res.redirect(308, answer.location);
      return;
    }
    const { file, status } = answer;
    res.setHeader('content-type', file.contentType);
    res.setHeader('etag', file.etag);
    res.setHeader('cache-control', file.immutable ? 'public, max-age=31536000, immutable' : 'no-cache');
    res.setHeader('vary', 'accept-encoding');
    if (file.csp !== undefined) res.setHeader('content-security-policy', file.csp);
    if (file.contentType.startsWith('text/html')) {
      if (framing === 'same_origin') res.setHeader('x-frame-options', 'SAMEORIGIN');
      // No name looked up ahead of a link (a custom piece's frame, 8 Dec 2026, above all): nothing leaves by DNS.
      res.setHeader('x-dns-prefetch-control', 'off');
    }
    if (status === 200 && req.headers['if-none-match'] === file.etag) {
      res.status(304).end();
      return;
    }
    // ENG-771: a video is played by byte ranges, so a player can seek (Safari asks for nothing else).
    if (status === 200 && file.contentType.startsWith('video/')) {
      res.setHeader('accept-ranges', 'bytes');
      const range = byteRange(req.headers.range, file.body.length);
      if (range !== undefined) {
        res.setHeader('content-range', `bytes ${range.start}-${range.end}/${file.body.length}`);
        res.setHeader('content-length', String(range.end - range.start + 1));
        res.status(206);
        if (req.method === 'HEAD') res.end();
        else res.end(file.body.subarray(range.start, range.end + 1));
        return;
      }
    }
    const brotli = file.brotli !== undefined && /(^|[\s,])br(;|,|$)/.test(String(req.headers['accept-encoding'] ?? ''));
    const body = brotli ? file.brotli! : file.body;
    if (brotli) res.setHeader('content-encoding', 'br');
    res.setHeader('content-length', String(body.length));
    res.status(status);
    if (req.method === 'HEAD') res.end();
    else res.end(body);
  };
}
