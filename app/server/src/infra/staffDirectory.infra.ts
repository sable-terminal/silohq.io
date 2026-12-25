// The staff provider's directory (D-50, ENG-750): a member of staff's groups, read at sign-in, for a provider whose ID
// tokens carry none, as Google Workspace's do not.
//
// - Google's Cloud Identity Groups API, searchTransitiveGroups: every group the person belongs to, directly or through
//   another group, each named by its email, in lower case. Pages are followed, to at most ten.
// - The portal calls it as the cell's own service account: the token comes from the metadata server, scoped to reading
//   groups, so no key is kept. Google Workspace gives that service account the Groups Reader admin role.
// - The API is reached through the cell's egress; the metadata server, a link-local address on the node, directly.

import { request } from 'node:http';
import { z } from 'zod';
import { AppError } from '../utils/errors.util.ts';
import type { Egress } from './egress.infra.ts';

export interface StaffDirectory {
  /** The groups the person with this verified email belongs to, by their email in lower case. */
  groupsOf(email: string): Promise<string[]>;
}

const SCOPE = 'https://www.googleapis.com/auth/cloud-identity.groups.readonly';
/** Google groups carry this label; the API asks for a label in every search. */
const GROUP_LABEL = 'cloudidentity.googleapis.com/groups.discussion_forum';
const MAX_PAGES = 10;
const EMAIL = /^[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,253}\.[A-Za-z]{2,63}$/;

const tokenReply = z.object({ access_token: z.string().min(1), expires_in: z.number().int().min(1) });
const pageReply = z.object({
  memberships: z.array(z.object({ groupKey: z.object({ id: z.string().min(1).max(320) }).optional() })).optional(),
  nextPageToken: z.string().max(4_096).optional(),
});

const unavailable = (): AppError =>
  new AppError('unavailable', 'the staff directory could not be read; try again', { code: 'staff.directory_unavailable', retryable: true });
const refusedByDirectory = (): AppError => new AppError('configuration',
  'the staff directory refused this cell: its service account needs the Groups Reader admin role in Google Workspace', { code: 'staff.directory_refused' });

/** A token for the node's service account, scoped to reading groups, from the metadata server. */
function metadataToken(host: string, timeoutMs: number): Promise<{ token: string; expiresIn: number }> {
  return new Promise((resolve, reject) => {
    const url = new URL(`http://${host}/computeMetadata/v1/instance/service-accounts/default/token`);
    url.searchParams.set('scopes', SCOPE);
    const req = request(url, { method: 'GET', headers: { 'metadata-flavor': 'Google' }, timeout: timeoutMs }, (res) => {
      const chunks: Buffer[] = [];
      let size = 0;
      res.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > 64 * 1024) req.destroy();
        else chunks.push(chunk);
      });
      res.on('end', () => {
        try {
          const parsed = tokenReply.safeParse(JSON.parse(Buffer.concat(chunks).toString('utf8')));
          if (res.statusCode !== 200 || !parsed.success) return reject(unavailable());
          resolve({ token: parsed.data.access_token, expiresIn: parsed.data.expires_in });
        } catch {
          reject(unavailable());
        }
      });
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => reject(unavailable()));
    req.end();
  });
}

export function createStaffDirectory(options: { url: string; metadataHost: string; egress: Egress; timeoutMs?: number }): StaffDirectory {
  const timeoutMs = options.timeoutMs ?? 5_000;
  let cached: { token: string; until: number } | undefined;
  let pending: Promise<string> | undefined;
  const token = async (): Promise<string> => {
    if (cached !== undefined && cached.until > Date.now()) return cached.token;
    pending ??= metadataToken(options.metadataHost, timeoutMs).then((t) => {
      cached = { token: t.token, until: Date.now() + Math.max(0, t.expiresIn - 60) * 1000 };
      return t.token;
    }).finally(() => { pending = undefined; });
    return pending;
  };

  return {
    async groupsOf(email) {
      // The email goes into the search's expression, so it is only ever an address.
      if (!EMAIL.test(email)) throw new AppError('validation', 'the staff provider gave no usable email', { code: 'staff.directory_email' });
      const groups = new Set<string>();
      let pageToken: string | undefined;
      for (let page = 0; page < MAX_PAGES; page += 1) {
        const url = new URL('/v1/groups/-/memberships:searchTransitiveGroups', options.url);
        url.searchParams.set('query', `member_key_id == '${email}' && '${GROUP_LABEL}' in labels`);
        url.searchParams.set('pageSize', '200');
        if (pageToken !== undefined) url.searchParams.set('pageToken', pageToken);
        let reply: Awaited<ReturnType<Egress['send']>>;
        try {
          reply = await options.egress.send({ url, method: 'GET', headers: { authorization: `Bearer ${await token()}`, accept: 'application/json' } });
        } catch (error) {
          throw error instanceof AppError && error.code === 'staff.directory_unavailable' ? error : unavailable();
        }
        if (reply.status === 401 || reply.status === 403) {
          cached = undefined;
          throw refusedByDirectory();
        }
        if (reply.status !== 200) throw unavailable();
        let parsed: z.infer<typeof pageReply>;
        try {
          parsed = pageReply.parse(JSON.parse(Buffer.from(reply.body).toString('utf8')));
        } catch {
          throw unavailable();
        }
        for (const membership of parsed.memberships ?? []) {
          if (membership.groupKey !== undefined) groups.add(membership.groupKey.id.toLowerCase());
        }
        pageToken = parsed.nextPageToken === undefined || parsed.nextPageToken === '' ? undefined : parsed.nextPageToken;
        if (pageToken === undefined) break;
      }
      return [...groups].sort();
    },
  };
}
