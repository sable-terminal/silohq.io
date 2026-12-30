'use client';

// Webhooks (spec 20.4, 42.6; Developer Mode DM6, ENG-727): what Silo sends to other systems.
// Events out: the events a person chooses from the published catalogue (an Action ran, a change
// waiting, approved, rejected, expired, failed, an undo asked for), sent as they happen, signed so
// the receiver can check they came from Silo, and only if the webhook's owner may see each one then;
// one that keeps failing for a day is stopped and says so. Every delivery is kept with its attempts,
// may be sent again, and a test can be sent at any time. Action targets: the URLs an Action's
// webhook side effect posts to, registered on a connection, each with its own signing secret
// shown once; a target that drives equipment is declared physical. Where each change's
// webhooks were delivered is on its receipt, in Governance.

import { useState, type FormEvent } from 'react';
import type { Input, Output } from '../../api/client.api.ts';
import { Badge } from '../../components/badge.component.tsx';
import { Banner } from '../../components/banner.component.tsx';
import { Button, IconButton } from '../../components/button.component.tsx';
import { Menu } from '../../components/menu.component.tsx';
import { CopyButton } from '../../components/copy.component.tsx';
import { ConfirmDialog, Dialog } from '../../components/dialog.component.tsx';
import { Checkbox, fieldError, FormActions, RadioGroup, SelectField, TextField } from '../../components/field.component.tsx';
import { Page, Section, Toolbar } from '../../components/page.component.tsx';
import { PagesView, QueryView } from '../../components/query.component.tsx';
import { EmptyState, ErrorMessage } from '../../components/states.component.tsx';
import { TabPanel, Tabs, useTab, type TabDef } from '../../components/tabs.component.tsx';
import { DataTable } from '../../components/table.component.tsx';
import { Time } from '../../components/time.component.tsx';
import { useToast } from '../../components/toast.component.tsx';
import { useBlocked, useMutation, usePages, usePermit, useQuery } from '../../data/query.data.ts';
import { useDirectory } from '../../hooks/directory.hook.ts';
import { useParams } from '../../hooks/params.hook.ts';
import { useVocabulary } from '../../hooks/vocabulary.hook.ts';
import { usePageContext } from '../../shell/context.shell.tsx';
import styles from './connect.view.module.css';
import { Tutorial } from '../tutorial.view.tsx';
import { useTypeOptions } from '../../hooks/typeSource.hook.ts';

type Hook = Output<'listWebhooks'>['webhooks'][number];
type Filter = NonNullable<Input<'createWebhook'>['body']['filter']>;
type EventName = Hook['events'][number];
type Delivery = Output<'listWebhookEventDeliveries'>['deliveries'][number];
type Endpoint = Output<'listOutboundWebhooks'>['endpoints'][number];

const RISK: Record<NonNullable<Filter['riskClasses']>[number], string> = { data: 'Data', bulk: 'Bulk', external: 'External', physical: 'Physical' };
const OUTCOME: Record<NonNullable<Filter['outcomes']>[number], string> = {
  completed: 'Completed', completed_with_divergence: 'Completed, but the system differed', partially_failed: 'Partly failed', failed: 'Failed', expired: 'Expired',
};
const ORIGIN: Record<NonNullable<Filter['origins']>[number], string> = { action: 'Actions', revert: 'Undos' };

/** Why a delivery was held back: the owner could not see the event when it was due. */
const WITHHELD: Record<string, string> = {
  'webhook.owner_inactive': 'Its owner is suspended or no longer active, so nothing was sent.',
  'webhook.owner_not_permitted': 'Its owner may no longer see changes, so nothing was sent.',
  'webhook.object_type_hidden': 'Its owner cannot see the kind of record this change was about, so nothing was sent.',
  'webhook.connection_hidden': 'Its owner cannot see a system this change touched, so nothing was sent.',
  'webhook.subject_not_found': 'The change it was about no longer exists, so nothing was sent.',
};

const DELIVERY_STATE: Record<Delivery['status'], { label: string; tone: 'ok' | 'warn' | 'danger' | 'neutral' }> = {
  pending: { label: 'Waiting to send', tone: 'neutral' },
  delivered: { label: 'Delivered', tone: 'ok' },
  dead_lettered: { label: 'Gave up', tone: 'danger' },
  withheld: { label: 'Held back', tone: 'warn' },
};

/** A choice of several from a short list. */
function Choices<V extends string>({ legend, options, chosen, onChange }: {
  legend: string; options: readonly { value: V; label: string; hint?: string }[]; chosen: ReadonlySet<V>; onChange: (next: Set<V>) => void;
}) {
  if (options.length === 0) return null;
  return (
    <fieldset className={styles.choices}>
      <legend>{legend}</legend>
      {options.map((o) => (
        <Checkbox key={o.value} label={o.label} {...(o.hint !== undefined ? { hint: o.hint } : {})} checked={chosen.has(o.value)} onChange={() => {
          const next = new Set(chosen);
          if (next.has(o.value)) next.delete(o.value);
          else next.add(o.value);
          onChange(next);
        }} />
      ))}
    </fieldset>
  );
}

