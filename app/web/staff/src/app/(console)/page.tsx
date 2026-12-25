'use client';

// Organisations (ENG-745): every customer organisation on this cell, by name, searched by name or short name; each opens
// its page, with its contracts.

import { useState } from 'react';
import { Badge } from '../../../../src/components/badge.component.tsx';
import { Button } from '../../../../src/components/button.component.tsx';
import { TextField } from '../../../../src/components/field.component.tsx';
import { Page, Section, Toolbar } from '../../../../src/components/page.component.tsx';
import { QueryView } from '../../../../src/components/query.component.tsx';
import { EmptyState } from '../../../../src/components/states.component.tsx';
import { DataTable } from '../../../../src/components/table.component.tsx';
import { Time } from '../../../../src/components/time.component.tsx';
import { humanise } from '../../../../src/utils/format.util.ts';
import { useBlocked, useStaffQuery, type StaffOut } from '../../staff/data.ts';
import { NewOrganisation } from '../../staff/deployments.tsx';
import { BILLING } from '../../staff/labels.ts';

type Listed = StaffOut<'listOrganisations'>['organisations'][number];

export default function Organisations() {
  const [search, setSearch] = useState('');
  const [after, setAfter] = useState<{ afterName: string; afterId: string }[]>([]);
  const page = after.at(-1);
  const [creating, setCreating] = useState(false);
  const createBlocked = useBlocked('createContractOrganisationForStaff');
  const list = useStaffQuery('listOrganisations', { query: { ...(search.trim() === '' ? {} : { search: search.trim() }), ...(page ?? {}), limit: 50 } });
  return (
    <Page title="Organisations" description="Every customer organisation on this cell. Open one to quote, approve and activate its contracts."
      actions={<Button variant="primary" icon="plus" blocked={createBlocked} onClick={() => setCreating(true)}>New organisation</Button>}>
      <Section title="Organisations">
        <Toolbar>
          <TextField label="Search" hideLabel type="search" placeholder="Search by name or short name" value={search}
            onChange={(e) => { setSearch(e.target.value); setAfter([]); }} />
        </Toolbar>
        <QueryView query={list} what="Organisations" isEmpty={(d) => d.organisations.length === 0}
          empty={<EmptyState icon="building" title={search.trim() === '' ? 'No organisations yet' : 'None match'}>
            {search.trim() === '' ? 'Organisations appear here once they sign up or a deployment creates one.' : 'Try another name or short name.'}
          </EmptyState>}>
          {(d) => (
            <>
              <DataTable<Listed> label="Organisations" rows={d.organisations} rowKey={(o) => o.id} rowHref={(o) => `/organisations/?id=${o.id}`} columns={[
                { id: 'name', header: 'Name', primary: true, cell: (o) => o.name },
                { id: 'slug', header: 'Short name', cell: (o) => o.slug },
                { id: 'plan', header: 'Plan', width: 'sm', cell: (o) => humanise(o.plan) },
                { id: 'billing', header: 'Billing', width: 'sm', cell: (o) => <Badge tone={BILLING[o.billingStatus]?.tone ?? 'neutral'}>{BILLING[o.billingStatus]?.label ?? humanise(o.billingStatus)}</Badge> },
                { id: 'cell', header: 'Cell', width: 'sm', cell: (o) => o.cellId },
                { id: 'created', header: 'Since', cell: (o) => <Time value={o.createdAt} /> },
              ]} />
              {after.length > 0 || d.next !== null ? (
                <Toolbar end={<>
                  <Button size="sm" disabled={after.length === 0} onClick={() => setAfter((a) => a.slice(0, -1))}>Previous</Button>
                  <Button size="sm" disabled={d.next === null} onClick={() => d.next !== null && setAfter((a) => [...a, d.next!])}>Next</Button>
                </>} />
              ) : null}
            </>
          )}
        </QueryView>
      </Section>
      {creating ? <NewOrganisation onClose={() => setCreating(false)} /> : null}
    </Page>
  );
}
