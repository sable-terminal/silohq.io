'use client';

// What each Silo held, read and sent, by month (spec 70.8). Since D-59 (25 Dec 2026) storage is bought upfront with the
// plan or contract and never billed monthly afterwards, so this is usage counted against what was bought, with no money:
// Billing's Storage section sets everything held against the storage bought.

import { useState } from 'react';
import { SelectField } from '../../components/field.component.tsx';
import { Page } from '../../components/page.component.tsx';
import { QueryView } from '../../components/query.component.tsx';
import { DataTable } from '../../components/table.component.tsx';
import { useQuery } from '../../data/query.data.ts';
import { usePageContext } from '../../shell/context.shell.tsx';
import { bytesOf } from './words.view.ts';
import styles from './siloes.view.module.css';
import { Tutorial } from '../tutorial.view.tsx';

/** The last twelve months, newest first, as the cell names a period (YYYY-MM). */
function months(): { value: string; label: string }[] {
  const now = new Date();
  return Array.from({ length: 12 }, (_, i) => {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1));
    return { value: d.toISOString().slice(0, 7), label: d.toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' }) };
  });
}
/** Each store, as a person names it. */
const STORE_NAME: Record<string, string> = {
  data_silo: 'Data Silo', postgres: 'Capture (live records kept)', gcs: 'Import files', bigquery: 'BigQuery', index: 'Object Index',
};

export function Charges() {
  const [period, setPeriod] = useState('');
  const charges = useQuery('listSiloCharges', { query: period === '' ? {} : { period } }, { keepPrevious: true });
  usePageContext({ scope: { kind: 'page', page: 'siloes' }, scopeLabel: 'Silo usage' });
  return (
    <Page title="Usage" description="What each Silo held, read and sent in a month. You pay for storage upfront with your plan or contract, so this is counted against what you bought, never billed afterwards: Settings, Billing shows everything you hold against it." crumbs={[{ label: 'Siloes', href: '/siloes/overview/' }]}>
      <div className={styles.stack} data-grow-host="">
        <div className={styles.rowEnd}>
          <SelectField label="Month" value={period} onChange={(e) => setPeriod(e.target.value)} options={[{ value: '', label: 'The latest' }, ...months()]} />
        </div>
        <QueryView query={charges} what="Usage" isEmpty={(d) => d.lines.length === 0} empty={<Tutorial of="siloes.charges" icon="chart" title="Nothing measured">No Silo held, read or sent anything in this month.</Tutorial>}>
          {(d) => (
            <div className={styles.stack} data-grow-host="">
              <DataTable label="Usage by Silo" rows={d.lines} rowKey={(l) => `${l.siloId}:${l.store}`} columns={[
                { id: 'silo', header: 'Silo', primary: true, cell: (l) => l.siloName },
                { id: 'store', header: 'Held in', cell: (l) => STORE_NAME[l.store] ?? l.store },
                { id: 'held', header: 'Held (mean)', align: 'end', sortValue: (l) => Number(l.meanBytesHeld), cell: (l) => bytesOf(l.meanBytesHeld) },
                { id: 'scanned', header: 'Read', align: 'end', sortValue: (l) => Number(l.bytesScanned), cell: (l) => bytesOf(l.bytesScanned) },
                { id: 'sent', header: 'Sent', align: 'end', sortValue: (l) => Number(l.bytesEgressed), cell: (l) => bytesOf(l.bytesEgressed) },
              ]} />
            </div>
          )}
        </QueryView>
      </div>
    </Page>
  );
}
