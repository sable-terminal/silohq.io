'use client';

// The API explorer (Developer Mode, DM9, ENG-730): every operation this Silo's specification lists (/api/v1/openapi.json),
// found by any word of its name, path or description. Each shows what it takes and needs; "Try it" sends it as the
// signed-in person, under the same checks as Silo's own pages (a call that changes something asks first and is recorded
// as theirs); and the same call is shown as code to copy: Silo's CLI, curl, and the TypeScript, Python and Go SDKs this
// Silo serves. The operation, the search and the language are kept in the URL, so a link opens the same place.

import { useEffect, useMemo, useState } from 'react';
import { Badge } from '../../components/badge.component.tsx';
import { Banner } from '../../components/banner.component.tsx';
import { Button, LinkButton } from '../../components/button.component.tsx';
import { CopyButton } from '../../components/copy.component.tsx';
import { ConfirmDialog } from '../../components/dialog.component.tsx';
import { SelectField, TextArea, TextField } from '../../components/field.component.tsx';
import { Page, Section } from '../../components/page.component.tsx';
import { EmptyState, ErrorMessage, Loading } from '../../components/states.component.tsx';
import { TabPanel, Tabs, useTab, type TabDef } from '../../components/tabs.component.tsx';
import { useParams } from '../../hooks/params.hook.ts';
import {
  callPath, changes, cliCode, curlCode, goCode, parseSpec, pythonCode, search, skeleton, typescriptCode, type ApiOperation, type ApiSpec, type CallInput,
} from '../../utils/apiSpec.util.ts';
import styles from './apiExplorer.view.module.css';

type Language = 'cli' | 'curl' | 'typescript' | 'python' | 'go';
const LANGUAGES: readonly TabDef<Language>[] = [
  { id: 'cli', label: 'Silo CLI' }, { id: 'curl', label: 'curl' }, { id: 'typescript', label: 'TypeScript' }, { id: 'python', label: 'Python' }, { id: 'go', label: 'Go' },
];

const METHOD_TONE = { GET: 'info', POST: 'accent', PUT: 'warn', PATCH: 'warn', DELETE: 'danger' } as const;

interface Sent { status: number; ok: boolean; ms: number; reference: string | null; text: string }

/** Text as JSON, indented, where it is JSON. */
function pretty(text: string): string {
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return text;
  }
}

/** An Idempotency-Key for one try: a new one each time, as a retry by hand is a new request. */
const newKey = (): string => crypto.randomUUID().replace(/-/g, '');

