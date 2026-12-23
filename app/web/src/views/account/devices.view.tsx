'use client';

// Where the person's notifications go beyond Silo itself: this browser (Web Push, D309: Silo
// installed on a tablet's Home Screen, or any browser that allows it), and the phones and tablets
// the Silo mobile app registered. Here the person turns this browser on or off, sees every device
// and removes one they no longer use (spec 85, D85). Push messages carry a title, a count and a
// link only, never a value.

import { useState } from 'react';
import { Banner } from '../../components/banner.component.tsx';
import { Button } from '../../components/button.component.tsx';
import { ConfirmDialog } from '../../components/dialog.component.tsx';
import { Page, Section } from '../../components/page.component.tsx';
import { QueryView } from '../../components/query.component.tsx';
import { EmptyState } from '../../components/states.component.tsx';
import { DataTable } from '../../components/table.component.tsx';
import { Time } from '../../components/time.component.tsx';
import { useToast } from '../../components/toast.component.tsx';
import { useMutation, useQuery } from '../../data/query.data.ts';
import { registration, useWebPush } from '../../hooks/webPush.hook.ts';
import { usePageContext } from '../../shell/context.shell.tsx';
import { useAction } from '../../hooks/action.hook.ts';

export function Devices() {
  const say = useToast();
  const devices = useQuery('listPushDevices', {});
  const remove = useMutation('removePushDevice');
  const [removing, setRemoving] = useState<string | undefined>(undefined);
  usePageContext({});
  return (
    <Page title="Notifications and devices" description="Silo tells you what needs you in the bell at the top of every page. It can also send them to this browser, or to your phone through the Silo mobile app." width="narrow">
      <ThisBrowser />
      <Section title="Devices that receive notifications" description="A browser is added here when you turn notifications on in it; a phone, when you sign in to the Silo mobile app on it and allow them.">
        <QueryView query={devices} what="Your devices" isEmpty={(d) => d.devices.length === 0}
          empty={<EmptyState icon="bell" title="No devices">Notifications reach you in Silo only.</EmptyState>}>
          {(d) => (
            <DataTable label="Devices" rows={d.devices} rowKey={(x) => x.id} columns={[
              { id: 'platform', header: 'Device', primary: true, cell: (x) => (x.platform === 'web' ? x.label ?? 'A browser' : x.platform === 'apns' ? 'Apple device' : 'Android device') },
              { id: 'registered', header: 'Registered', cell: (x) => <Time value={x.registeredAt} /> },
              { id: 'sent', header: 'Last sent to', cell: (x) => (x.lastSentAt === null ? 'Not yet' : <Time value={x.lastSentAt} />) },
              { id: 'remove', header: <span className="visually-hidden">Remove</span>, align: 'end', cell: (x) => (
                <Button size="sm" variant="ghost" blocked={remove.blocked} onClick={() => setRemoving(x.id)}>Remove</Button>
              ) },
            ]} />
          )}
        </QueryView>
      </Section>
      <ConfirmDialog open={removing !== undefined} onClose={() => setRemoving(undefined)} title="Stop sending notifications to this device?" confirmLabel="Remove" tone="danger"
        onConfirm={async () => {
          const outcome = await remove.run({ params: { deviceId: removing! } });
          if (outcome.ok) say('Device removed');
          return outcome;
        }}>
        <p>It will no longer receive push notifications. Signing in to the app on it again registers it again.</p>
      </ConfirmDialog>
    </Page>
  );
}

/** This browser: notifications on or off, and why not where it cannot. */
function ThisBrowser() {
  const say = useToast();
  const key = useQuery('readWebPushKey', {});
  const register = useAction('registerPushDevice', { failures: 'toast' });
  const remove = useMutation('removePushDevice');
  const push = useWebPush();
  const [busy, setBusy] = useState(false);
  const publicKey = key.data?.publicKey ?? null;

  const turnOn = async () => {
    if (publicKey === null) return;
    setBusy(true);
    try {
      const subscription = await push.subscribe(publicKey);
      if (subscription === 'blocked') return say('Notifications were not allowed', { tone: 'info' });
      const outcome = await register.run({ body: registration(subscription) });
      if (outcome.ok) say('This browser will receive your notifications');
      else await push.unsubscribe();
    } catch {
      say('This browser could not be set up for notifications', { tone: 'danger' });
    } finally {
      setBusy(false);
    }
  };

  const turnOff = async (subscription: PushSubscription) => {
    setBusy(true);
    try {
      // Registering it again names its device, which is then removed.
      const device = await register.run({ body: registration(subscription) });
      if (device.ok) await remove.run({ params: { deviceId: device.data.id } });
      await push.unsubscribe();
      say('This browser no longer receives notifications');
    } finally {
      setBusy(false);
    }
  };

  const state = push.state;
  return (
    <Section title="This browser" description="Notifications here show even when Silo is closed: a title, how many are new and a link. Never what they are about.">
      <QueryView query={key} what="Whether this Silo sends to browsers">
        {() => publicKey === null ? (
          <Banner tone="info" title="Not available here">
            This Silo does not send notifications to browsers. {key.data?.mobile === true ? 'Use the bell, or the Silo mobile app.' : 'Use the bell at the top of each page.'}
          </Banner>
        ) : state === undefined ? null : state.kind === 'unsupported' ? (
          <Banner tone="info" title="Not available in this browser">This browser cannot receive notifications. Try a current Chrome, Edge, Firefox or Safari.</Banner>
        ) : state.kind === 'install_first' ? (
          <Banner tone="info" title="Add Silo to your Home Screen first">On iPhone and iPad, Silo receives notifications once it is on your Home Screen: tap Share, then Add to Home Screen, and open Silo from there.</Banner>
        ) : state.kind === 'blocked' ? (
          <Banner tone="warn" title="Notifications are blocked">This browser blocks notifications from Silo. Allow them in its site settings, then come back.</Banner>
        ) : state.kind === 'on' ? (
          <Banner tone="ok" title="On" action={<Button variant="secondary" disabled={busy} onClick={() => void turnOff(state.subscription)}>Turn off</Button>}>
            This browser receives your notifications.
          </Banner>
        ) : (
          <Button variant="primary" disabled={busy} blocked={register.blocked} onClick={() => void turnOn()}>Send notifications to this browser</Button>
        )}
      </QueryView>
    </Section>
  );
}
