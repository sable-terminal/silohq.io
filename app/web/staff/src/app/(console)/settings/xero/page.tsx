'use client';

// Settings › Xero (ENG-714): Silo Technologies' Xero organisation, which contract invoices are raised in. Connected by a
// member of staff through Xero's own sign-in; the page says what is connected, by whom, and when Xero last answered.
// Disconnecting revokes Silo's access at Xero.

import { useState } from 'react';
import { Badge } from '../../../../../../src/components/badge.component.tsx';
import { Banner } from '../../../../../../src/components/banner.component.tsx';
import { Button } from '../../../../../../src/components/button.component.tsx';
import { Dialog } from '../../../../../../src/components/dialog.component.tsx';
import { FormActions } from '../../../../../../src/components/field.component.tsx';
import { Page, Panel, Properties, Section } from '../../../../../../src/components/page.component.tsx';
import { QueryView } from '../../../../../../src/components/query.component.tsx';
import { ErrorMessage } from '../../../../../../src/components/states.component.tsx';
import { Time } from '../../../../../../src/components/time.component.tsx';
import { useToast } from '../../../../../../src/components/toast.component.tsx';
import styles from '../../../../../../src/views/settings/settings.view.module.css';
import { useStaffMutation, useStaffQuery } from '../../../../staff/data.ts';

export default function XeroSettings() {
  const say = useToast();
  const read = useStaffQuery('readXeroConnection', {});
  const start = useStaffMutation('startXeroConnection');
  const disconnect = useStaffMutation('disconnectXero');
  const check = useStaffMutation('checkXeroPayments');
  const [confirming, setConfirming] = useState(false);
  const connectButton = (label: string) => (
    <Button variant="primary" pending={start.pending} blocked={start.blocked} onClick={() => void start.run({}).then((r) => {
      if (r.ok) window.location.assign(r.data.authoriseUrl);
    })}>{label}</Button>
  );
  return (
    <Page title="Xero" crumbs={[{ label: 'Settings' }]} description="Silo Technologies' Xero organisation. Contract invoices are raised and sent from it, and payments reconciled there are read back.">
      <QueryView query={read} what="Xero">
        {(x) => (
          <div className={styles.stack} data-grow-host="">
            {start.error !== undefined ? <ErrorMessage error={start.error} /> : null}
            {disconnect.error !== undefined ? <ErrorMessage error={disconnect.error} /> : null}
            {check.error !== undefined ? <ErrorMessage error={check.error} /> : null}
            {!x.configured ? (
              <Banner tone="warn" title="Silo's Xero app is not set up in this cell">
                Register Silo&apos;s app at developer.xero.com under Silo Technologies&apos; Xero login, then give the cell its client ID and secret
                (XERO_CLIENT_ID, XERO_CLIENT_SECRET). Until then contract invoices go through Stripe, or are recorded by hand.
              </Banner>
            ) : x.connection === null ? (
              <Section title="Not connected" description="Connect Xero to raise contract invoices in it.">
                <Panel>
                  <div className={styles.stack} data-grow-host="">
                    <p className={styles.muted}>You sign in to Xero and choose Silo Technologies&apos; organisation. Silo asks for invoices and contacts only.</p>
                    <div className={styles.row}>{connectButton('Connect Xero')}</div>
                  </div>
                </Panel>
              </Section>
            ) : (
              <Section title="Connected" actions={<div className={styles.row}>
                <Button pending={check.pending} blocked={check.blocked} onClick={() => void check.run({}).then((r) => {
                  if (r.ok) say(r.data.checked === 0 ? 'No invoices are waiting for payment.' : `${r.data.checked} checked: ${r.data.paid} newly paid, ${r.data.changed} changed.`);
                })}>Check for payments now</Button>
                <Button blocked={disconnect.blocked} onClick={() => setConfirming(true)}>Disconnect</Button>
              </div>}>
                {x.connection.status === 'failed' ? (
                  <Banner tone="danger" title="Xero is refusing Silo" action={connectButton('Connect again')}>
                    {x.connection.failure ?? 'Xero no longer accepts Silo\'s sign-in.'} Contract invoices cannot be raised in Xero until it is connected again.
                  </Banner>
                ) : null}
                <Panel>
                  <Properties columns={3} items={[
                    ['Organisation', x.connection.tenantName],
                    ['State', <Badge key="s" tone={x.connection.status === 'connected' ? 'ok' : 'danger'}>{x.connection.status === 'connected' ? 'Connected' : 'Refusing Silo'}</Badge>],
                    ['Last heard from', x.connection.lastHeardAt === null ? 'Not yet' : <Time key="h" value={x.connection.lastHeardAt} />],
                    ['Connected by', x.connection.connectedByName],
                    ['Since', <Time key="c" value={x.connection.connectedAt} />],
                    ['Payments noticed', x.webhooksConfigured ? 'At once, by Xero\'s webhook, and every 15 minutes' : 'Every 15 minutes'],
                  ]} />
                </Panel>
              </Section>
            )}
            {x.configured && x.redirectUri !== null ? (
              <p className={styles.muted}>Xero returns you to <span className={styles.mono}>{x.redirectUri}</span>, which is registered with Silo&apos;s Xero app.</p>
            ) : null}
          </div>
        )}
      </QueryView>
      <Dialog open={confirming} onClose={() => setConfirming(false)} title="Disconnect Xero?" busy={disconnect.pending}
        description="Silo's access is revoked at Xero. Invoices already in Xero stay there; new contract invoices cannot be raised in Xero until it is connected again.">
        <FormActions>
          <Button onClick={() => setConfirming(false)}>Cancel</Button>
          <Button variant="danger" pending={disconnect.pending} onClick={() => void disconnect.run({}).then((r) => {
            if (r.ok) {
              setConfirming(false);
              say('Xero disconnected. Silo\'s access is revoked at Xero.');
            }
          })}>Disconnect</Button>
        </FormActions>
      </Dialog>
    </Page>
  );
}