function Operation({ op, spec, origin }: { op: ApiOperation; spec: ApiSpec; origin: string }) {
  const [values, setValues] = useState<Record<string, string>>({});
  const [bodyText, setBodyText] = useState(() => (op.body === undefined ? '' : JSON.stringify(skeleton(op.body, spec.schemas), null, 2)));
  const [sent, setSent] = useState<Sent | undefined>();
  const [failure, setFailure] = useState<unknown>();
  const [running, setRunning] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [language, setLanguage] = useTab(LANGUAGES, 'lang');

  let body: unknown;
  let bodyError: string | undefined;
  if (op.body !== undefined && bodyText.trim() !== '') {
    try {
      body = JSON.parse(bodyText);
    } catch (e) {
      bodyError = `Not JSON yet: ${(e as Error).message}`;
    }
  }
  const missing = op.params.filter((p) => p.required && (values[p.name] ?? '').trim() === '').map((p) => p.name);
  const input: CallInput = { values, body };
  const blocked = missing.length > 0 ? `Fill in ${missing.join(', ')} first` : bodyError !== undefined ? 'Make the body JSON first' : undefined;

  const send = async (): Promise<{ ok: boolean; error?: unknown }> => {
    setRunning(true);
    setFailure(undefined);
    const started = performance.now();
    try {
      const res = await fetch(callPath(op, values), {
        method: op.method, credentials: 'same-origin',
        headers: { accept: 'application/json', ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(op.keyed ? { 'idempotency-key': newKey() } : {}) },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      const text = await res.text();
      setSent({ status: res.status, ok: res.ok, ms: Math.round(performance.now() - started), reference: res.headers.get('x-correlation-id'), text: pretty(text) });
      return { ok: true };
    } catch (error) {
      setFailure(error);
      return { ok: false, error };
    } finally {
      setRunning(false);
    }
  };

  const code = { cli: cliCode, curl: curlCode, typescript: typescriptCode, python: pythonCode, go: goCode }[language](op, input, origin);
  // The scope is shown as a badge, so its sentence is left out here.
  const paragraphs = op.description.split(/\n\n+/).filter((p) => p.trim() !== '' && !p.startsWith('Scope:'));

  return (
    <div className={styles.operation}>
      <header className={styles.heading}>
        <div className={styles.route}>
          <Badge tone={METHOD_TONE[op.method]}>{op.method}</Badge>
          <code className={styles.path}>{op.path}</code>
        </div>
        <h2 className={styles.name}>{op.name}</h2>
        <div className={styles.facts}>
          {op.scope !== null ? <Badge tone="neutral" title="What a credential or sign-in needs for this">Scope {op.scope}</Badge> : <Badge tone="neutral">Any token</Badge>}
          {changes(op) ? <Badge tone="warn" icon="edit">Changes things</Badge> : <Badge tone="ok">Reads only</Badge>}
          {op.keyed ? <Badge tone="neutral" title="A retry with the same key returns the first result">Idempotency-Key</Badge> : null}
        </div>
        {op.deprecated !== undefined ? <Banner tone="warn" title="Due to go">{op.deprecated}</Banner> : null}
        {paragraphs.map((p) => <p key={p} className={styles.about}>{p.replace(/`/g, '')}</p>)}
      </header>

      <Section title="Try it" description="Sent as you, under the same checks as Silo's own pages: it can do only what you can do here.">
        <div className={styles.form}>
          {op.params.length === 0 && op.body === undefined ? <p className={styles.note}>It takes nothing: send it as it is.</p> : null}
          {op.params.map((p) => {
            const hint = `${p.in === 'path' ? 'In the path' : 'In the query'}, ${p.type}${p.required ? '' : ', optional'}${p.description !== undefined ? `: ${p.description}` : ''}`;
            const set = (v: string) => setValues((was) => ({ ...was, [p.name]: v }));
            return p.values !== undefined && p.values.length > 0 ? (
              <SelectField key={p.name} label={p.name} hint={hint} required={p.required} value={values[p.name] ?? ''} onChange={(e) => set(e.target.value)}
                placeholder={p.required ? 'Choose one' : 'Leave it out'} options={p.values.map((v) => ({ value: v, label: v }))} />
            ) : (
              <TextField key={p.name} label={p.name} hint={hint} required={p.required} value={values[p.name] ?? ''} onChange={(e) => set(e.target.value)}
                inputMode={p.type === 'integer' || p.type === 'number' ? 'numeric' : undefined} />
            );
          })}
          {op.body !== undefined ? (
            <TextArea label="Body" hint={`JSON${op.bodyRequired ? '' : ', optional'}: its required fields to start with`} value={bodyText} rows={Math.min(16, Math.max(4, bodyText.split('\n').length + 1))}
              onChange={(e) => setBodyText(e.target.value)} error={bodyError} className={styles.mono} spellCheck={false} />
          ) : null}
          <div className={styles.send}>
            <Button variant="primary" icon="send" pending={running} blocked={blocked} onClick={() => (changes(op) ? setConfirming(true) : void send())}>Send</Button>
            <span className={styles.note}>{changes(op) ? 'It changes things in Silo: you are asked first.' : 'It only reads.'}</span>
          </div>
        </div>
        {failure !== undefined ? <ErrorMessage error={failure} /> : null}
        {sent !== undefined ? (
          <div className={styles.answer} aria-live="polite">
            <p className={styles.status}>
              <Badge tone={sent.ok ? 'ok' : 'danger'}>{sent.status}</Badge>
              <span>{sent.ok ? 'Answered' : 'Refused'} in {sent.ms} ms</span>
              {sent.reference !== null ? <><span className={styles.mono}>{sent.reference}</span><CopyButton value={sent.reference} label="Copy its reference" /></> : null}
            </p>
            <pre className={styles.code} aria-label="Answer">{sent.text === '' ? '(no body)' : sent.text}</pre>
          </div>
        ) : null}
        <ConfirmDialog open={confirming} onClose={() => setConfirming(false)} title={`Send ${op.name}?`} confirmLabel="Send it" onConfirm={send}>
          <p>This changes things in Silo as you, and is recorded as yours, as if you did it here. What needs approval waits for it.</p>
        </ConfirmDialog>
      </Section>

      <Section title="Code" description="The same call from code, as you filled it in. The SDKs are this Silo's own (Developer, SDKs), already pointed at this Silo.">
        <Tabs tabs={LANGUAGES} current={language} onChange={setLanguage} label="Language" group="code" />
        <TabPanel id={language} group="code">
          <div className={styles.codeBox}>
            <pre className={styles.code} aria-label={`${LANGUAGES.find((l) => l.id === language)!.label} code`}>{code}</pre>
            <div className={styles.copy}><CopyButton value={code} label="Copy the code" /></div>
          </div>
        </TabPanel>
      </Section>
    </div>
  );
}

/** /account/api-explorer/: find an operation, try it as yourself, and copy code that does the same. */
export function ApiExplorer() {
  const [spec, setSpec] = useState<ApiSpec | undefined>();
  const [failed, setFailed] = useState<unknown>();
  const [attempt, setAttempt] = useState(0);
  const [params, setParams] = useParams();
  const text = params.get('q') ?? '';
  const chosen = params.get('op') ?? undefined;
  const origin = typeof window === 'undefined' ? '' : window.location.origin;

  useEffect(() => {
    let live = true;
    setFailed(undefined);
    fetch('/api/v1/openapi.json').then(async (res) => {
      if (!res.ok) throw new Error(`The specification could not be read (${res.status})`);
      const document = await res.json() as Record<string, unknown>;
      if (live) setSpec(parseSpec(document));
    }).catch((error: unknown) => { if (live) setFailed(error); });
    return () => { live = false; };
  }, [attempt]);

  const found = useMemo(() => (spec === undefined ? [] : search(spec, text)), [spec, text]);
  const groups = useMemo(() => {
    const byArea = new Map<string, ApiOperation[]>();
    for (const op of found) byArea.set(op.area, [...(byArea.get(op.area) ?? []), op]);
    return [...byArea.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }, [found]);
  const op = spec?.operations.find((o) => o.name === chosen);

  return (
    <Page title="API explorer" width="full"
      description="Every operation you can call from code, from this Silo's own specification. Find one, try it as yourself, then copy code that does the same."
      actions={<><LinkButton href="/account/developer-docs/" icon="help">Docs</LinkButton><LinkButton href="/account/code-examples/" icon="code">Code examples</LinkButton><LinkButton href="/account/developer/" icon="key">Credentials, SDKs and CLI</LinkButton></>}>
      {failed !== undefined ? <ErrorMessage error={failed} onRetry={() => setAttempt((n) => n + 1)} /> : null}
      {spec === undefined && failed === undefined ? <Loading label="Reading the specification" /> : null}
      {spec !== undefined ? (
        <div className={styles.explorer}>
          <aside className={styles.list}>
            <TextField label="Find an operation" hideLabel placeholder="Find an operation: webhook events, branch, sql…" type="search" value={text}
              onChange={(e) => setParams({ q: e.target.value })} />
            <p className={styles.count}>{found.length === spec.operations.length ? `${spec.operations.length} operations` : `${found.length} of ${spec.operations.length} operations`}</p>
            <nav aria-label="Operations" className={styles.groups}>
              {groups.map(([area, ops]) => (
                <div key={area} className={styles.group}>
                  <h3 className={styles.area} title={spec.areas.get(area)}>{(spec.areas.get(area) ?? area).split(':')[0]}</h3>
                  <ul className={styles.ops}>
                    {ops.map((o) => (
                      <li key={o.name}>
                        <button type="button" className={`${styles.op} ${o.name === chosen ? styles.chosen : ''}`} aria-current={o.name === chosen ? 'true' : undefined}
                          onClick={() => setParams({ op: o.name, lang: undefined }, { push: true })}>
                          <span className={`${styles.method} ${styles[`m_${o.method}`]}`}>{o.method}</span>
                          <span className={styles.opName}>{o.name}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
              {found.length === 0 ? <p className={styles.note}>No operation has every one of those words. Try fewer, or another word for it.</p> : null}
            </nav>
          </aside>
          <div className={styles.detail}>
            {op !== undefined ? <Operation key={op.name} op={op} spec={spec} origin={origin} /> : (
              <EmptyState icon="code" title="Choose an operation" ghost="none">
                Find one on the left by what it does, then try it here as yourself. Every operation is one Silo&apos;s own pages use, under the same permissions.
              </EmptyState>
            )}
          </div>
        </div>
      ) : null}
    </Page>
  );
}
