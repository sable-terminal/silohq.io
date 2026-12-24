'use client';

// Developer docs (Developer Mode, DM10, ENG-731): the guides in docs/developer, as help/developerDocs.generated.ts
// carries them, one at a time with the list beside it and the chosen one in the URL (?guide=), each code block to copy;
// and every error code this Silo can answer with (/api/v1/error-codes.json), found by any word of its code, category or
// message. What the guides' runnable blocks do is checked against a cell by the server's developerDocs test.

import { useEffect, useMemo, useState } from 'react';
import { Badge } from '../../components/badge.component.tsx';
import { Button, LinkButton } from '../../components/button.component.tsx';
import { TextField } from '../../components/field.component.tsx';
import { Markdown } from '../../components/markdown.component.tsx';
import { Page } from '../../components/page.component.tsx';
import { ErrorMessage, Loading } from '../../components/states.component.tsx';
import { DEVELOPER_GUIDES } from '../../help/developerDocs.generated.ts';
import { useParams } from '../../hooks/params.hook.ts';
import styles from './developerDocs.view.module.css';

const ERROR_CODES = 'error-codes';
const SHOWN = 100;

interface ErrorCodeEntry { code: string; categories: string[]; message?: string }
interface ErrorCodeReference { categories: Record<string, number>; codes: ErrorCodeEntry[] }

/** /account/developer-docs/: the guides, and the error codes. */
export function DeveloperDocs() {
  const [params, setParams] = useParams();
  const chosen = params.get('guide') ?? DEVELOPER_GUIDES[0]!.id;
  const at = DEVELOPER_GUIDES.findIndex((g) => g.id === chosen);
  const guide = at === -1 ? undefined : DEVELOPER_GUIDES[at];
  const next = at === -1 ? undefined : DEVELOPER_GUIDES[at + 1];
  const choose = (id: string) => {
    setParams({ guide: id === DEVELOPER_GUIDES[0]!.id ? undefined : id, q: undefined }, { push: true });
    if (typeof window !== 'undefined') window.scrollTo({ top: 0 });
  };

  return (
    <Page title="Developer docs" width="full"
      description="How to use Silo from code: credentials and sign-in, the API, the SDKs and the CLI, errors, limits and examples."
      actions={<><LinkButton href="/account/api-explorer/" icon="search">API explorer</LinkButton><LinkButton href="/account/code-examples/" icon="code">Code examples</LinkButton><LinkButton href="/account/developer/" icon="key">Credentials, SDKs and CLI</LinkButton></>}>
      <div className={styles.docs}>
        <nav aria-label="Guides" className={styles.list}>
          <ul className={styles.items}>
            {DEVELOPER_GUIDES.map((g) => (
              <li key={g.id}>
                <button type="button" className={`${styles.item} ${g.id === chosen ? styles.chosen : ''}`} aria-current={g.id === chosen ? 'page' : undefined}
                  onClick={() => choose(g.id)}>{g.title}</button>
              </li>
            ))}
            <li>
              <button type="button" className={`${styles.item} ${chosen === ERROR_CODES ? styles.chosen : ''}`} aria-current={chosen === ERROR_CODES ? 'page' : undefined}
                onClick={() => choose(ERROR_CODES)}>Every error code</button>
            </li>
          </ul>
        </nav>
        <article className={styles.guide} aria-labelledby="guide-title">
          {guide !== undefined ? (
            <>
              <h2 id="guide-title" className={styles.title}>{guide.title}</h2>
              <Markdown text={guide.markdown} copyCode className={styles.body} />
              {next !== undefined ? (
                <div className={styles.next}>
                  <Button variant="secondary" icon="arrowRight" onClick={() => choose(next.id)}>Next: {next.title}</Button>
                </div>
              ) : null}
            </>
          ) : chosen === ERROR_CODES ? <ErrorCodes text={params.get('q') ?? ''} onText={(q) => setParams({ q: q === '' ? undefined : q })} /> : (
            <p className={styles.note}>There is no such guide. Choose one from the list.</p>
          )}
        </article>
      </div>
    </Page>
  );
}

/** Every error code this Silo can answer with, found by the words given. */
function ErrorCodes({ text, onText }: { text: string; onText: (text: string) => void }) {
  const [reference, setReference] = useState<ErrorCodeReference>();
  const [failed, setFailed] = useState<unknown>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    setFailed(undefined);
    fetch('/api/v1/error-codes.json').then(async (res) => {
      if (!res.ok) throw new Error(`The error codes could not be read (${res.status})`);
      const read = await res.json() as ErrorCodeReference;
      if (live) setReference(read);
    }).catch((error: unknown) => { if (live) setFailed(error); });
    return () => { live = false; };
  }, [attempt]);

  const found = useMemo(() => {
    if (reference === undefined) return [];
    const words = text.toLowerCase().split(/[\s,]+/).filter(Boolean);
    if (words.length === 0) return reference.codes;
    return reference.codes.filter((e) => {
      const haystack = `${e.code} ${e.categories.join(' ')} ${e.message ?? ''}`.toLowerCase();
      return words.every((w) => haystack.includes(w));
    });
  }, [reference, text]);

  return (
    <>
      <h2 id="guide-title" className={styles.title}>Every error code</h2>
      <p className={styles.note}>
        Every code this Silo can answer with, in an error&apos;s <code>code</code>. Each answers with its category&apos;s HTTP status.
        A code with a <code>&lt;name&gt;</code> part has that part filled in when it is raised. See <em>Error codes</em> for what to do with them.
      </p>
      {failed !== undefined ? <ErrorMessage error={failed} onRetry={() => setAttempt((n) => n + 1)} /> : null}
      {reference === undefined && failed === undefined ? <Loading label="Reading the error codes" /> : null}
      {reference !== undefined ? (
        <div className={styles.codes}>
          <TextField label="Find an error code" hideLabel type="search" placeholder="Find an error code: scope, webhook.not_found, rate limited…" value={text}
            onChange={(e) => onText(e.target.value)} />
          <p className={styles.count} role="status">
            {found.length === reference.codes.length ? `${reference.codes.length} codes` : `${found.length} of ${reference.codes.length} codes`}
            {found.length > SHOWN ? `; the first ${SHOWN} shown, so add a word to narrow them` : ''}
          </p>
          {found.length > 0 ? (
            <div className={styles.tableWrap}>
              <table className={styles.table}>
                <thead><tr><th scope="col">Code</th><th scope="col">Category and status</th><th scope="col">Message</th></tr></thead>
                <tbody>
                  {found.slice(0, SHOWN).map((e) => (
                    <tr key={e.code}>
                      <td className={styles.mono}>{e.code}</td>
                      <td>
                        <span className={styles.categories}>
                          {e.categories.length === 0 ? <span className={styles.muted}>carried in an answer</span> : e.categories.map((c) => (
                            <Badge key={c} tone="neutral">{`${c} ${reference.categories[c] ?? ''}`.trim()}</Badge>
                          ))}
                        </span>
                      </td>
                      <td>{e.message ?? <span className={styles.muted}>made when it is raised</span>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : <p className={styles.note}>No code has every one of those words. Try fewer, or part of the code.</p>}
        </div>
      ) : null}
    </>
  );
}