function SecretOnce({ label, value }: { label: string; value: string }) {
  return (
    <div className={styles.secret}>
      <span className={styles.secretLabel}>{label}</span>
      <code className={styles.mono} data-testid="webhook-secret">{value}</code>
      <CopyButton value={value} label="Copy the secret" />
    </div>
  );
}

/** How a receiver checks a delivery came from Silo, in a few lines it can copy. */
const VERIFY_EXAMPLE = `// Node.js: check each delivery before trusting it.
const { createHmac, timingSafeEqual } = require('node:crypto');
function fromSilo(rawBody, headers, secret) {
  const timestamp = headers['silo-timestamp'];
  if (Math.abs(Date.now() / 1000 - Number(timestamp)) > 300) return false; // refuse a replay
  const expected = 'v1=' + createHmac('sha256', secret).update(timestamp + '.' + rawBody).digest('hex');
  const given = headers['silo-signature'] ?? '';
  return given.length === expected.length && timingSafeEqual(Buffer.from(given), Buffer.from(expected));
}
// Each event's id (Silo-Event-Id) is the same on a retry: use it to ignore one you already handled.`;

function filterText(f: Hook['filter'], typeName: (id: string) => string, actionName: (id: string) => string): string {
  const parts = [
    f.actionTypeIds?.length ? f.actionTypeIds.map(actionName).join(', ') : '',
    f.objectTypeIds?.length ? `on ${f.objectTypeIds.map(typeName).join(', ')}` : '',
    f.riskClasses?.length ? `${f.riskClasses.map((r) => RISK[r].toLowerCase()).join(' or ')} risk` : '',
    f.outcomes?.length ? f.outcomes.map((o) => OUTCOME[o].toLowerCase()).join(' or ') : '',
    f.origins?.length === 1 ? `${ORIGIN[f.origins[0]!].toLowerCase()} only` : '',
  ].filter(Boolean);
  return parts.length === 0 ? 'Every change' : parts.join('; ');
}

/** The permissions this page needs to know about, held anywhere. */
function useHeld() {
  const held = useQuery('readMyPermissions', {});
  const has = (id: string) => held.data?.permissions.some((p) => p.id === id && p.held) === true;
  return {
    known: held.data !== undefined,
    mayMake: has('developer.use') || has('action.define'),
    managesAll: has('developer.manage') || has('action.define'),
    managesAccounts: has('service_principal.manage'),
  };
}

