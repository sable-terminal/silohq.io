'use client';

// The organisation model's history (ENG-563, "fewer, plainer pages in Manage Silo"): its proposals, branches and versions
// as one list, newest first, filtered by what they are and whether they are still open. Each opens where it is worked on
// (a proposal's review, a branch, a version), which stay as they were.

import { Badge } from '../../components/badge.component.tsx';
import { LinkButton } from '../../components/button.component.tsx';
import { Checkbox, SelectField } from '../../components/field.component.tsx';
import { Page, Toolbar } from '../../components/page.component.tsx';
import { EmptyState, ErrorMessage, Loading } from '../../components/states.component.tsx';
import { DataTable } from '../../components/table.component.tsx';
import { Time } from '../../components/time.component.tsx';
import type { Tone } from '../../components/badge.component.tsx';
import { useQuery } from '../../data/query.data.ts';
import { useDirectory } from '../../hooks/directory.hook.ts';
import { useParams } from '../../hooks/params.hook.ts';
import { usePageContext } from '../../shell/context.shell.tsx';
import { hrefWith } from '../../utils/href.util.ts';
import { plural } from '../../utils/format.util.ts';
import { BRANCH_KIND } from './branches.view.tsx';
import { VERSION_KIND } from './versions.view.tsx';
import { ORIGIN, PROPOSAL_STATUS } from './words.view.ts';
import styles from './ontology.view.module.css';

type Kind = 'proposal' | 'branch' | 'version';
const KINDS: { value: '' | Kind; label: string }[] = [
  { value: '', label: 'Everything' }, { value: 'proposal', label: 'Proposals' }, { value: 'branch', label: 'Branches' }, { value: 'version', label: 'Versions' },
];
const KIND_LABEL: Record<Kind, string> = { proposal: 'Proposal', branch: 'Branch', version: 'Version' };

interface Entry { key: string; kind: Kind; title: string; detail: string; state: { label: string; tone: Tone }; by: string; at: string; open: boolean; href: string }

export function ModelHistory() {
  const people = useDirectory();
  const [params, set] = useParams();
  const kind = KINDS.find((k) => k.value === params.get('kind'))?.value ?? '';
  const openOnly = params.get('open') === '1';
  const proposals = useQuery('listOntologyProposals', kind === '' || kind === 'proposal' ? { query: { status: 'all', limit: 200 } } : null);
  const branches = useQuery('listOntologyBranches', kind === '' || kind === 'branch' ? { query: { status: 'all', limit: 200 } } : null);
  const versions = useQuery('listOntologyVersions', kind === '' || kind === 'version' ? { query: { limit: 200 } } : null);
  usePageContext({ scope: { kind: 'page', page: 'ontology' }, scopeLabel: 'Model history' });

  const entries: Entry[] = [
    ...(proposals.data?.proposals ?? []).map((p): Entry => ({
      key: `p:${p.id}`, kind: 'proposal', title: p.title,
      detail: `${plural(p.changes.length, 'change')}${p.decisions.some((x) => x.status === 'undecided') ? `, ${p.decisions.filter((x) => x.status === 'undecided').length} to decide` : ''}`,
      state: PROPOSAL_STATUS[p.status], by: `${ORIGIN[p.origin]}${p.authorMembershipId !== null ? `, ${people.nameOf(p.authorMembershipId)}` : ''}`,
      at: p.createdAt, open: p.status === 'draft' || p.status === 'in_review' || p.status === 'approved',
      href: hrefWith('/ontology/proposals/', { proposal: p.id }),
    })),
    ...(branches.data?.branches ?? []).filter((b) => b.kind !== 'main').map((b): Entry => ({
      key: `b:${b.id}`, kind: 'branch', title: b.name, detail: BRANCH_KIND[b.kind],
      state: b.status === 'open' ? (b.behindMain ? { label: 'Open, behind the live model', tone: 'warn' } : { label: 'Open', tone: 'info' }) : { label: 'Closed', tone: 'neutral' },
      by: b.ownerMembershipId === null ? 'Silo' : people.nameOf(b.ownerMembershipId), at: b.createdAt, open: b.status === 'open',
      href: hrefWith('/ontology/branches/', { branch: b.id, all: b.status === 'open' ? undefined : '1' }),
    })),
    ...(versions.data?.versions ?? []).filter((v) => v.branchKind === 'main').map((v, i): Entry => ({
      key: `v:${v.id}`, kind: 'version', title: `Version ${v.sequence}`, detail: VERSION_KIND[v.kind],
      state: i === 0 ? { label: 'Live', tone: 'ok' } : { label: 'Earlier', tone: 'neutral' }, by: 'Silo', at: v.createdAt, open: false,
      href: hrefWith('/ontology/versions/', { version: v.id }),
    })),
  ].filter((e) => !openOnly || e.open).sort((a, b) => b.at.localeCompare(a.at));

  const queries = [proposals, branches, versions].filter((q) => q.status !== 'idle');
  const failed = queries.find((q) => q.status === 'error');
  const loading = queries.some((q) => q.data === undefined && q.status !== 'error');
  return (
    <Page title="History" crumbs={[{ label: 'Organisation model' }]}
      description="Every change to the model in one place: proposals waiting for review or decided, branches where changes are made, and each version of the live model."
      actions={<LinkButton href="/ontology/branches/?new=1" icon="branch">Open a branch</LinkButton>}>
      <Toolbar>
        <SelectField label="Show" value={kind} onChange={(e) => set({ kind: e.target.value || undefined })} options={KINDS} />
        <Checkbox label="Still open only" checked={openOnly} onChange={() => set({ open: openOnly ? undefined : '1' })} />
      </Toolbar>
      {failed !== undefined ? <ErrorMessage error={failed.error} /> : null}
      {loading ? <Loading label="Reading the model's history" /> : entries.length === 0 ? (
        <EmptyState icon="clock" title={openOnly ? 'Nothing open' : 'No history yet'}>
          {openOnly ? 'No proposal waits for review and no branch is open.' : 'Proposals, branches and versions appear here as the model changes.'}
        </EmptyState>
      ) : (
        <DataTable<Entry> label="Model history" rows={entries} rowKey={(e) => e.key} rowHref={(e) => e.href} columns={[
          { id: 'title', header: 'What', primary: true, sortValue: (e) => e.title, cell: (e) => e.title },
          { id: 'kind', header: 'Kind', width: 'sm', cell: (e) => KIND_LABEL[e.kind] },
          { id: 'detail', header: 'About it', cell: (e) => <span className={styles.muted}>{e.detail}</span> },
          { id: 'state', header: 'State', width: 'md', cell: (e) => <Badge tone={e.state.tone}>{e.state.label}</Badge> },
          { id: 'by', header: 'From', width: 'md', cell: (e) => e.by },
          { id: 'at', header: 'When', width: 'sm', sortValue: (e) => e.at, cell: (e) => <Time value={e.at} /> },
        ]} />
      )}
    </Page>
  );
}
