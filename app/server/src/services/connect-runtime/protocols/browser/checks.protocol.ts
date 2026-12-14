// What the browser engine (D327) says about a manifest at save, beside the schema: its steps go
// only where the connection may (a path under its base URL, or one of its origins), fill in only
// what their place has (a sign-in and a read: the connection's parameters; a record's page: its
// identifier too; a write: the record's values), type the login only where the connection has
// one, and read every field the object declares. A sign-in reads no records.

import { BROWSER_FILTER_OPS, browserPlaceholders, EXTRACTING, stepTemplates, type BrowserScope, type BrowserStep } from '../../../../contracts/connect/browserSteps.contract.ts';
import type { Manifest } from '../../../../contracts/connect/manifest.contract.ts';
import type { ProtocolIssue } from '../checks.protocol.ts';

type Scope = BrowserScope;

/** The fields a list of steps reads: a table's columns, a list's fields, a read's field. */
export function fieldsRead(steps: readonly BrowserStep[]): Set<string> {
  const out = new Set<string>();
  for (const step of steps) {
    if (step.do === 'table') Object.keys(step.columns).forEach((f) => out.add(f));
    if (step.do === 'list') Object.keys(step.fields).forEach((f) => out.add(f));
    if (step.do === 'read') out.add(step.field);
  }
  return out;
}

function originOf(url: string): string | undefined {
  try {
    const u = new URL(url);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.origin : undefined;
  } catch {
    return undefined;
  }
}