/** Making a webhook, or changing one: its name, where it goes, the events it wants and which of them. */
function WebhookDialog({ editing, onClose, onMade }: { editing?: Hook | undefined; onClose: () => void; onMade: (hook: Hook, secret: string) => void }) {
  const say = useToast();
  const held = useHeld();
  const { data: vocabulary } = useVocabulary();
  const typeOptions = useTypeOptions(vocabulary);
  const catalogue = useQuery('listWebhookEvents', {}, { staleMs: 10 * 60_000 });
  const actionsPermit = usePermit('listActionTypes');
  const actions = useQuery('listActionTypes', actionsPermit.allowed === true ? { query: { status: 'confirmed', limit: 500 } } : null, { staleMs: 5 * 60_000 });
  const accounts = useQuery('listServicePrincipals', held.managesAccounts && editing === undefined ? {} : null);
  const create = useMutation('createWebhook', { invalidates: ['listWebhooks'] });
  const update = useMutation('updateWebhook', { invalidates: ['listWebhooks'] });
  const f = editing?.filter ?? {};
  const [name, setName] = useState(editing?.name ?? '');
  const [url, setUrl] = useState(editing?.endpointUrl ?? '');
  const [events, setEvents] = useState<Set<EventName>>(new Set(editing?.events ?? ['action.executed']));
  const [owner, setOwner] = useState('');
  const [actionIds, setActionIds] = useState<Set<string>>(new Set(f.actionTypeIds ?? []));
  const [typeIds, setTypeIds] = useState<Set<string>>(new Set(f.objectTypeIds ?? []));
  const [risks, setRisks] = useState<Set<keyof typeof RISK>>(new Set(f.riskClasses ?? []));
  const [outcomes, setOutcomes] = useState<Set<keyof typeof OUTCOME>>(new Set(f.outcomes ?? []));
  const [origins, setOrigins] = useState<Set<keyof typeof ORIGIN>>(new Set(f.origins ?? []));
  const mutation = editing === undefined ? create : update;
  const owners = (accounts.data?.servicePrincipals ?? []).filter((p) => (p.kind === 'api_client' || p.kind === 'automation') && p.revokedAt === null);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const filter: Filter = {
      ...(actionIds.size > 0 ? { actionTypeIds: [...actionIds] } : {}),
      ...(typeIds.size > 0 ? { objectTypeIds: [...typeIds] } : {}),
      ...(risks.size > 0 ? { riskClasses: [...risks] } : {}),
      ...(outcomes.size > 0 ? { outcomes: [...outcomes] } : {}),
      ...(origins.size > 0 ? { origins: [...origins] } : {}),
    };
    const chosen = (catalogue.data?.events ?? []).map((e) => e.name).filter((n) => events.has(n));
    if (editing === undefined) {
      const r = await create.run({ body: { name: name.trim(), endpointUrl: url.trim(), events: chosen, filter, ...(owner !== '' ? { ownerServicePrincipalId: owner } : {}) } });
      if (r.ok && r.data.secret !== null) onMade(r.data.webhook, r.data.secret);
    } else {
      const r = await update.run({ params: { webhookId: editing.id }, body: { version: editing.version, name: name.trim(), endpointUrl: url.trim(), events: chosen, filter } });
      if (r.ok) {
        say('Webhook changed: new events are sent as it now says');
        onClose();
      }
    }
  };
  const valid = name.trim() !== '' && /^https:\/\/.+/.test(url.trim()) && events.size > 0;
  return (
    <Dialog open onClose={onClose} title={editing === undefined ? 'Add a webhook' : `Change ${editing.name}`} size="lg" busy={mutation.pending}
      description="Silo posts each event you choose to this address as it happens, signed with a secret only you and Silo hold. Each one is sent only if its owner may see it then.">
      <form onSubmit={submit} className={styles.form}>
        <TextField label="Name" required value={name} onChange={(e) => setName(e.target.value)} data-autofocus maxLength={120}
          hint="Yours to recognise it by, such as the system it feeds." error={fieldError(mutation.error, 'name')} />
        <TextField label="Destination address (https)" type="url" required value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://" pattern="https://.+"
          error={fieldError(mutation.error, 'endpointUrl')} />
        <QueryView query={catalogue} what="The events you can choose">
          {(c) => (
            <Choices legend="Events" chosen={events} onChange={setEvents}
              options={c.events.map((e) => ({ value: e.name, label: e.label, hint: e.description }))} />
          )}
        </QueryView>
        {editing === undefined && held.managesAccounts && owners.length > 0 ? (
          <SelectField label="Owned by" value={owner} onChange={(e) => setOwner(e.target.value)}
            hint="A service account's webhook keeps working when you leave, and is sent only what that account may see."
            options={[{ value: '', label: 'You' }, ...owners.map((p) => ({ value: p.id, label: `${p.name} (${p.kind === 'api_client' ? 'API client' : 'automation'})` }))]} />
        ) : null}
        <p className={styles.muted}>Narrow it down if you like. Choose nothing below to send every event you chose.</p>
        <div className={styles.split}>
          <Choices legend="Risk" options={(Object.keys(RISK) as (keyof typeof RISK)[]).map((v) => ({ value: v, label: RISK[v] }))} chosen={risks} onChange={setRisks} />
          <Choices legend="Outcome (when an Action ran)" options={(Object.keys(OUTCOME) as (keyof typeof OUTCOME)[]).map((v) => ({ value: v, label: OUTCOME[v] }))} chosen={outcomes} onChange={setOutcomes} />
          <Choices legend="From" options={(Object.keys(ORIGIN) as (keyof typeof ORIGIN)[]).map((v) => ({ value: v, label: ORIGIN[v] }))} chosen={origins} onChange={setOrigins} />
        </div>
        <div className={styles.split}>
          <Choices legend="Action types" chosen={actionIds} onChange={setActionIds}
            options={(actions.data?.actionTypes ?? []).map((a) => ({ value: a.id, label: a.displayName }))} />
          <Choices legend="On object types" chosen={typeIds} onChange={setTypeIds}
            options={typeOptions(false)} />
        </div>
        {/* Making or changing it: whichever was sent shows why it failed (D373). */}
        {(editing === undefined ? create.error : update.error) !== undefined && fieldError(mutation.error, 'endpointUrl') === undefined && fieldError(mutation.error, 'name') === undefined
          ? <ErrorMessage error={editing === undefined ? create.error : update.error} /> : null}
        <FormActions>
          <Button onClick={onClose} disabled={mutation.pending}>Cancel</Button>
          <Button type="submit" variant="primary" pending={mutation.pending} blocked={mutation.blocked} disabled={!valid}>
            {editing === undefined ? 'Add the webhook' : 'Save'}
          </Button>
        </FormActions>
      </form>
    </Dialog>
  );
}

function SecretShown({ hook, secret, onClose }: { hook: Hook; secret: string; onClose: () => void }) {
  return (
    <Dialog open onClose={onClose} title={`${hook.name}: its signing secret`} size="md">
      <div className={styles.stack} data-grow-host="">
        <Banner tone="warn" title="Copy the secret now: it is shown this once">
          Give it to the system that receives the events, so it can check each one came from Silo. If it is lost, rotate it to get a new one.
        </Banner>
        <SecretOnce label="Signing secret" value={secret} />
        <p className={styles.muted}>Each delivery carries Silo-Timestamp and Silo-Signature. The receiver checks them like this:</p>
        <pre className={styles.code}>{VERIFY_EXAMPLE}</pre>
        <FormActions>
          <CopyButton value={VERIFY_EXAMPLE} label="Copy the example" />
          <Button variant="primary" onClick={onClose}>Done</Button>
        </FormActions>
      </div>
    </Dialog>
  );
}

