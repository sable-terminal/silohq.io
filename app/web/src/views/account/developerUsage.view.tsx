'use client';

// Account › Developer usage (ENG-726): what a person's credentials and signed-in tools did. Requests and failures per
// day, each credential and tool with its credits, the routes called most and the errors seen most, and the request
// history, filterable, each request with what it was charged and the reference audit events carry. A holder of
// developer.manage may look at everyone's. The history keeps no inputs and no values, so none are shown; it is kept 90
// days. Days are the organisation's calendar days, as its budgets' are.

import { useMemo } from 'react';
import type { Output } from '../../api/client.api.ts';
import { Badge } from '../../components/badge.component.tsx';
import { Button, LinkButton } from '../../components/button.component.tsx';
import { CopyButton } from '../../components/copy.component.tsx';
import { SelectField } from '../../components/field.component.tsx';
import { Page, Section, Toolbar } from '../../components/page.component.tsx';
import { PagesView, QueryView } from '../../components/query.component.tsx';
import { EmptyNote, EmptyState } from '../../components/states.component.tsx';
import { DataTable } from '../../components/table.component.tsx';
import { Time } from '../../components/time.component.tsx';
import { usePages, useQuery } from '../../data/query.data.ts';
import { useParams } from '../../hooks/params.hook.ts';
import { plural } from '../../utils/format.util.ts';
import styles from './developerUsage.view.module.css';

type Usage = Output<'readDeveloperUsage'>;
type Credits = Output<'listDeveloperCredits'>;
type Request = Output<'listDeveloperRequests'>['requests'][number];

const PERIODS = [{ value: '7', label: 'Last 7 days' }, { value: '30', label: 'Last 30 days' }, { value: '90', label: 'Last 90 days' }] as const;

/** A credential or signed-in tool as a filter value: c:<id> or g:<id>. */
const subjectKey = (s: { credentialId: string | null; grantId: string | null }): string =>
  s.credentialId !== null ? `c:${s.credentialId}` : `g:${s.grantId}`;
const subjectQuery = (key: string): { credentialId?: string; grantId?: string } =>
  key.startsWith('c:') ? { credentialId: key.slice(2) } : key.startsWith('g:') ? { grantId: key.slice(2) } : {};

/** What a request, credential or tool was charged: its tokens and simulations (ENG-734), or a dash for nothing. */
const charged = (c: { tokens: string; simulations: string } | undefined): string => {
  const parts = [
    ...(c === undefined || Number(c.tokens) === 0 ? [] : [plural(Number(c.tokens), 'token')]),
    ...(c === undefined || Number(c.simulations) === 0 ? [] : [simulations(Number(c.simulations))]),
  ];
  return parts.length === 0 ? '—' : parts.join(' · ');
};
const simulations = (n: number): string => `${n.toLocaleString(undefined, { maximumFractionDigits: 2 })} simulation${n === 1 ? '' : 's'}`;
const ms = (n: number): string => (n < 1000 ? `${n} ms` : `${(n / 1000).toFixed(1)} s`);
/** A User-Agent's first product, such as python-requests/2.32.3 or silo-cli/1.0: enough to tell clients apart. */
const clientOf = (userAgent: string): string => userAgent.split(/\s+/)[0]!.slice(0, 40);
const percent = (part: number, whole: number): string => (whole === 0 ? '0%' : `${Math.round((part / whole) * 100)}%`);

/** Requests per day as bars, failures the darker part of each. */
function DailyChart({ days }: { days: Usage['days'] }) {
  const most = Math.max(1, ...days.map((d) => d.requests));
  const width = 720;
  const height = 140;
  const gap = days.length > 45 ? 1 : 3;
  const bar = (width - gap * (days.length - 1)) / days.length;
  const total = days.reduce((n, d) => n + d.requests, 0);
  const failed = days.reduce((n, d) => n + d.failed, 0);
  return (
    <figure className={styles.chart}>
      <svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" role="img"
        aria-label={`${plural(total, 'request')} over ${plural(days.length, 'day')}, ${plural(failed, 'failure')}; the busiest day had ${most}`}>
        {days.map((d, i) => {
          const h = (d.requests / most) * (height - 4);
          const f = (d.failed / most) * (height - 4);
          const x = i * (bar + gap);
          return (
            <g key={d.day}>
              <title>{`${d.day}: ${plural(d.requests, 'request')}, ${plural(d.failed, 'failure')}`}</title>
              <rect x={x} y={0} width={bar} height={height} className={styles.chartHit} />
              {d.requests > 0 ? <rect x={x} y={height - h} width={bar} height={h - f} className={styles.chartOk} rx={1} /> : null}
              {d.failed > 0 ? <rect x={x} y={height - f} width={bar} height={f} className={styles.chartFailed} rx={1} /> : null}
            </g>
          );
        })}
      </svg>
      <figcaption className={styles.chartAxis}>
        <span>{days[0]?.day}</span>
        <span className={styles.legend}>
          <span><i className={styles.swatchOk} aria-hidden="true" />Answered</span>
          <span><i className={styles.swatchFailed} aria-hidden="true" />Failed or refused</span>
        </span>
        <span>{days.at(-1)?.day}</span>
      </figcaption>
    </figure>
  );
}