export function browserChecks(m: Manifest): ProtocolIssue[] {
  if (m.protocol.kind !== 'browser') return [];
  const issues: ProtocolIssue[] = [];
  const params = new Set(m.params.map((p) => p.name));
  const base = m.transport.baseUrl === undefined ? undefined : originOf(m.transport.baseUrl);
  const origins = new Set([...(base === undefined ? [] : [base]), ...m.protocol.origins.map((o) => originOf(o) ?? o)]);
  const login = m.auth.strategy === 'username_password';
  if (login && !(['username', 'password'] as const).every((role) => m.auth.fields.some((f) => f.role === role && (role === 'username' || f.kind === 'secret')))) {
    issues.push({ path: 'auth.fields', code: 'browser.login_fields', message: 'a browser login is a username and a secret password' });
  }

  const check = (steps: readonly BrowserStep[], path: string, allowed: readonly Scope[], reads: boolean, writes = false) => {
    if (steps.filter((s) => s.do === 'download').length > 1) {
      issues.push({ path, code: 'browser.downloads', message: 'a read downloads one file' });
    }
    steps.forEach((step, i) => {
      const at = `${path}.${i}`;
      if (!reads && (EXTRACTING as readonly string[]).includes(step.do)) {
        issues.push({ path: at, code: 'browser.sign_in_reads', message: 'a sign-in reads no records: the object\'s steps do' });
      }
      if (step.do === 'fill' && step.login !== undefined && !login) {
        issues.push({ path: at, code: 'browser.login_undeclared', message: 'a step types the login, and the connection has none: its auth is username_password' });
      }
      if (step.do === 'fill' && step.login === 'otp' && !m.auth.fields.some((f) => f.role === 'otp_secret' && f.kind === 'secret')) {
        issues.push({ path: at, code: 'browser.otp_undeclared', message: 'a step types a one-time code: the login declares its authenticator secret (a secret field, role otp_secret)' });
      }
      if (step.do === 'upload' && !writes) {
        issues.push({ path: at, code: 'browser.upload_place', message: 'only a write uploads a file' });
      }
      if (step.do === 'download' && (!reads || writes)) {
        issues.push({ path: at, code: 'browser.download_place', message: 'only a read downloads a file' });
      }
      if (step.do === 'goto' && !step.url.startsWith('/')) {
        const origin = originOf(step.url.replace(/\{[^{}]*\}/g, 'x'));
        if (origin === undefined || !origins.has(origin)) {
          issues.push({ path: `${at}.url`, code: 'browser.origin_undeclared', message: 'a page is a path under the base URL, or a URL of an origin the manifest names' });
        }
        if (/^[a-z]+:\/\/[^/]*\{/i.test(step.url)) {
          issues.push({ path: `${at}.url`, code: 'browser.origin_placeholder', message: 'a page\'s origin is written out: placeholders go in its path and query' });
        }
      }
      for (const text of stepTemplates(step)) {
        for (const p of browserPlaceholders(text)) {
          if (!allowed.includes(p.scope)) {
            issues.push({ path: at, code: 'browser.placeholder_scope', message: `{${p.scope}${p.name === '' ? '' : `.${p.name}`}} has no value in this step's place` });
          } else if (p.scope === 'params' && !params.has(p.name)) {
            issues.push({ path: at, code: 'browser.param_undeclared', message: `{params.${p.name}} names no parameter of the connection` });
          }
        }
      }
    });
  };

  check(m.protocol.signIn, 'protocol.signIn', ['params'], false);
  m.objects.forEach((o, i) => {
    if (o.source.kind !== 'browser') return;
    const at = `objects.${i}`;
    check(o.source.steps, `${at}.source.steps`, ['params', 'filter', 'sort'], true);
    const read = fieldsRead(o.source.steps);
    // A downloaded file's columns are its own: its fields are read by their paths from it.
    const downloaded = o.source.steps.some((s) => s.do === 'download');
    if (read.size === 0 && !downloaded) issues.push({ path: `${at}.source.steps`, code: 'browser.reads_nothing', message: 'an object\'s steps read its records: a table, a list, a read or a download' });
    const record = o.source.record;
    if (record !== undefined) {
      check(record, `${at}.source.record`, ['params', 'identifier'], true);
      if (!record.some((s) => stepTemplates(s).some((t) => browserPlaceholders(t).some((p) => p.scope === 'identifier')))) {
        issues.push({ path: `${at}.source.record`, code: 'browser.record_unnamed', message: 'a record\'s steps name it: {identifier} in a page or a value' });
      }
    }
    const recordRead = record === undefined ? undefined : fieldsRead(record);
    o.fields.forEach((f, j) => {
      if (f.value !== undefined) {
        issues.push({ path: `${at}.fields.${j}`, code: 'browser.field_value', message: 'a browser field is read from the page: its path names the step\'s field' });
        return;
      }
      const key = f.path ?? f.name;
      if (downloaded) return;
      if (!read.has(key)) issues.push({ path: `${at}.fields.${j}`, code: 'browser.field_unread', message: `no step reads ${key}` });
      else if (recordRead !== undefined && !recordRead.has(key)) {
        issues.push({ path: `${at}.fields.${j}`, code: 'browser.field_unread', message: `the record's steps do not read ${key}` });
      }
    });
    // D327, limit 5: a read narrowed at the source by its steps: each filter and sort the object declares is in them
    // ({filter.<field>.<op>}, {sort.<field>}), and each they carry is declared. One record by its identifier may be
    // read on its own page (its record's steps) instead.
    const id = o.identifier.length === 1 ? o.identifier[0] : undefined;
    const carried = new Set(o.source.steps.flatMap((s) => stepTemplates(s).flatMap((t) => browserPlaceholders(t)))
      .filter((p) => p.scope === 'filter' || p.scope === 'sort').map((p) => `${p.scope}:${p.name}`));
    const pathOf = (field: string) => { const f = o.fields.find((x) => x.name === field); return f?.path ?? f?.name ?? field; };
    const declaredHere = new Set<string>();
    o.pushdown.filters.forEach((f, j) => {
      f.ops.forEach((op) => {
        const key = `filter:${pathOf(f.field)}.${op}`;
        declaredHere.add(key);
        if (!(BROWSER_FILTER_OPS as readonly string[]).includes(op)) {
          issues.push({ path: `${at}.pushdown.filters.${j}`, code: 'browser.pushdown', message: `a page is narrowed by ${BROWSER_FILTER_OPS.join(', ')}` });
        } else if (!carried.has(key) && !(record !== undefined && f.field === id && op === 'eq')) {
          issues.push({ path: `${at}.pushdown.filters.${j}`, code: 'browser.pushdown', message: `no step carries {filter.${pathOf(f.field)}.${op}}: the source would not narrow by it` });
        }
      });
    });
    o.pushdown.sort.forEach((sort, j) => {
      const key = `sort:${pathOf(sort.field)}`;
      declaredHere.add(key);
      if (!carried.has(key)) issues.push({ path: `${at}.pushdown.sort.${j}`, code: 'browser.pushdown', message: `no step carries {sort.${pathOf(sort.field)}}: the source would not sort by it` });
    });
    for (const key of carried) {
      if (!declaredHere.has(key)) {
        issues.push({ path: `${at}.source.steps`, code: 'browser.pushdown_undeclared', message: `{${key.replace(':', '.')}} is filled only by a filter or sort the object declares in pushdown` });
      }
    }
    // Writes: the system's own forms, filled with the record's values, each seeing its confirmation.
    const writes = o.writes;
    if (writes === undefined) return;
    const fields = new Set(o.fields.map((f) => f.path ?? f.name));
    const writeSteps = (steps: readonly BrowserStep[] | undefined, path: string, scopes: readonly Scope[]) => {
      if (steps === undefined) return;
      check(steps, path, scopes, true, true);
      steps.forEach((s, k) => {
        if (s.do === 'table' || s.do === 'list' || s.do === 'download') {
          issues.push({ path: `${path}.${k}`, code: 'browser.write_reads', message: 'a write reads no table or list: a read step may take a value the system gave' });
        }
        if (s.do === 'read' && !fields.has(s.field)) {
          issues.push({ path: `${path}.${k}`, code: 'browser.write_read_unknown', message: `${s.field} is not a field of the object` });
        }
      });
      if (!steps.some((s) => s.do === 'expect')) {
        issues.push({ path, code: 'browser.write_unconfirmed', message: 'a write expects the system\'s confirmation: an expect step it must see, or it failed' });
      }
    };
    writeSteps(writes.create?.browser, `${at}.writes.create.browser`, ['params', 'values']);
    for (const op of ['update', 'updateFull', 'delete', 'upsert'] as const) writeSteps(writes[op]?.browser, `${at}.writes.${op}.browser`, ['params', 'values', 'identifier']);
    writes.custom.forEach((c, j) => writeSteps(c.browser, `${at}.writes.custom.${j}.browser`, ['params', 'values', 'identifier']));
  });
  return issues;
}