function DeliveryDetails({ hook, delivery, onClose }: { hook: Hook; delivery: Delivery; onClose: () => void }) {
  const detail = useQuery('getWebhookEventDelivery', { params: { webhookId: hook.id, deliveryId: delivery.id } });
  return (
    <Dialog open onClose={onClose} title={`${delivery.eventName} to ${hook.name}`} size="lg">
      <QueryView query={detail} what="The delivery">
        {(d) => (
          <div className={styles.stack}>
            {d.delivery.status === 'withheld' ? <Banner tone="warn" title="Held back">{WITHHELD[d.delivery.lastError ?? ''] ?? 'Its owner could not see this event, so nothing was sent.'}</Banner> : null}
            <DataTable label="Attempts" rows={d.attempts} rowKey={(a) => String(a.attempt)} columns={[
              { id: 'n', header: 'Attempt', width: 'sm', cell: (a) => <span className={styles.mono}>{a.attempt}</span> },
              { id: 'when', header: 'When', width: 'md', cell: (a) => <Time value={a.attemptedAt} /> },
              { id: 'outcome', header: 'Outcome', cell: (a) => (a.outcome === 'delivered' ? <Badge tone="ok">Delivered</Badge>
                : a.outcome === 'withheld' ? <Badge tone="warn">Held back</Badge> : <Badge tone="danger">Failed</Badge>) },
              { id: 'status', header: 'Answer', width: 'sm', cell: (a) => <span className={styles.mono}>{a.statusCode ?? a.error ?? '—'}</span> },
              { id: 'took', header: 'Took', width: 'sm', align: 'end', cell: (a) => <span className={styles.mono}>{a.durationMs.toLocaleString()} ms</span> },
            ]} />
            <p className={styles.muted}>What was sent. Identifiers only: the receiver reads more through the API, under its own permissions.</p>
            <pre className={styles.code}>{JSON.stringify(d.payload, null, 2)}</pre>
            <FormActions><CopyButton value={delivery.id} label="Copy the delivery's reference" /><Button variant="primary" onClick={onClose}>Done</Button></FormActions>
          </div>
        )}
      </QueryView>
    </Dialog>
  );
}

/** One webhook's deliveries, newest first, with what each was answered and the next try. */
function Deliveries({ hook, onClose }: { hook: Hook; onClose: () => void }) {
  const say = useToast();
  const [params, set] = useParams();
  const catalogue = useQuery('listWebhookEvents', {}, { staleMs: 10 * 60_000 });
  const label = (name: string) => (name === 'ping' ? 'Test ping' : catalogue.data?.events.find((e) => e.name === name)?.label ?? name);
  const state = params.get('delivery-state') ?? '';
  const event = params.get('delivery-event') ?? '';
  const pages = usePages('listWebhookEventDeliveries', (cursor) => ({
    params: { webhookId: hook.id },
    query: {
      limit: 50, ...(state !== '' ? { status: state as Delivery['status'] } : {}), ...(event !== '' ? { event } : {}),
      ...(cursor !== undefined ? JSON.parse(cursor) as { beforeCreatedAt: string; beforeId: string } : {}),
    },
  }), (p) => (p.next === null ? null : JSON.stringify(p.next)), [hook.id, state, event]);
  const redeliver = useMutation('redeliverWebhookEvent', { invalidates: ['listWebhookEventDeliveries', 'listWebhooks'] });
  const [open, setOpen] = useState<Delivery | undefined>(undefined);
  const again = async (d: Delivery) => {
    const r = await redeliver.run({ params: { webhookId: hook.id, deliveryId: d.id } });
    if (r.ok) {
      say('Sending again: it goes within a few seconds');
      pages.refetch();
    }
  };
  return (
    <Section title={`Deliveries to ${hook.name}`} description="Each event sent, newest first: what the destination answered, and when Silo tries again. Kept with every attempt."
      actions={<Button size="sm" onClick={onClose}>Close</Button>}>
      <Toolbar>
        <SelectField label="State" value={state} placeholder="Any" onChange={(e) => set({ 'delivery-state': e.target.value })}
          options={(Object.keys(DELIVERY_STATE) as Delivery['status'][]).map((s) => ({ value: s, label: DELIVERY_STATE[s].label }))} />
        <SelectField label="Event" value={event} placeholder="Any" onChange={(e) => set({ 'delivery-event': e.target.value })}
          options={[...hook.events.map((n) => ({ value: n, label: label(n) })), { value: 'ping', label: 'Test ping' }]} />
        <Button size="sm" icon="refresh" onClick={pages.refetch}>Refresh</Button>
      </Toolbar>
      <PagesView pages={pages} what="The deliveries" isEmpty={(ps) => ps.every((p) => p.deliveries.length === 0)}
        empty={<EmptyState icon="send" title="Nothing sent yet">Events appear here as they happen. Send a test to check the destination now.</EmptyState>}>
        {(ps) => (
          <DataTable label="Deliveries" rows={ps.flatMap((p) => p.deliveries)} rowKey={(d) => d.id} columns={[
            { id: 'when', header: 'When', width: 'md', cell: (d) => <Time value={d.createdAt} /> },
            { id: 'event', header: 'Event', primary: true, width: 'md', cell: (d) => label(d.eventName) },
            { id: 'state', header: 'Result', cell: (d) => (
              <span className={styles.stackTight}>
                <Badge tone={DELIVERY_STATE[d.status].tone}>{DELIVERY_STATE[d.status].label}</Badge>
                {d.status === 'withheld' ? <span className={styles.muted}>{WITHHELD[d.lastError ?? ''] ?? 'Its owner could not see it.'}</span>
                  : d.lastError !== null ? <span className={styles.muted}>{d.lastStatus !== null ? `Answered ${d.lastStatus}` : `Not reached (${d.lastError})`}</span> : null}
              </span>
            ) },
            { id: 'tries', header: 'Attempts', width: 'sm', align: 'end', cell: (d) => <span className={styles.mono}>{d.attempts}</span> },
            { id: 'next', header: 'Next try', width: 'md', cell: (d) => (d.nextAttemptAt === null ? '—' : <Time value={d.nextAttemptAt} />) },
            { id: 'ref', header: 'Reference', width: 'sm', cell: (d) => <CopyButton value={d.id} label="Copy the delivery's reference" /> },
            { id: 'act', header: <span className="visually-hidden">Act</span>, width: 'md', align: 'end', cell: (d) => (
              <span className={styles.row}>
                <Button size="sm" variant="ghost" onClick={() => setOpen(d)}>Details</Button>
                {!d.test && d.status !== 'pending' ? (
                  <Button size="sm" variant="ghost" blocked={redeliver.blocked} disabled={!hook.mayManage || hook.status !== 'active'}
                    title={hook.status !== 'active' ? 'Resume the webhook first' : undefined} onClick={() => void again(d)}>Send again</Button>
                ) : null}
              </span>
            ) },
          ]} />
        )}
      </PagesView>
      {redeliver.error !== undefined ? <ErrorMessage error={redeliver.error} /> : null}
      {open !== undefined ? <DeliveryDetails hook={hook} delivery={open} onClose={() => setOpen(undefined)} /> : null}
    </Section>
  );
}

