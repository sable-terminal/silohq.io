'use client';

// An organisation in the staff console (ENG-745): who it is, its plan and billing, and its Enterprise contracts, with a
// new one quoted and drafted here and each waiting contract's next step.

import { useState } from 'react';
import { Badge } from '../../../../../src/components/badge.component.tsx';
import { Button } from '../../../../../src/components/button.component.tsx';
import { Page, Panel, Properties, Section } from '../../../../../src/components/page.component.tsx';
import { QueryView } from '../../../../../src/components/query.component.tsx';
import { EmptyState } from '../../../../../src/components/states.component.tsx';
import { Time } from '../../../../../src/components/time.component.tsx';
import { useParam } from '../../../../../src/hooks/params.hook.ts';
import { humanise } from '../../../../../src/utils/format.util.ts';
import styles from '../../../../../src/views/settings/settings.view.module.css';
import { Contracts, NewContract } from '../../../staff/contracts.tsx';
import { Invoices } from '../../../staff/invoices.tsx';
import { PurchaseOrderReview, PurchaseOrders } from '../../../staff/purchaseOrders.tsx';
import { DeploymentCard, StartDeployment } from '../../../staff/deployments.tsx';
import { useBlocked, useStaffQuery } from '../../../staff/data.ts';
import { BILLING } from '../../../staff/labels.ts';

export default function Organisation() {
  const [id] = useParam('id');
  const organisation = useStaffQuery('readOrganisation', id === undefined ? null : { params: { organisationId: id } });
  const contracts = useStaffQuery('listOrganisationContracts', id === undefined ? null : { params: { organisationId: id }, query: { limit: 100 } });
  const invoices = useStaffQuery('listOrganisationInvoices', id === undefined ? null : { params: { organisationId: id }, query: { limit: 100 } });
  const purchaseOrders = useStaffQuery('listOrganisationPurchaseOrders', id === undefined ? null : { params: { organisationId: id }, query: { limit: 50 } });
  const [reviewing, setReviewing] = useState<string | undefined>(undefined);
  const deployments = useStaffQuery('listOrganisationDeployments', id === undefined ? null : { params: { organisationId: id } });
  const [deploying, setDeploying] = useState<string | undefined>(undefined);
  const deployed = new Set((deployments.data?.deployments ?? []).map((d) => d.contractId));
  const drafting = useBlocked('createOrganisationContract');
  const [creating, setCreating] = useState(false);
  const name = organisation.data?.name ?? 'Organisation';
  if (id === undefined) {
    return <Page title="Organisation" crumbs={[{ label: 'Organisations', href: '/' }]}><EmptyState icon="building" title="No organisation chosen">Choose one from Organisations.</EmptyState></Page>;
  }
  return (
    <Page title={name} crumbs={[{ label: 'Organisations', href: '/' }]} description={organisation.data?.slug}
      actions={<Button variant="primary" icon="plus" blocked={drafting} disabled={organisation.data === undefined} onClick={() => setCreating(true)}>New contract</Button>}>
      <QueryView query={organisation} what="The organisation">
        {(o) => (
          <Section title="Organisation">
            <Panel>
              <Properties columns={3} items={[
                ['Short name', o.slug],
                ['Plan', humanise(o.plan)],
                ['Billing', <Badge key="b" tone={BILLING[o.billingStatus]?.tone ?? 'neutral'}>{BILLING[o.billingStatus]?.label ?? humanise(o.billingStatus)}</Badge>],
                ['State', humanise(o.status)],
                ['Cell', o.cellId],
                ['Since', <Time key="s" value={o.createdAt} />],
                ['Staff access', o.operatorAccessApprovalRequired ? 'Asks the organisation first' : 'Without asking first'],
              ]} />
            </Panel>
          </Section>
        )}
      </QueryView>
      <Section title="Contracts" description="Quoted, approved below the margin floor by someone other than their author, and activated once signed.">
        <QueryView query={contracts} what="Contracts" isEmpty={(d) => d.contracts.length === 0}
          empty={<EmptyState icon="document" title="No contracts yet">Draft one with New contract.</EmptyState>}>
          {(d) => <Contracts organisationId={id} contracts={d.contracts} onPurchaseOrder={setReviewing} deployed={deployed} onDeploy={setDeploying} />}
        </QueryView>
      </Section>
      <Section title="Deployment" description="Where its Silo runs, the steps to get it there, and the link for its first administrator.">
        <QueryView query={deployments} what="Deployments" isEmpty={(d) => d.deployments.length === 0}
          empty={<EmptyState icon="globe" title="Not deployed yet">Deploy its active contract to send its first administrator their link.</EmptyState>}>
          {(d) => <div className={styles.stack} data-grow-host="">{d.deployments.map((x) => <DeploymentCard key={x.id} organisationId={id} deployment={x} />)}</div>}
        </QueryView>
      </Section>
      <Section title="Purchase orders" description="Uploaded against a contract, read and checked against it, then invoiced.">
        <QueryView query={purchaseOrders} what="Purchase orders" isEmpty={(d) => d.purchaseOrders.length === 0}
          empty={<EmptyState icon="upload" title="No purchase orders yet">Upload one from an active contract.</EmptyState>}>
          {(d) => <PurchaseOrders purchaseOrders={d.purchaseOrders} onOpen={setReviewing} />}
        </QueryView>
      </Section>
      <Section title="Invoices" description="Raised from a signed contract, drafted in Silo's Xero and sent from here. Payments reconciled in Xero show here.">
        <QueryView query={invoices} what="Invoices" isEmpty={(d) => d.invoices.length === 0}
          empty={<EmptyState icon="document" title="No invoices yet">Raise one from an active contract.</EmptyState>}>
          {(d) => <Invoices organisationId={id} invoices={d.invoices} />}
        </QueryView>
      </Section>
      {deploying !== undefined ? <StartDeployment organisationId={id} contractId={deploying} onClose={() => setDeploying(undefined)} /> : null}
      {reviewing !== undefined ? <PurchaseOrderReview organisationId={id} purchaseOrderId={reviewing} onClose={() => setReviewing(undefined)} /> : null}
      {creating && organisation.data !== undefined
        ? <NewContract organisationId={id} organisationName={organisation.data.name} onClose={() => setCreating(false)} /> : null}
    </Page>
  );
}
