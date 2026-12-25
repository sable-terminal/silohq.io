'use client';

// Apps and tools as one library (ENG-563, "fewer, plainer pages in Manage Silo"): everything the organisation built to
// work with its data, in one list, filtered by kind and found by name. Each opens where it is worked on (an app's editor,
// a workbook, a pipeline), which stay as they were; New makes one of any kind there. A kind the person may not read is
// left out of the list and said so, never shown empty as if there were none.

import Link from 'next/link';
import { Badge } from '../../components/badge.component.tsx';
import { Button } from '../../components/button.component.tsx';
import { Checkbox, SelectField } from '../../components/field.component.tsx';
import { Menu } from '../../components/menu.component.tsx';
import { Page, Toolbar } from '../../components/page.component.tsx';
import { SearchInput } from '../../components/search.component.tsx';
import { EmptyState, ErrorMessage, Loading } from '../../components/states.component.tsx';
import { DataTable } from '../../components/table.component.tsx';
import { Time } from '../../components/time.component.tsx';
import { usePermits, useQuery } from '../../data/query.data.ts';
import { useParams } from '../../hooks/params.hook.ts';
import { usePageContext } from '../../shell/context.shell.tsx';
import { hrefWith } from '../../utils/href.util.ts';
import styles from './studio.view.module.css';

type Kind = 'app' | 'workbook' | 'report' | 'notebook' | 'process' | 'pipeline' | 'agent' | 'model';

/** Each kind: what it is called, where it is made, and how one opens. */
const KINDS: Record<Kind, { label: string; plural: string; make: string; open: (id: string) => string }> = {
  app: { label: 'App', plural: 'Apps', make: '/studio/apps/?new=1', open: (id) => hrefWith('/studio/apps/', { app: id }) },
  workbook: { label: 'Workbook', plural: 'Workbooks', make: '/studio/workbooks/', open: (id) => hrefWith('/studio/workbooks/', { workbook: id }) },
  report: { label: 'Report', plural: 'Reports', make: '/studio/reports/', open: (id) => hrefWith('/studio/reports/', { report: id }) },
  notebook: { label: 'Notebook', plural: 'Notebooks', make: '/studio/notebooks/', open: (id) => hrefWith('/studio/notebooks/', { notebook: id }) },
  process: { label: 'Process', plural: 'Processes', make: '/studio/processes/', open: (id) => hrefWith('/studio/processes/', { process: id }) },
  pipeline: { label: 'Pipeline', plural: 'Pipelines', make: '/studio/pipelines/?new=1', open: (id) => hrefWith('/studio/pipelines/', { pipeline: id }) },
  agent: { label: 'AI agent', plural: 'AI agents', make: '/studio/agents/', open: (id) => hrefWith('/studio/agents/', { agent: id }) },
  model: { label: 'ML model', plural: 'ML models', make: '/studio/models/', open: (id) => hrefWith('/studio/models/', { model: id }) },
};
const ORDER: Kind[] = ['app', 'workbook', 'report', 'notebook', 'process', 'pipeline', 'agent', 'model'];
/** Kinds made elsewhere and opened from their own pages, reached from the library's foot. */
const TOOLS: { label: string; href: string; about: string }[] = [
  { label: 'Blocks', href: '/studio/blocks/', about: 'the building blocks pipelines and apps are made of' },
  { label: 'Measurements', href: '/studio/measurements/', about: 'measuring objects in images and drawings' },
  { label: 'Object view layouts', href: '/studio/layouts/', about: 'how each kind of object\'s page is laid out' },
];

interface Item { key: string; kind: Kind; name: string; about: string; at: string; archived: boolean; href: string }

/** Whether a row says it was archived; kinds that cannot be archived never are. */
const archivedOf = (row: object): boolean => (row as { archivedAt?: string | null }).archivedAt != null;
const first = (...xs: (string | null | undefined)[]): string => xs.find((x): x is string => typeof x === 'string' && x !== '') ?? '';

