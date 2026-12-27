'use client';

// What Silo understands of a system (D411, the twin's map): every type it made of the system's tables, and for each of
// its columns what Silo takes it to mean and how it knows: the system said so (a declared key), Silo found it from the
// values (a link, a date written YYYYMMDD, yes and no), or a person said so (a code's meaning, a column's name). With
// the questions still waiting on a person, so nothing Silo is unsure of is hidden. Read from the model as the reader sees it.

import { useState } from 'react';
import { Badge } from '../../components/badge.component.tsx';
import { Button } from '../../components/button.component.tsx';
import { Panel } from '../../components/page.component.tsx';
import { DataTable } from '../../components/table.component.tsx';
import { useQuery } from '../../data/query.data.ts';
import { AskFirst } from '../ontology/linkQuestions.view.tsx';
import styles from './connect.view.module.css';
import { HOW, meaningOf } from './meanings.view.ts';

/** The map for one live system, under its setup questions. */
export function Understanding({ connectionId, name }: { connectionId: string; name: string }) {
  const ontology = useQuery('readOntology', { query: {} }, { staleMs: 60_000 });
  const questions = useQuery('listConnectionSetupQuestions', { params: { connectionId } }, { staleMs: 10 * 60_000 });
  const [open, setOpen] = useState(false);
  if (ontology.data === undefined) return null;
  const manifest = ontology.data;
  const types = manifest.objectTypes.filter((t) => t.status !== 'retired' && t.contributingObjects.some((c) => c.connectionId === connectionId));
  if (types.length === 0) return null;
  const rows = types.map((t) => ({ t, rows: t.properties.filter((p) => p.status !== 'retired').flatMap((p) => meaningOf(t, p, connectionId, manifest) ?? []) }));
  const fields = rows.reduce((n, r) => n + r.rows.length, 0);
  const known = rows.reduce((n, r) => n + r.rows.filter((x) => x.how !== 'name').length, 0);
  const waiting = questions.data?.questions.length;
  return (
    <>
    {/* ENG-800: at the end of connecting a system, the few questions about its links that teach Silo most. */}
    <AskFirst connectionId={connectionId} />
    <Panel>
      <div className={styles.next}>
        <div>
          <h2 className={styles.subheading}>What Silo understands of {name}</h2>
          <p className={styles.muted}>
            {types.length} {types.length === 1 ? 'type' : 'types'} and {fields} columns: {known} known from the system, its values or a person; the rest read from their names and types.
            {waiting === undefined ? '' : waiting === 0 ? ' Nothing waits on you.' : ` ${waiting} ${waiting === 1 ? 'question waits' : 'questions wait'} on you above.`}
          </p>
        </div>
        <Button variant="secondary" onClick={() => setOpen(!open)}>{open ? 'Hide the columns' : 'Show every column'}</Button>
      </div>
      {open ? rows.map(({ t, rows: columns }) => (
        <div key={t.id} className={styles.stack}>
          <h3 className={styles.subheading}>{t.pluralName}</h3>
          <DataTable label={`What Silo understands of ${t.pluralName}`} dense rows={columns} rowKey={(r) => r.property.identityId} columns={[
            { id: 'field', header: 'Column', cell: (r) => <span className={styles.mono}>{r.field}</span>, width: 'sm', primary: true },
            { id: 'name', header: 'Called', cell: (r) => r.property.displayName, width: 'md' },
            { id: 'meaning', header: 'What it means', cell: (r) => r.meaning },
            { id: 'how', header: 'How Silo knows', cell: (r) => <Badge tone={HOW[r.how].tone}>{HOW[r.how].label}</Badge>, width: 'md' },
          ]} />
        </div>
      )) : null}
    </Panel>
    </>
  );
}