function Figures({ usage, credits }: { usage: Usage; credits: Credits | undefined }) {
  const total = usage.days.reduce((n, d) => n + d.requests, 0);
  const failed = usage.days.reduce((n, d) => n + d.failed, 0);
  const chargedTokens = credits?.days.reduce((n, d) => n + Number(d.tokens), 0);
  const chargedSimulations = credits?.days.reduce((n, d) => n + Number(d.simulations), 0) ?? 0;
  const slowest = Math.max(0, ...usage.subjects.map((s) => s.p95Ms));
  return (
    <div className={styles.figures}>
      <div className={styles.figure}><span className={styles.figureValue}>{total.toLocaleString()}</span><span className={styles.figureLabel}>Requests</span></div>
      <div className={styles.figure}>
        <span className={styles.figureValue}>{failed.toLocaleString()} <span className={styles.figureNote}>{percent(failed, total)}</span></span>
        <span className={styles.figureLabel}>Failed or refused</span>
      </div>
      <div className={styles.figure}>
        <span className={styles.figureValue}>{chargedTokens === undefined ? '…' : chargedTokens.toLocaleString()}</span>
        <span className={styles.figureLabel}>Tokens charged{chargedSimulations > 0 ? `, and ${simulations(chargedSimulations)}` : ''}</span>
      </div>
      <div className={styles.figure}><span className={styles.figureValue}>{usage.subjects.length === 0 ? '—' : ms(slowest)}</span><span className={styles.figureLabel}>Slowest 5% took at least</span></div>
    </div>
  );
}

