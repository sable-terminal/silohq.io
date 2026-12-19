'use client';

// What Silo understands, across the organisation (D411, the twin's map): every connected system, the types Silo made of
// it and how much of each it understands (a column known from the system, its values or a person, against one read only
// from its name and type); how the systems connect, link by link, and how Silo knows each (the system declared it, Silo
// found it from the values, or a person said so); the types linked to nothing, which nothing can be followed from; and
// the questions still waiting on a person, system by system, and the questions about links, a name at a time (stage 12).
// Read from the model as the reader sees it.

import Link from 'next/link';
import { useMemo, useState } from 'react';
import { Badge } from '../../components/badge.component.tsx';
import { Checkbox } from '../../components/field.component.tsx';
import { Page, Panel, Section } from '../../components/page.component.tsx';
import { EmptyState, ErrorState, Loading } from '../../components/states.component.tsx';
import { DataTable } from '../../components/table.component.tsx';
import { useQuery } from '../../data/query.data.ts';
import { useConnectionNames } from '../../hooks/connections.hook.ts';
import { connectionHref, typeHref } from '../../navigation/links.navigation.ts';
import { usePageContext } from '../../shell/context.shell.tsx';
import { formatNumber, plural } from '../../utils/format.util.ts';
import { HOW } from '../connect/meanings.view.ts';
import { mapOf, type LinkRow } from './twinMap.view.ts';
import { LinkQuestions } from './linkQuestions.view.tsx';
import { RelationshipPanel } from './relationship.view.tsx';
import { chainWords, checkedOf, FOUND_WORDS, keyFieldsOf, withheldWords, type Pattern } from './relationshipWords.view.ts';
import { WrittenJoinsDialog } from './writtenJoins.view.tsx';
import { Button } from '../../components/button.component.tsx';
import styles from './ontology.view.module.css';

/** How many setup questions wait on a person for one system, with the way to them. */
function Waiting({ connectionId }: { connectionId: string }) {
  const questions = useQuery('listConnectionSetupQuestions', { params: { connectionId } }, { staleMs: 10 * 60_000 });
  if (questions.data === undefined) return <span className={styles.muted}>…</span>;
  const n = questions.data.questions.length;
  return n === 0 ? <span className={styles.muted}>Nothing</span> : <Link href={connectionHref(connectionId) as never}>{plural(n, 'question')} to answer</Link>;
}