export function Library() {
  const [params, set] = useParams();
  const kind = ORDER.find((k) => k === params.get('kind'));
  const q = params.get('q')?.trim().toLowerCase() ?? '';
  const archived = params.get('archived') === '1';
  const blockedOf = usePermits();
  const want = (k: Kind, route: Parameters<typeof blockedOf>[0]) => (kind === undefined || kind === k) && blockedOf(route) === undefined;
  const apps = useQuery('listApps', want('app', 'listApps') ? { query: {} } : null);
  const workbooks = useQuery('listWorkbooks', want('workbook', 'listWorkbooks') ? { query: {} } : null);
  const reports = useQuery('listReports', want('report', 'listReports') ? { query: {} } : null);
  const notebooks = useQuery('listNotebooks', want('notebook', 'listNotebooks') ? { query: {} } : null);
  const processes = useQuery('listProcesses', want('process', 'listProcesses') ? { query: {} } : null);
  const pipelines = useQuery('listPipelines', want('pipeline', 'listPipelines') ? { query: {} } : null);
  const agents = useQuery('listAiAgents', want('agent', 'listAiAgents') ? { query: {} } : null);
  const models = useQuery('listMlModels', want('model', 'listMlModels') ? { query: {} } : null);
  usePageContext({ scope: { kind: 'page', page: 'studio' }, scopeLabel: 'Library' });

  const items: Item[] = [
    ...(apps.data?.apps ?? []).map((a) => ({ key: `app:${a.id}`, kind: 'app' as const, name: a.name, about: first(a.description), at: first(a.updatedAt, a.createdAt), archived: a.archivedAt !== null, href: KINDS.app.open(a.id) })),
    ...(workbooks.data?.workbooks ?? []).map((w) => ({ key: `wb:${w.id}`, kind: 'workbook' as const, name: w.name, about: '', at: first(w.updatedAt, w.createdAt), archived: w.archivedAt !== null, href: KINDS.workbook.open(w.id) })),
    ...(reports.data?.reports ?? []).map((r) => ({ key: `rp:${r.id}`, kind: 'report' as const, name: r.name, about: '', at: first(r.updatedAt, r.createdAt), archived: r.archivedAt !== null, href: KINDS.report.open(r.id) })),
    ...(notebooks.data?.notebooks ?? []).map((n) => ({ key: `nb:${n.id}`, kind: 'notebook' as const, name: n.name, about: '', at: first(n.updatedAt, n.createdAt), archived: n.archivedAt !== null, href: KINDS.notebook.open(n.id) })),
    ...(processes.data?.processes ?? []).map((p) => ({ key: `pr:${p.id}`, kind: 'process' as const, name: p.name, about: '', at: first(p.updatedAt, p.createdAt), archived: p.archivedAt !== null, href: KINDS.process.open(p.id) })),
    ...(pipelines.data?.pipelines ?? []).map((p) => ({ key: `pl:${p.id}`, kind: 'pipeline' as const, name: p.name, about: p.schedule === null ? '' : 'Runs on a schedule', at: first(p.updatedAt, p.createdAt), archived: p.archivedAt !== null, href: KINDS.pipeline.open(p.id) })),
    ...(agents.data?.aiAgents ?? []).map((a) => ({ key: `ag:${a.id}`, kind: 'agent' as const, name: a.name, about: first(a.description), at: first((a as { updatedAt?: string }).updatedAt, (a as { createdAt?: string }).createdAt), archived: archivedOf(a), href: KINDS.agent.open(a.id) })),
    ...(models.data?.mlModels ?? []).map((m) => ({ key: `ml:${m.id}`, kind: 'model' as const, name: m.name, about: first(m.description), at: first((m as { updatedAt?: string }).updatedAt, (m as { createdAt?: string }).createdAt), archived: archivedOf(m), href: KINDS.model.open(m.id) })),
  ].filter((i) => (archived || !i.archived) && (q === '' || i.name.toLowerCase().includes(q) || i.about.toLowerCase().includes(q)))
    .sort((a, b) => b.at.localeCompare(a.at));

  const all = [apps, workbooks, reports, notebooks, processes, pipelines, agents, models];
  const asked = all.filter((x) => x.status !== 'idle');
  const failed = asked.find((x) => x.status === 'error');
  const loading = asked.some((x) => x.data === undefined && x.status !== 'error');
  const hidden = ORDER.filter((k) => (kind === undefined || kind === k) && blockedOf(({
    app: 'listApps', workbook: 'listWorkbooks', report: 'listReports', notebook: 'listNotebooks', process: 'listProcesses', pipeline: 'listPipelines',
    agent: 'listAiAgents', model: 'listMlModels',
  } as const)[k]) !== undefined);

  return (
    <Page title="Apps and tools" crumbs={[{ label: 'Apps and tools' }]}
      description="Everything built here to work with your data: apps, workbooks, reports, notebooks, processes, pipelines, AI agents and ML models."
      actions={<Menu label="New" align="end" items={ORDER.map((k) => ({ label: `New ${KINDS[k].label.toLowerCase()}`, href: KINDS[k].make }))}
        renderTrigger={(p) => <Button {...p} variant="primary" icon="plus" iconEnd="chevronDown">New</Button>} />}>
      <Toolbar>
        <SearchInput label="Find by name" placeholder="Find by name" value={params.get('q') ?? ''} delayMs={200} onChange={(v) => set({ q: v.trim() || undefined })} />
        <SelectField label="Kind" value={kind ?? ''} onChange={(e) => set({ kind: e.target.value || undefined })}
          options={[{ value: '', label: 'Every kind' }, ...ORDER.map((k) => ({ value: k, label: KINDS[k].plural }))]} />
        <Checkbox label="Show archived" checked={archived} onChange={() => set({ archived: archived ? undefined : '1' })} />
      </Toolbar>
      {hidden.length > 0 ? <p className={styles.muted}>Not in your role, so not listed: {hidden.map((k) => KINDS[k].plural.toLowerCase()).join(', ')}.</p> : null}
      {failed !== undefined ? <ErrorMessage error={failed.error} /> : null}
      {loading ? <Loading label="Reading the library" /> : items.length === 0 ? (
        <EmptyState icon="studio" title={q !== '' ? 'Nothing by that name' : 'Nothing built yet'}>
          {q !== '' ? 'Try another word, or every kind.' : 'Make an app, a workbook or a pipeline with New, or ask for one in Ask.'}
        </EmptyState>
      ) : (
        <DataTable<Item> label="Library" rows={items} rowKey={(i) => i.key} rowHref={(i) => i.href} columns={[
          { id: 'name', header: 'Name', primary: true, sortValue: (i) => i.name, cell: (i) => <span className={styles.row}>{i.name}{i.archived ? <Badge tone="neutral">Archived</Badge> : null}</span> },
          { id: 'kind', header: 'Kind', width: 'md', sortValue: (i) => KINDS[i.kind].label, cell: (i) => KINDS[i.kind].label },
          { id: 'about', header: 'About it', cell: (i) => <span className={styles.muted}>{i.about}</span> },
          { id: 'at', header: 'Changed', width: 'sm', sortValue: (i) => i.at, cell: (i) => (i.at === '' ? '—' : <Time value={i.at} />) },
        ]} />
      )}
      <p className={styles.muted}>Also here: {TOOLS.map((t, n) => <span key={t.href}>{n > 0 ? '; ' : ''}<Link href={t.href as never}>{t.label}</Link>, {t.about}</span>)}.</p>
    </Page>
  );
}