function History({ query, everyone, subject, onSubject, usage }: {
  query: Record<string, string>;
  everyone: boolean;
  subject: string;
  onSubject: (key: string) => void;
  usage: Usage;
}) {
  const [params, set] = useParams();
  const outcome = params.get('outcome') ?? '';
  const route = params.get('route') ?? '';
  const code = params.get('code') ?? '';
  const pages = usePages('listDeveloperRequests', (cursor) => ({ query: {
    ...query, limit: 50,
    ...(outcome === 'succeeded' || outcome === 'failed' ? { outcome } : {}),
    ...(route !== '' ? { route } : {}), ...(code !== '' ? { errorCode: code } : {}),
    ...(cursor !== undefined ? JSON.parse(cursor) as { beforeOccurredAt: string; beforeId: string } : {}),
  } as never }), (p) => (p.next === null ? null : JSON.stringify(p.next)), [query, outcome, route, code]);
  const shown = pages.pages.flatMap((p) => p.requests);
  const correlationIds = shown.slice(-200).map((q) => q.correlationId).join(',');
  const credits = useQuery('listDeveloperCredits', correlationIds === '' ? null : { query: { ...query, days: 90, correlationIds } as never });
  const chargedFor = useMemo(() => new Map((credits.data?.requests ?? []).map((q) => [q.correlationId, q])), [credits.data]);
  return (
    <Section title="Request history" description="Each request, newest first. Nothing sent or returned is kept, only what was asked for and how it was answered.">
      <Toolbar>
        <SelectField label="Outcome" value={outcome} placeholder="All" onChange={(e) => set({ outcome: e.target.value })}
          options={[{ value: 'succeeded', label: 'Answered' }, { value: 'failed', label: 'Failed or refused' }]} />
        <SelectField label="Route" value={route} placeholder="Any" onChange={(e) => set({ route: e.target.value })}
          options={usage.routes.map((r) => ({ value: r.route, label: r.route }))} />
        <SelectField label="Error" value={code} placeholder="Any" onChange={(e) => set({ code: e.target.value })}
          options={usage.errors.map((r) => ({ value: r.errorCode, label: r.errorCode }))} />
        {subject !== '' ? <Button size="sm" onClick={() => onSubject('')}>Show every credential</Button> : null}
      </Toolbar>
      <PagesView pages={pages} what="The request history" isEmpty={(ps) => ps.every((p) => p.requests.length === 0)}
        empty={<EmptyNote>No requests match. Change the filters above, or the period.</EmptyNote>}>
        {() => (
          <DataTable label="Requests" rows={shown} rowKey={(q: Request) => q.id} columns={[
            { id: 'when', header: 'When', primary: true, cell: (q: Request) => <Time value={q.occurredAt} exact /> },
            { id: 'who', header: 'Credential or tool', cell: (q: Request) => (
              <button type="button" className={styles.linkButton} onClick={() => onSubject(subjectKey(q))}>{q.subjectName}</button>
            ) },
            ...(everyone ? [{ id: 'person', header: 'Person', cell: (q: Request) => q.personName }] : []),
            { id: 'route', header: 'Route', cell: (q: Request) => <span className={styles.mono}>{q.method} {q.route}</span> },
            { id: 'answer', header: 'Answer', cell: (q: Request) => (q.status < 400
              ? <Badge tone="ok">{q.status}</Badge>
              : <span className={styles.answer}><Badge tone="danger">{q.status}</Badge>{q.errorCode !== null ? <span className={styles.mono}>{q.errorCode}</span> : null}</span>) },
            { id: 'took', header: 'Took', align: 'end', cell: (q: Request) => <span className={styles.mono}>{ms(q.durationMs)}</span> },
            { id: 'credits', header: 'Charged', align: 'end', cell: (q: Request) => <span className={styles.mono}>{charged(chargedFor.get(q.correlationId))}</span> },
            { id: 'client', header: 'Client', cell: (q: Request) => (q.userAgent === null ? <span className={styles.muted}>Not said</span>
              : <span className={styles.mono} title={q.userAgent}>{clientOf(q.userAgent)}</span>) },
            { id: 'ref', header: 'Reference', cell: (q: Request) => (
              <span className={styles.reference}>
                <span className={styles.mono} title="Every audit event of this request carries it">{q.correlationId.slice(0, 8)}</span>
                <CopyButton value={q.correlationId} label="Copy the request's reference" />
              </span>
            ) },
          ]} />
        )}
      </PagesView>
    </Section>
  );
}

