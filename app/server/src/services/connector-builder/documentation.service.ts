// The AI builder's inputs that are addresses, not documents (spec 16.3): a specification or
// documentation URL, read and recognised as what it is; or a system's base URL alone, whose
// well-known description addresses are tried in turn. What is found is drafted as the builder
// drafts any document: a specification without a model, documentation written for people
// through the model (it never sees a record value).

import type { Documentation } from '../../contracts/connector-builder/build.contract.ts';

/** Well-known addresses of a service's own description, on its base URL, in the order tried. */
export const WELL_KNOWN = ['/openapi.json', '/openapi.yaml', '/swagger.json', '/v3/api-docs', '/api-docs', '/swagger/v1/swagger.json',
  '/.well-known/openapi.json', '/$metadata', '?wsdl'] as const;

const MAX_TEXT = 20_000;

/** A fetched document as the builder's documentation: a description it compiles, or text for the model. */
export function recognise(text: string, contentType: string, url: string): { documentation: Exclude<Documentation, { kind: 'email' | 'url' | 'base_url' }>; truncated: boolean } {
  const trimmed = text.trimStart();
  if (trimmed.startsWith('{')) {
    try {
      const doc = JSON.parse(trimmed) as Record<string, unknown>;
      if (typeof doc['openapi'] === 'string' || typeof doc['swagger'] === 'string') return { documentation: { kind: 'openapi', text }, truncated: false };
      if (doc['__schema'] !== undefined || (doc['data'] as Record<string, unknown> | undefined)?.['__schema'] !== undefined) {
        return { documentation: { kind: 'graphql', text }, truncated: false };
      }
    } catch {
      // Not JSON after all: read on.
    }
  }
  if (/^(openapi|swagger)\s*:/m.test(trimmed.slice(0, 4_000))) return { documentation: { kind: 'openapi', text }, truncated: false };
  if (/<(\w+:)?Edmx[\s>]/.test(trimmed.slice(0, 4_000))) return { documentation: { kind: 'odata', text }, truncated: false };
  if (/<(\w+:)?definitions[\s>]/.test(trimmed.slice(0, 4_000)) && /wsdl/i.test(trimmed.slice(0, 4_000))) return { documentation: { kind: 'wsdl', text }, truncated: false };
  if (!/<html/i.test(trimmed.slice(0, 2_000)) && /(^|\n)\s*(type\s+Query\b|schema\s*\{)/.test(trimmed)) return { documentation: { kind: 'graphql', text }, truncated: false };
  // Documentation for people: an HTML page's text, its title the page's own; plain text as it is.
  const html = contentType.includes('html') || /<html/i.test(trimmed.slice(0, 2_000));
  const title = (html ? /<title[^>]*>([^<]{1,200})<\/title>/i.exec(trimmed)?.[1]?.trim() : undefined) || new URL(url).host;
  const words = html
    ? trimmed.replace(/<(script|style|nav|footer)[\s\S]*?<\/\1>/gi, ' ').replace(/<br\s*\/?>|<\/(p|div|li|h[1-6]|tr|pre)>/gi, '\n').replace(/<[^>]+>/g, ' ')
      .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
    : trimmed;
  const clean = words.replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n\n').trim();
  return { documentation: { kind: 'text', title: title.slice(0, 200), text: clean.slice(0, MAX_TEXT) || title }, truncated: clean.length > MAX_TEXT };
}

/** Whether a recognised document is a service's own description (what the base URL alone is looked for as). */
export const isDescription = (d: { kind: string }): boolean => d.kind === 'openapi' || d.kind === 'wsdl' || d.kind === 'odata' || d.kind === 'graphql';

// ----------------------------------------------------------------------------- D368: reading a documentation section

/** D368: a documentation page as the builder reads it: its main content as text, its headings, and the pages it links to. */
export interface ReadPage {
  url: string;
  title: string;
  text: string;
  headings: string[];
  /** Absolute, on the page's own host, without query or fragment, each once. */
  links: string[];
  /** D371: links to other sites with their words ("Go to Branding", into a provider's console), https only, each once: where a setup step is done. */
  away: { text: string; url: string }[];
}

const ENTITIES: Readonly<Record<string, string>> = { '&nbsp;': ' ', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&apos;': "'", '&amp;': '&' };
const decode = (t: string): string => t.replace(/&(nbsp|lt|gt|quot|#39|apos|amp);/g, (m) => ENTITIES[m] ?? m);
// What is hidden from a screen reader is decoration (an icon font's ligature, "menu"), never the page's words.
const asText = (html: string): string => decode(html.replace(/<(script|style|nav|footer|svg)[\s\S]*?<\/\1>/gi, ' ')
  .replace(/<(span|i|em|div)\b[^>]*\baria-hidden\s*=\s*["']true["'][^>]*>[^<]*<\/\1>/gi, ' ')
  .replace(/<br\s*\/?>|<\/(p|div|li|h[1-6]|tr|pre|td|th|dt|dd)>/gi, '\n').replace(/<[^>]+>/g, ' '))
  .replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim();

/**
 * A page's main content (its main or article element, where it has one, so a site's menus are
 * not read as the page), its headings, and every link on the whole page (menus are where a
 * documentation site lists its other pages).
 */
export function readPage(body: string, contentType: string, url: string): ReadPage {
  const html = contentType.includes('html') || /<html/i.test(body.slice(0, 2_000));
  if (!html) return { url, title: new URL(url).pathname, text: body.trim(), headings: [], links: [], away: [] };
  const host = new URL(url).host;
  const links = [...new Set([...body.matchAll(/<a\s[^>]*?href\s*=\s*["']([^"'#]+)/gi)].flatMap((m) => {
    try {
      const to = new URL(decode(m[1]!), url);
      return to.host === host && (to.protocol === 'https:' || to.protocol === 'http:') ? [`${to.origin}${to.pathname}`] : [];
    } catch {
      return [];
    }
  }))];
  const main = /<main[\s>][\s\S]*<\/main>/i.exec(body)?.[0] ?? /<article[\s>][\s\S]*<\/article>/i.exec(body)?.[0] ?? body;
  const away = new Map<string, string>();
  for (const m of main.matchAll(/<a\s[^>]*?href\s*=\s*["'](https:\/\/[^"'#]+)["'][^>]*>([\s\S]{1,300}?)<\/a>/gi)) {
    try {
      const to = new URL(decode(m[1]!));
      const text = asText(m[2]!).replace(/\s+/g, ' ').trim();
      if (to.host !== host && text !== '' && text.length <= 80 && !away.has(to.href) && away.size < 40) away.set(to.href, text);
    } catch {
      // Not an address: not a link.
    }
  }
  const headings = [...main.matchAll(/<h([1-3])[^>]*>([\s\S]*?)<\/h\1>/gi)].map((m) => asText(m[2]!).replace(/\s+/g, ' ')).filter((h) => h !== '').slice(0, 40);
  const title = decode(/<title[^>]*>([^<]{1,200})<\/title>/i.exec(body)?.[1]?.trim() ?? '') || host;
  return { url, title: title.slice(0, 200), text: asText(main), headings, links, away: [...away].map(([to, text]) => ({ text, url: to })) };
}

/**
 * The section of a documentation site a page sits in: its host and the first three folders of
 * its path, fewer for a shorter path (https://example.com/a/b/c/reference/rest is in
 * https://example.com/a/b/c/). The builder reads every page under it.
 */
export function sectionOf(url: string): string {
  const at = new URL(url);
  const folders = at.pathname.split('/').filter((s) => s !== '');
  // The last part is a page, unless the address ends with a slash: then it too is a folder.
  const depth = at.pathname.endsWith('/') ? folders.length : folders.length - 1;
  const kept = folders.slice(0, Math.min(3, Math.max(0, depth)));
  return `${at.origin}/${kept.map((f) => `${f}/`).join('')}`;
}