function EventsOut() {
  const say = useToast();
  const people = useDirectory();
  const held = useHeld();
  const [params, set] = useParams();
  const { lookup } = useVocabulary();
  const everyone = held.managesAll && params.get('whose') === 'everyone';
  const actionsPermit = usePermit('listActionTypes');
  const actions = useQuery('listActionTypes', actionsPermit.allowed === true ? { query: { limit: 500 } } : null, { staleMs: 5 * 60_000 });
  const accounts = useQuery('listServicePrincipals', held.managesAccounts ? {} : null);
  const catalogue = useQuery('listWebhookEvents', {}, { staleMs: 10 * 60_000 });
  const list = useQuery('listWebhooks', { query: { limit: 200, ...(everyone ? { every: 'true' as const } : {}) } });
  const status = useMutation('setWebhookStatus', { invalidates: ['listWebhooks'] });
  const test = useMutation('testWebhook', { invalidates: ['listWebhookEventDeliveries', 'listWebhooks'] });
  const rotate = useMutation('rotateWebhookSigningSecret', { invalidates: ['listWebhooks'] });
  const remove = useMutation('deleteWebhook', { invalidates: ['listWebhooks'] });
  const [editing, setEditing] = useState<Hook | undefined>(undefined);
  const [shown, setShown] = useState<{ hook: Hook; secret: string } | undefined>(undefined);
  const [rotating, setRotating] = useState<Hook | undefined>(undefined);
  const [deleting, setDeleting] = useState<Hook | undefined>(undefined);
  const making = params.get('new') !== null;
  const makeBlocked = held.known && !held.mayMake
    ? 'Making a webhook needs the Developer role, or permission to define Actions. Ask an Admin.' : undefined;
  const typeName = (id: string) => lookup?.typeName(id) ?? 'a type';
  const actionName = (id: string) => actions.data?.actionTypes.find((a) => a.id === id)?.displayName ?? 'an Action type';
  const eventLabel = (name: string) => catalogue.data?.events.find((e) => e.name === name)?.label ?? name;
  const ownerName = (h: Hook) => (h.owner.kind === 'person' ? people.nameOf(h.owner.membershipId)
    : `${accounts.data?.servicePrincipals.find((p) => p.id === (h.owner as { servicePrincipalId: string }).servicePrincipalId)?.name ?? 'A service account'} (service account)`);
  const rows = list.data?.webhooks ?? [];
  const chosen = rows.find((h) => h.id === params.get('webhook'));
  const move = async (h: Hook, to: 'active' | 'paused') => {
    const r = await status.run({ params: { webhookId: h.id }, body: { status: to, version: h.version } });
    if (r.ok) say(to === 'paused' ? 'Paused: events wait until you resume it' : 'Resumed: new events are sent to it');
  };
  const ping = async (h: Hook) => {
    const r = await test.run({ params: { webhookId: h.id } });
    if (!r.ok) return;
    const a = r.data.attempt;
    if (a.outcome === 'delivered') say(`Test delivered: ${h.name} answered ${a.statusCode}`);
    else say(a.statusCode !== null ? `Test failed: ${h.name} answered ${a.statusCode}` : `Test failed: ${h.name} could not be reached (${a.error})`, { tone: 'danger' });
    set({ webhook: h.id });
  };
  const add = <Button variant="primary" icon="plus" blocked={makeBlocked} onClick={() => set({ new: '1' })}>Add a webhook</Button>;
  return (
    <>
      <Section title="Events out" description="Events sent as they happen to the systems you choose, each signed so the receiver can check it came from Silo, and sent only if the webhook's owner may see it."
        actions={add}>
        {held.managesAll ? (
          <Toolbar>
            <SelectField label="Whose" value={everyone ? 'everyone' : ''} onChange={(e) => set({ whose: e.target.value, webhook: undefined })}
              options={[{ value: '', label: 'Yours' }, { value: 'everyone', label: 'Everyone in your organisation' }]} />
          </Toolbar>
        ) : null}
        <QueryView query={list} what="Webhooks" isEmpty={(d) => d.webhooks.length === 0}
          empty={<Tutorial of="connect.webhooks" icon="send" title="No webhook yet"
            action={<Button size="sm" variant="primary" icon="plus" blocked={makeBlocked} onClick={() => set({ new: '1' })}>Add a webhook</Button>}>
            {makeBlocked ?? 'Add one to tell another system of each governed change as it happens: waiting for approval, approved, run, and more.'}
          </Tutorial>}>
          {(d) => (
            <DataTable label="Webhooks" rows={d.webhooks} rowKey={(h) => h.id} columns={[
              { id: 'name', header: 'Webhook', primary: true, sortValue: (h) => h.name, cell: (h) => (
                <span className={styles.stackTight}>
                  <button type="button" className={styles.linkButton} onClick={() => set({ webhook: h.id })}>{h.name}</button>
                  <span className={styles.endpoint} title={h.endpointUrl}>{h.endpointUrl}</span>
                </span>
              ) },
              { id: 'sends', header: 'Sends', width: 'lg', cell: (h) => (
                <span className={styles.stackTight}>
                  <span>{h.events.map(eventLabel).join(', ')}</span>
                  <span className={styles.muted}>{filterText(h.filter, typeName, actionName)}</span>
                </span>
              ) },
              { id: 'state', header: 'State', width: 'sm', sortValue: (h) => h.status, cell: (h) => (h.status === 'active' ? <Badge tone="ok">Active</Badge>
                : h.status === 'paused' ? <Badge tone="warn">Paused</Badge> : <Badge tone="danger" title="Stopped after a day of failures">Stopped: kept failing</Badge>) },
              { id: 'last', header: 'Last delivery', width: 'md', cell: (h) => (h.lastDelivery === null ? 'None yet' : (
                <span className={styles.stackTight}>
                  <Badge tone={DELIVERY_STATE[h.lastDelivery.status].tone}>{DELIVERY_STATE[h.lastDelivery.status].label}</Badge>
                  <Time value={h.lastDelivery.at} />
                </span>
              )) },
              { id: 'owner', header: 'Owner', width: 'md', cell: (h) => ownerName(h) },
              { id: 'act', header: <span className="visually-hidden">Act</span>, width: 'sm', align: 'end', cell: (h) => (!h.mayManage ? null : (
                <Menu label={h.name} items={[
                  { label: 'See its deliveries', icon: 'table', onSelect: () => set({ webhook: h.id }) },
                  { label: 'Send a test', icon: 'send', blocked: test.blocked, onSelect: () => void ping(h) },
                  { label: 'Change', icon: 'edit', onSelect: () => setEditing(h) },
                  h.status === 'active'
                    ? { label: 'Pause', icon: 'pause', blocked: status.blocked, onSelect: () => void move(h, 'paused') }
                    : { label: 'Resume', icon: 'play', blocked: status.blocked, onSelect: () => void move(h, 'active') },
                  { label: 'Rotate its secret', icon: 'refresh', blocked: rotate.blocked, onSelect: () => setRotating(h) },
                  { label: 'Delete', icon: 'trash', tone: 'danger', blocked: remove.blocked, onSelect: () => setDeleting(h) },
                ]} renderTrigger={(x) => <IconButton {...x} size="sm" label={`${h.name} actions`} icon="more" />} />
              )) },
            ]} />
          )}
        </QueryView>
        {[status.error, test.error].filter((e) => e !== undefined).slice(0, 1).map((e, i) => <ErrorMessage key={i} error={e} />)}
      </Section>
      {chosen !== undefined ? <Deliveries hook={chosen} onClose={() => set({ webhook: undefined, 'delivery-state': undefined, 'delivery-event': undefined })} /> : null}
      {making ? <WebhookDialog onClose={() => set({ new: undefined })} onMade={(hook, secret) => {
        set({ new: undefined });
        setShown({ hook, secret });
        say('Webhook added: copy its secret');
      }} /> : null}
      {editing !== undefined ? <WebhookDialog editing={editing} onClose={() => setEditing(undefined)} onMade={() => undefined} /> : null}
      {shown !== undefined ? <SecretShown hook={shown.hook} secret={shown.secret} onClose={() => setShown(undefined)} /> : null}
      <ConfirmDialog open={rotating !== undefined} onClose={() => setRotating(undefined)} title="Rotate this webhook's secret?" confirmLabel="Rotate"
        onConfirm={async () => {
          const r = await rotate.run({ params: { webhookId: rotating!.id }, body: { version: rotating!.version } });
          if (r.ok && r.data.secret !== null) {
            setShown({ hook: r.data.webhook, secret: r.data.secret });
            say('Secret rotated: give the receiver the new one');
          }
          return r;
        }}>
        <p>A new secret signs every delivery from now on, and the old one is destroyed at once. The receiver must be given the new one, or it will refuse what Silo sends.</p>
      </ConfirmDialog>
      <ConfirmDialog open={deleting !== undefined} onClose={() => setDeleting(undefined)} title={`Delete ${deleting?.name ?? 'this webhook'}?`} confirmLabel="Delete" tone="danger"
        onConfirm={async () => {
          const r = await remove.run({ params: { webhookId: deleting!.id } });
          if (r.ok) {
            say('Webhook deleted: nothing more is sent to it');
            if (params.get('webhook') === deleting!.id) set({ webhook: undefined });
          }
          return r;
        }}>
        <p>Nothing more is sent to it, and its secret is destroyed. What it was sent stays in the record.</p>
      </ConfirmDialog>
    </>
  );
}