export function DeveloperUsage() {
  const [params, set] = useParams();
  const held = useQuery('readMyPermissions', {});
  const manages = held.data?.permissions.some((p) => p.id === 'developer.manage' && p.held) === true;
  const everyone = manages && params.get('whose') === 'everyone';
  const days = PERIODS.some((p) => p.value === params.get('days')) ? params.get('days')! : '30';
  const subject = params.get('subject') ?? '';
  const query = useMemo(() => ({ ...(everyone ? { every: 'true' } : {}), ...subjectQuery(subject) }) as Record<string, string>, [everyone, subject]);
  const usage = useQuery('readDeveloperUsage', { query: { ...query, days: Number(days) } as never });
  const credits = useQuery('listDeveloperCredits', { query: { ...query, days: Number(days) } as never });
  const creditOf = useMemo(() => new Map((credits.data?.subjects ?? []).map((s) => [subjectKey(s), s])), [credits.data]);
  const onSubject = (key: string) => set({ subject: key });

  return (
    <Page title="Developer usage" width="full"
      description="What your credentials and signed-in tools did: requests, failures and the tokens and simulations their work was charged. Kept for 90 days."
      meta={usage.data !== undefined ? <span>Days in {usage.data.timeZone}</span> : undefined}>
      <div className={styles.stack}>
        <Toolbar>
          {manages ? (
            <SelectField label="Whose" value={everyone ? 'everyone' : ''} onChange={(e) => set({ whose: e.target.value, subject: undefined })}
              options={[{ value: '', label: 'Yours' }, { value: 'everyone', label: 'Everyone in your organisation' }]} />
          ) : null}
          <SelectField label="Period" value={days} onChange={(e) => set({ days: e.target.value === '30' ? undefined : e.target.value })} options={PERIODS} />
          {usage.data !== undefined && usage.data.subjects.length > 0 ? (
            <SelectField label="Credential or tool" value={subject} placeholder="All" onChange={(e) => onSubject(e.target.value)}
              options={usage.data.subjects.map((s) => ({ value: subjectKey(s), label: everyone ? `${s.subjectName} (${s.personName})` : s.subjectName }))} />
          ) : null}
        </Toolbar>
        <QueryView query={usage} what="Developer usage">
          {(u) => (u.subjects.length === 0 && subject === '' ? (
            <EmptyState icon="code" title="No requests yet"
              action={<LinkButton href="/account/developer/" variant="primary" icon="code">Make a credential</LinkButton>}>
              {everyone
                ? 'Nobody in your organisation has used Silo from code or a signed-in tool in this period.'
                : 'When a script, pipeline or tool uses one of your credentials or sign-ins, its requests appear here within a few seconds.'}
            </EmptyState>
          ) : (
            <>
              <Figures usage={u} credits={credits.data} />
              <Section title="Requests per day">
                <DailyChart days={u.days} />
              </Section>
              <Section title="By credential or tool" description="Choose one to see only its requests.">
                <DataTable label="Credentials and tools" rows={u.subjects} rowKey={subjectKey} columns={[
                  { id: 'name', header: 'Credential or tool', primary: true, cell: (s) => (
                    <button type="button" className={styles.linkButton} onClick={() => onSubject(subjectKey(s))}>{s.subjectName}</button>
                  ) },
                  { id: 'kind', header: 'Kind', cell: (s) => (s.credentialId !== null ? 'Credential' : 'Signed-in tool') },
                  ...(everyone ? [{ id: 'person', header: 'Person', cell: (s: Usage['subjects'][number]) => s.personName }] : []),
                  { id: 'requests', header: 'Requests', align: 'end', cell: (s) => <span className={styles.mono}>{s.requests.toLocaleString()}</span> },
                  { id: 'failed', header: 'Failed', align: 'end', cell: (s) => <span className={styles.mono}>{s.failed.toLocaleString()} ({percent(s.failed, s.requests)})</span> },
                  { id: 'p95', header: 'Slowest 5%', align: 'end', cell: (s) => <span className={styles.mono}>{ms(s.p95Ms)}</span> },
                  { id: 'credits', header: 'Charged', align: 'end', cell: (s) => <span className={styles.mono}>{charged(creditOf.get(subjectKey(s)))}</span> },
                  { id: 'last', header: 'Last request', cell: (s) => <Time value={s.lastAt} /> },
                ]} />
              </Section>
              <div className={styles.pair}>
                <Section title="Routes called most">
                  {u.routes.length === 0 ? <EmptyNote>None in this period.</EmptyNote> : (
                    <DataTable label="Routes called most" rows={u.routes} rowKey={(r) => r.route} columns={[
                      { id: 'route', header: 'Route', primary: true, cell: (r) => (
                        <button type="button" className={`${styles.linkButton} ${styles.mono}`} onClick={() => set({ route: r.route })}>{r.route}</button>
                      ) },
                      { id: 'n', header: 'Requests', align: 'end', cell: (r) => <span className={styles.mono}>{r.requests.toLocaleString()}</span> },
                      { id: 'f', header: 'Failed', align: 'end', cell: (r) => <span className={styles.mono}>{r.failed.toLocaleString()}</span> },
                    ]} />
                  )}
                </Section>
                <Section title="Errors seen most">
                  {u.errors.length === 0 ? <EmptyNote>No errors in this period.</EmptyNote> : (
                    <DataTable label="Errors seen most" rows={u.errors} rowKey={(e) => e.errorCode} columns={[
                      { id: 'code', header: 'Error', primary: true, cell: (e) => (
                        <button type="button" className={`${styles.linkButton} ${styles.mono}`} onClick={() => set({ code: e.errorCode, outcome: 'failed' })}>{e.errorCode}</button>
                      ) },
                      { id: 'n', header: 'Times', align: 'end', cell: (e) => <span className={styles.mono}>{e.count.toLocaleString()}</span> },
                    ]} />
                  )}
                </Section>
              </div>
              <History query={query} everyone={everyone} subject={subject} onSubject={onSubject} usage={u} />
            </>
          ))}
        </QueryView>
      </div>
    </Page>
  );
}