export function OrganisationUnderstanding() {
  usePageContext({ scope: { kind: 'page', page: 'ontology' }, scopeLabel: 'What Silo understands' });
  const ontology = useQuery('readOntology', { query: {} }, { staleMs: 60_000 });
  // C.H.A.O.S (D441): how each found link stands against the data, and the links found but not yet followed.
  const relationships = useQuery('listOntologyRelationships', { query: { limit: 500 } }, { staleMs: 30_000 });
  // CH-79: the routes answers proved end to end, reused for the same kind of question.
  const chains = useQuery('listOntologyRelationshipChains', { query: {} }, { staleMs: 30_000 });
  const [opened, setOpened] = useState<{ id: string; title: string } | undefined>(undefined);
  const nameOf = useConnectionNames();
  const [acrossOnly, setAcrossOnly] = useState(true);
  // Stage 7: joins already written down, given by a person.
  const [writing, setWriting] = useState(false);
  const map = useMemo(() => (ontology.data === undefined ? undefined : mapOf(ontology.data)), [ontology.data]);
  const page = (body: React.ReactNode) => (
    <Page title="What Silo understands" crumbs={[{ label: 'Organisation model' }]}
      description="Every connected system: what Silo made of it, how much of it Silo understands and how it knows, and how the systems connect.">
      {body}
    </Page>
  );
  if (ontology.error !== undefined) return page(<ErrorState error={ontology.error} onRetry={ontology.refetch} />);
  if (map === undefined) return page(<Loading label="Reading the model" />);
  if (map.systems.length === 0) {
    return page(<EmptyState icon="ontology" title="Nothing understood yet">Connect a system and Silo makes its types, finds how they link and asks you what it cannot work out.</EmptyState>);
  }
  const columns = map.systems.reduce((n, s) => n + s.columns, 0);
  const known = map.systems.reduce((n, s) => n + s.known, 0);
  const types = new Set(map.systems.flatMap((s) => s.types.map((t) => t.id))).size;
  const across = map.links.filter((l) => l.across).length;
  const shown = acrossOnly ? map.links.filter((l) => l.across) : map.links;
  const patterns: Pattern[] = relationships.data?.patterns ?? [];
  const typeName = (id: string) => ontology.data!.objectTypes.find((t) => t.id === id)?.pluralName ?? 'records no longer in the model';
  const byRoute = new Map(patterns.filter((p) => p.routeId !== null).map((p) => [p.routeId!, p]));
  // Found from the values, not yet followed by any question: shown so a person can confirm or reject them.
  const unfollowed = patterns.filter((p) => p.routeId === null && p.state !== 'rejected' && p.origin !== 'declared_key' && p.origin !== 'person_declared');
  const checkedCell = (l: LinkRow) => {
    if (l.how !== 'values') return <span className={styles.muted}>Not needed</span>;
    const p = byRoute.get(l.routeId);
    const c = checkedOf(p);
    return p === undefined ? <Badge tone={c.tone} title={c.detail}>{c.label}</Badge> : (
      <button type="button" className={styles.linkButton} onClick={() => setOpened({ id: p.id, title: `${l.from.pluralName} → ${l.to.pluralName}` })}>
        <Badge tone={c.tone} title={c.detail}>{c.label}</Badge>
      </button>
    );
  };
  return page(
    <div className={styles.stack}>
      <Panel>
        <p>
          {plural(map.systems.length, 'system')}, {plural(types, 'type')} and {plural(map.links.length, 'link')} ({formatNumber(across)} across systems).
          {' '}Of {plural(columns, 'column')}, {formatNumber(known)} ({columns === 0 ? 0 : Math.round((known / columns) * 100)}%) are known from the system, its values or a person; the rest are read from their names and types.
          {map.islands.length > 0 ? ` ${plural(map.islands.length, 'type')} ${map.islands.length === 1 ? 'is' : 'are'} linked to nothing yet.` : ''}
        </p>
      </Panel>
      <Section title="Systems" description="What Silo made of each system, and how much of it it understands. Questions waiting are answered on the system's page.">
        <DataTable label="Systems" rows={map.systems} rowKey={(s) => s.connectionId} columns={[
          { id: 'system', header: 'System', primary: true, sortValue: (s) => nameOf(s.connectionId), cell: (s) => <Link href={connectionHref(s.connectionId) as never}>{nameOf(s.connectionId)}</Link> },
          { id: 'types', header: 'Types', cell: (s) => <span className={styles.muted}>{s.types.map((t) => t.pluralName).join(', ')}</span> },
          { id: 'known', header: 'Understood', width: 'md', align: 'end', sortValue: (s) => (s.columns === 0 ? 0 : s.known / s.columns),
            cell: (s) => `${formatNumber(s.known)} of ${formatNumber(s.columns)} columns` },
          { id: 'links', header: 'Links to other systems', width: 'sm', align: 'end', sortValue: (s) => s.linksOut, cell: (s) => formatNumber(s.linksOut) },
          { id: 'waiting', header: 'Waiting on you', width: 'md', cell: (s) => <Waiting connectionId={s.connectionId} /> },
        ]} />
      </Section>
      <Section title="How the systems connect" description="Each link Silo follows, by the key one record holds of another, and how Silo knows it."
        actions={<span className={styles.row}>
          <Checkbox label="Only across systems" checked={acrossOnly} onChange={(e) => setAcrossOnly(e.target.checked)} />
          <Button onClick={() => setWriting(true)}>Add joins written down</Button>
        </span>}>
        {shown.length === 0 ? <p className={styles.muted}>{acrossOnly ? 'No link across systems yet: Silo looks for them from the values when a system is connected.' : 'No links yet.'}</p> : (
          <DataTable label="Links" rows={shown} rowKey={(l) => l.id} columns={[
            { id: 'from', header: 'From', primary: true, sortValue: (l) => l.from.pluralName,
              cell: (l) => <span><Link href={typeHref(l.from.id) as never}>{l.from.pluralName}</Link> <span className={styles.muted}>in {nameOf(l.fromSystem)}</span></span> },
            { id: 'to', header: 'To', sortValue: (l) => l.to.pluralName,
              cell: (l) => <span><Link href={typeHref(l.to.id) as never}>{l.to.pluralName}</Link> <span className={styles.muted}>in {nameOf(l.toSystem)}</span></span> },
            { id: 'by', header: 'By', cell: (l) => <span className={styles.mono}>{l.fromField} → {l.toField}</span> },
            { id: 'how', header: 'How Silo knows', width: 'md', sortValue: (l) => l.how, cell: (l) => <Badge tone={HOW[l.how].tone}>{HOW[l.how].label}</Badge> },
            { id: 'checked', header: 'Checked against the data', width: 'md', sortValue: (l) => checkedOf(byRoute.get(l.routeId)).label, cell: checkedCell },
          ]} />
        )}
        {withheldWords(relationships.data?.withheld) === null ? null : <p className={styles.muted}>{withheldWords(relationships.data?.withheld)}</p>}
      </Section>
      {/* Stage 12 (ENG-649): links whose values hold, waiting on a person's word about what they mean, asked once per name. */}
      <LinkQuestions />
      {unfollowed.length > 0 ? (
        <Section title="Found, not yet followed" description="Links Silo found from the values that no question has followed yet. Silo checks each against the data before an answer uses it; you can confirm or reject one now.">
          <DataTable label="Links found" rows={unfollowed} rowKey={(p) => p.id} columns={[
            { id: 'by', header: 'By', primary: true, cell: (p) => <span className={styles.mono}>{keyFieldsOf(p).holder} → {keyFieldsOf(p).target}</span> },
            { id: 'systems', header: 'Systems', cell: (p) => <span className={styles.muted}>{nameOf(p.holder.connectionId)} → {nameOf(p.target.connectionId)}</span> },
            { id: 'found', header: 'How found', width: 'md', sortValue: (p) => FOUND_WORDS[p.origin] ?? p.origin, cell: (p) => <span className={styles.muted}>{FOUND_WORDS[p.origin] ?? p.origin}</span> },
            { id: 'checked', header: 'Checked against the data', width: 'md', sortValue: (p) => checkedOf(p).label, cell: (p) => (
              <button type="button" className={styles.linkButton} onClick={() => setOpened({ id: p.id, title: `${p.holder.object} → ${p.target.object}` })}>
                <Badge tone={checkedOf(p).tone} title={checkedOf(p).detail}>{checkedOf(p).label}</Badge>
              </button>
            ) },
          ]} />
        </Section>
      ) : null}
      {(chains.data?.chains ?? []).length > 0 ? (
        <Section title="Routes proven end to end" description="Routes from one kind of record to another that answers have followed, with every link in them checked. Silo reuses them for the same kind of question, and still checks each record as it follows them.">
          <DataTable label="Routes proven end to end" rows={chains.data!.chains} rowKey={(c) => c.id} columns={[
            { id: 'route', header: 'Route', primary: true, cell: (c) => chainWords(c, typeName).route },
            { id: 'gives', header: 'Each start gives', width: 'md', cell: (c) => <span className={styles.muted}>{chainWords(c, typeName).gives}</span> },
            { id: 'uses', header: 'Used', width: 'sm', sortValue: (c) => c.uses, cell: (c) => plural(c.uses, 'time') },
            { id: 'stands', header: 'Checked', width: 'md', cell: (c) => <Badge tone={chainWords(c, typeName).standing.tone}>{chainWords(c, typeName).standing.label}</Badge> },
          ]} />
          {withheldWords(chains.data?.withheld, 'routes') === null ? null : <p className={styles.muted}>{withheldWords(chains.data?.withheld, 'routes')}</p>}
        </Section>
      ) : null}
      <RelationshipPanel patternId={opened?.id} title={opened?.title ?? ''} onClose={() => setOpened(undefined)} />
      <WrittenJoinsDialog open={writing} onClose={() => setWriting(false)} />
      {map.islands.length > 0 ? (
        <Section title="Linked to nothing" description="Nothing can be followed from these to anything else yet. A link can be declared on the type, or found when the system that holds its key is connected.">
          <ul className={styles.plainList}>
            {map.islands.map((t) => <li key={t.id}><Link href={typeHref(t.id) as never}>{t.pluralName}</Link> <span className={styles.muted}>in {t.contributingObjects.map((c) => nameOf(c.connectionId)).filter((v, i, a) => a.indexOf(v) === i).join(', ')}</span></li>)}
          </ul>
        </Section>
      ) : null}
    </div>,
  );
}