function RegisterTargetDialog({ connectionId, connectionName, open, onClose }: { connectionId: string; connectionName: string; open: boolean; onClose: () => void }) {
  const register = useMutation('registerOutboundWebhook', { invalidates: ['listOutboundWebhooks'] });
  const [target, setTarget] = useState('');
  const [statusUrl, setStatusUrl] = useState('');
  const [risk, setRisk] = useState<'external' | 'physical'>('external');
  const [actionName, setActionName] = useState('');
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    await register.run({
      params: { connectionId },
      body: { targetUrl: target.trim(), riskClass: risk, ...(statusUrl.trim() !== '' ? { statusUrl: statusUrl.trim() } : {}), ...(actionName.trim() !== '' ? { actionName: actionName.trim() } : {}) },
    });
  };
  const done = register.data;
  const close = () => {
    register.reset();
    onClose();
  };
  return (
    <Dialog open={open} onClose={close} title={`A webhook target on ${connectionName}`} size="md" busy={register.pending}
      description="An Action with a webhook side effect posts here, signed with this target's own secret.">
      {done !== undefined ? (
        <div className={styles.stack} data-grow-host="">
          <Banner tone="ok" title="Registered">Give the receiver its signing secret. It is shown only now.</Banner>
          <SecretOnce label="Signing secret" value={done.secret} />
          <FormActions><Button variant="primary" onClick={close}>Done</Button></FormActions>
        </div>
      ) : (
        <form onSubmit={submit} className={styles.form}>
          <TextField label="Target address" type="url" required value={target} onChange={(e) => setTarget(e.target.value)} data-autofocus
            hint="Posted from the Silo Agent when the connection runs through one, so it may be a private address." error={fieldError(register.error, 'targetUrl')} />
          <TextField label="Status address (optional)" type="url" value={statusUrl} onChange={(e) => setStatusUrl(e.target.value)}
            hint="Where Silo reads whether a delivery took effect, not only that it arrived." error={fieldError(register.error, 'statusUrl')} />
          <RadioGroup name="risk" label="What it does" value={risk} onChange={setRisk} options={[
            { value: 'external', label: 'Changes another system', hint: 'Actions that post here are at least external risk.' },
            { value: 'physical', label: 'Drives equipment', hint: 'Actions that post here are physical: they need a writable point and an allow-list entry.' },
          ]} />
          <TextField label={risk === 'physical' ? 'Webhook action name' : 'Webhook action name (optional)'} required={risk === 'physical'} value={actionName}
            onChange={(e) => setActionName(e.target.value)} hint="What writable points and allow-list entries address it by." error={fieldError(register.error, 'actionName')} />
          {register.error !== undefined && ['targetUrl', 'statusUrl', 'actionName'].every((f) => fieldError(register.error, f) === undefined) ? <ErrorMessage error={register.error} /> : null}
          <FormActions>
            <Button onClick={close} disabled={register.pending}>Cancel</Button>
            <Button type="submit" variant="primary" pending={register.pending} blocked={register.blocked}
              disabled={target.trim() === '' || (risk === 'physical' && actionName.trim() === '')}>Register</Button>
          </FormActions>
        </form>
      )}
    </Dialog>
  );
}

function ActionTargets() {
  const say = useToast();
  const [params, set] = useParams();
  const connectionsPermit = usePermit('listConnections');
  const connections = useQuery('listConnections', connectionsPermit.allowed === false ? null : { query: { limit: 500 } });
  const live = (connections.data?.connections ?? []).filter((c) => c.status !== 'revoked');
  const connectionId = params.get('target-connection') ?? live[0]?.id;
  const chosen = live.find((c) => c.id === connectionId);
  const endpoints = useQuery('listOutboundWebhooks', chosen === undefined ? null : { params: { connectionId: chosen.id } });
  const revoke = useMutation('revokeOutboundWebhook', { invalidates: ['listOutboundWebhooks'] });
  const registerBlocked = useBlocked('registerOutboundWebhook');
  const [registering, setRegistering] = useState(false);
  const [revoking, setRevoking] = useState<Endpoint | undefined>(undefined);
  return (
    <Section title="Action targets" description="Addresses an Action's webhook side effect posts to, registered on the connection for the system that receives them.">
      {connectionsPermit.blocked !== undefined ? <p className={styles.muted}>{connectionsPermit.blocked.message}</p> : (
        <>
          <Toolbar end={chosen !== undefined ? <Button icon="plus" blocked={registerBlocked} onClick={() => setRegistering(true)}>Register a target</Button> : undefined}>
            <SelectField label="Connection" value={connectionId ?? ''} onChange={(e) => set({ 'target-connection': e.target.value })}
              {...(live.length === 0 ? { placeholder: 'No connection yet' } : {})} options={live.map((c) => ({ value: c.id, label: c.name }))} />
          </Toolbar>
          {chosen === undefined ? null : (
            <QueryView query={endpoints} what="Its targets" isEmpty={(d) => d.endpoints.length === 0}
              empty={<EmptyState icon="send" title="No targets on this connection">Register one for an Action to post to.</EmptyState>}>
              {(d) => (
                <DataTable label={`Webhook targets on ${chosen.name}`} rows={d.endpoints} rowKey={(e) => e.id} columns={[
                  { id: 'url', header: 'Target', primary: true, cell: (e) => <span className={styles.stackTight}><span className={styles.mono}>{e.targetUrl}</span>{e.actionName !== null ? <span className={styles.muted}>{e.actionName}</span> : null}</span> },
                  { id: 'risk', header: 'Risk', width: 'sm', cell: (e) => (e.riskClass === 'physical' ? <Badge tone="danger">Physical</Badge> : <Badge tone="warn">External</Badge>) },
                  { id: 'from', header: 'Sent from', width: 'sm', cell: (e) => (e.sentFrom === 'agent' ? 'Silo Agent' : 'Silo') },
                  { id: 'effect', header: 'Effect read', width: 'sm', cell: (e) => (e.statusUrl === null ? 'Delivery only' : 'From its status') },
                  { id: 'state', header: 'State', width: 'sm', cell: (e) => (e.status === 'active' ? <Badge tone="ok">Active</Badge> : e.status === 'paused' ? <Badge tone="warn">Paused</Badge> : <Badge>Revoked</Badge>) },
                  { id: 'last', header: 'Last delivery', width: 'sm', cell: (e) => (e.lastDeliveryAt === null ? '—' : <Time value={e.lastDeliveryAt} />) },
                  { id: 'revoke', header: <span className="visually-hidden">Revoke</span>, width: 'sm', align: 'end', cell: (e) => (e.status === 'revoked' ? null
                    : <Button size="sm" variant="ghost" blocked={revoke.blocked} onClick={() => setRevoking(e)}>Revoke</Button>) },
                ]} />
              )}
            </QueryView>
          )}
        </>
      )}
      {registering && chosen !== undefined ? <RegisterTargetDialog connectionId={chosen.id} connectionName={chosen.name} open onClose={() => setRegistering(false)} /> : null}
      <ConfirmDialog open={revoking !== undefined} onClose={() => setRevoking(undefined)} title="Revoke this target?" confirmLabel="Revoke" tone="danger"
        onConfirm={async () => {
          const r = await revoke.run({ params: { endpointId: revoking!.id } });
          if (r.ok) say('Target revoked: its secret is destroyed');
          return r;
        }}>
        <p>Its secret is destroyed and nothing posts to it again. Action types whose side effect posts here can no longer run until they name another target.</p>
      </ConfirmDialog>
    </Section>
  );
}

export function Webhooks() {
  usePageContext({ scope: { kind: 'page', page: 'connect' }, scopeLabel: 'Webhooks' });
  const tabs: readonly TabDef<'events' | 'targets'>[] = [{ id: 'events', label: 'Events out' }, { id: 'targets', label: 'Action targets' }];
  const [tab, setTab] = useTab(tabs);
  return (
    <Page title="Webhooks" description="What Silo sends to other systems: the events you choose as they happen, and the posts Actions make."
      crumbs={[{ label: 'Connections' }]}>
      <Tabs label="Webhooks" tabs={tabs} current={tab} onChange={setTab} />
      <TabPanel id={tab}>{tab === 'events' ? <EventsOut /> : <ActionTargets />}</TabPanel>
    </Page>
  );
}
