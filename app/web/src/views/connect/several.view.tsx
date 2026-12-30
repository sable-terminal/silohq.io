'use client';

// Several systems at once (D428; Tommy, 10 Dec 2026: "type in a lsit of apps silo will then build everything on a
// background job then alert you when its done. and ask you for your api keys client stuff for oauth and it goes and finds
// its own documentation"). From Connections: the person types the systems' names, one a line, and the team that owns
// them. Silo works through the list in the background and tells them when it has done all it can; this page follows it,
// one row a system, each saying where it has got and, where it waits on the person, the one thing to do next:
// - choose which system a name means, where it means more than one ("just ask the user");
// - give the address of its documentation, where Silo found none it can read; or raise a ticket, the next step marked,
//   where Silo has nothing to go on and the system's site does not answer;
// - give its settings and keys, or sign in, here on the page; saving its keys tests it;
// - confirm it, where it passed its tests and the list asked to check each first, or the person may not confirm.
// Every action says how it went. What Silo cannot do alone is flagged and listed last, under what it needs from the person
// (10 Dec 2026: "just flag them and build them last, and ask for users input on whats needed"): which system a name
// means, its documentation or its API description file, a ticket, or a step that failed.

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import type { Output } from '../../api/client.api.ts';
import { Badge, type Tone } from '../../components/badge.component.tsx';
import { Banner } from '../../components/banner.component.tsx';
import { Button, LinkButton } from '../../components/button.component.tsx';
import { Dialog } from '../../components/dialog.component.tsx';
import { Checkbox, fieldError, FileField, FormActions, RadioGroup, TextArea, TextField } from '../../components/field.component.tsx';
import { Page, Panel, Section } from '../../components/page.component.tsx';
import { Spinner } from '../../components/spinner.component.tsx';
import { EmptyState, ErrorMessage, ErrorState, Loading } from '../../components/states.component.tsx';
import { useQuery } from '../../data/query.data.ts';
import { useAction } from '../../hooks/action.hook.ts';
import { useRefreshWhile } from '../../hooks/refresh.hook.ts';
import { connectionHref } from '../../navigation/links.navigation.ts';
import { usePageContext } from '../../shell/context.shell.tsx';
import { plural } from '../../utils/format.util.ts';
import { hrefWith } from '../../utils/href.util.ts';
import { NewTicket } from '../support/tickets.view.tsx';
import { CredentialsForm } from './connection.view.tsx';
import { useOwningScope } from './owningScope.view.tsx';
import { PlanRoomNotice, usePlanRoom } from './planRoom.view.tsx';
import { SettingsForm } from './settings.view.tsx';
import styles from './connect.view.module.css';
import own from './several.view.module.css';

type Batch = Output<'getConnectorBatch'>;
type Item = Batch['items'][number];
type Status = Item['status'];

/** Most systems on one list (the server's own bound). */
const MOST = 50;

/** Where a list is followed. */
export const batchHref = (batchId: string): string => hrefWith('/connect/connections/', { batch: batchId });

const STATE: Record<Status, { label: string; tone: Tone }> = {
  finding: { label: 'Finding it', tone: 'info' },
  choosing: { label: 'Choose which', tone: 'warn' },
  documentation: { label: 'Needs its documentation', tone: 'warn' },
  writing: { label: 'Writing its connector', tone: 'info' },
  waiting: { label: 'Needs you', tone: 'warn' },
  testing: { label: 'Testing', tone: 'info' },
  review: { label: 'Confirm it', tone: 'warn' },
  connected: { label: 'Connected', tone: 'ok' },
  failed: { label: 'Stopped', tone: 'danger' },
  removed: { label: 'Taken off', tone: 'neutral' },
};
const BUSY = new Set<Status>(['finding', 'writing', 'testing']);
const ON_YOU = new Set<Status>(['choosing', 'documentation', 'waiting', 'review', 'failed']);
/** Flagged: what Silo cannot do alone, listed last with what it needs (keys and sign-in are the usual way, not a problem). */
const FLAGGED = new Set<Status>(['choosing', 'documentation', 'review', 'failed']);
/** An API description file at most, as the server takes it. */
const MOST_DESCRIPTION_BYTES = 2 * 1024 * 1024;

/** The names typed: one a line (or separated by commas), each once, blanks dropped. */
export function namesIn(text: string): string[] {
  const seen = new Set<string>();
  return text.split(/[\n,;]+/).map((n) => n.replace(/\s+/g, ' ').trim()).filter((n) => {
    const key = n.toLowerCase();
    if (n === '' || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

const nameOf = (i: Item): string => i.systemName ?? i.asked;
const hostOf = (url: string): string => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};

// ----------------------------------------------------------------------------------------- typing the list

export function SeveralSystems() {
  const router = useRouter();
  const owning = useOwningScope();
  const start = useAction('startConnectorBatch', {
    said: (d) => `Silo is working through ${plural(d.items.length, 'system')}: it tells you when it needs you`,
  });
  const planRefused = usePlanRoom('ai').refused;
  const [text, setText] = useState('');
  const [finish, setFinish] = useState(true);
  const names = namesIn(text);
  usePageContext({ scope: { kind: 'page', page: 'connect' }, scopeLabel: 'Connect several systems' });

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const owningScopeId = await owning.resolve();
    if (owningScopeId === undefined) return;
    const r = await start.run({ body: { names, owningScopeId, finish } });
    if (r.ok) router.push(batchHref(r.data.id) as never);
  };

  return (
    <Page title="Connect several systems" width="narrow"
      description="Type the systems your organisation uses. Silo finds each one, reads its documentation and writes its connector, then asks you only for what it cannot find itself: which system a name means, and each one's keys or sign-in."
      crumbs={[{ label: 'Connections' }, { label: 'Connections', href: '/connect/connections/' }]}>
      <PlanRoomNotice need="ai" />
      <form onSubmit={submit} className={styles.form}>
        <TextArea label="The systems, one a line" required rows={10} value={text} onChange={(e) => setText(e.target.value)} spellCheck={false} data-autofocus
          placeholder={'Xero\nHubSpot\nJira\nOur warehouse system'}
          hint={names.length === 0 ? 'As people call them. A name can be a product or the company that makes it.'
            : names.length > MOST ? `${names.length} systems: at most ${MOST} at once.` : `${plural(names.length, 'system')}.`}
          error={fieldError(start.error, 'names')} />
        {owning.field}
        <Checkbox label="Finish each one that passes its tests" checked={finish} onChange={(e) => setFinish(e.target.checked)}
          hint="Silo confirms what it read and makes it live, so people can query it. Untick to check each one yourself first." />
        {start.error !== undefined && fieldError(start.error, 'names') === undefined ? <ErrorMessage error={start.error} /> : null}
        <FormActions>
          <LinkButton href="/connect/connections/">Cancel</LinkButton>
          <Button type="submit" variant="primary" pending={start.pending || owning.pending} blocked={start.blocked}
            disabled={planRefused || names.length === 0 || names.length > MOST || !owning.ready}>
            {names.length > 1 ? `Connect these ${names.length}` : 'Connect it'}
          </Button>
        </FormActions>
      </form>
    </Page>
  );
}

// ----------------------------------------------------------------------------------------- following it

/** What a system on the list needs before it can be tested: its settings and its keys or sign-in, here on the page. */
function WhatItNeeds({ connectionId, onKeys }: { connectionId: string; onKeys: () => void }) {
  const connection = useQuery('getConnection', { params: { connectionId } });
  const c = connection.data;
  const setup = useQuery('getConnectorSetup', c === undefined ? null : { params: { connectorId: c.connectorId }, query: { manifestId: c.manifestId } }, { staleMs: 10 * 60_000 });
  if (c === undefined || setup.data === undefined) {
    const error = connection.status === 'error' ? connection.error : setup.status === 'error' ? setup.error : undefined;
    return error !== undefined ? <ErrorMessage error={error} onRetry={() => { connection.refetch(); setup.refetch(); }} /> : <Loading label="Reading what it needs" block={false} />;
  }
  return (
    <div className={own.needs}>
      <SettingsForm key={`s${c.version}`} connection={c} setup={setup.data} />
      <CredentialsForm connection={c} setup={setup.data} onSaved={onKeys} />
    </div>
  );
}

/** A ticket for a system Silo could not connect alone, its subject and message filled in. */
function TicketDialog({ item, onClose, onRaised }: { item: Item; onClose: () => void; onRaised: (ticketId: string) => void }) {
  const name = nameOf(item);
  return (
    <Dialog open onClose={onClose} title={`Ask Silo support to connect ${name}`} size="lg">
      <NewTicket onCancel={onClose} onRaised={onRaised} initial={{
        subject: `Please connect ${name}`.slice(0, 200), category: 'feature',
        body: `We would like to connect ${name}${item.website !== null ? ` (${item.website})` : ''}. Silo could not find documentation it can read${item.reachable === false ? ', and its site did not answer' : ''}.`,
      }} />
    </Dialog>
  );
}

function BatchItem({ batch, item }: { batch: Batch; item: Item }) {
  const change = useAction('changeConnectorBatchItem', {
    failures: 'toast', invalidates: ['getConnectorBatch', 'listConnectorBatches'],
    said: (_d, input) => {
      switch (input.body.change) {
        case 'choose': return `Connecting ${item.options[input.body.option]?.system ?? 'the one you chose'}`;
        case 'documentation': return `Reading the documentation you gave for ${nameOf(item)}`;
        case 'description': return `${nameOf(item)} written from the API description you gave`;
        case 'test': return `Testing ${nameOf(item)}: it reads a little of each object`;
        case 'retry': return `Trying ${nameOf(item)} again`;
        case 'ticket': return 'Ticket raised: Silo support will reply in Support';
        case 'remove': return `${item.asked} taken off the list`;
      }
    },
  });
  // The first choice is chosen until the person picks another, however late the choices arrive.
  const [picked, setChoice] = useState('');
  const choice = picked !== '' ? picked : item.options.length > 0 ? '0' : '';
  // Documentation found off the maker's own site, offered for the person to read if it is theirs.
  const suggested = (item.options.find((o) => o.system === item.systemName) ?? item.options[0])?.suggested ?? null;
  const [typed, setDocs] = useState<string | undefined>(undefined);
  const docs = typed ?? (item.status === 'documentation' ? suggested ?? '' : '');
  const [giving, setGiving] = useState(false);
  const [ticketing, setTicketing] = useState(false);
  const act = (body: Parameters<typeof change.run>[0]['body']) => change.run({ params: { batchId: batch.id, itemId: item.id }, body });
  const state = item.status === 'documentation' && item.reachable === false ? { label: 'Raise a ticket', tone: 'warn' as Tone } : STATE[item.status];
  const found = item.systemName !== null && item.systemName.toLowerCase() !== item.asked.toLowerCase()
    ? `${item.systemName}${item.maker !== null && item.maker !== item.systemName ? `, by ${item.maker}` : ''}`
    : item.maker !== null && item.systemName !== null && item.maker !== item.systemName ? `By ${item.maker}` : null;

  const giveDocs = (
    <form className={own.inline} onSubmit={(e) => { e.preventDefault(); void act({ change: 'documentation', url: docs.trim() }).then((r) => { if (r.ok) setDocs(''); }); }}>
      <TextField label="Its API documentation" type="url" value={docs} onChange={(e) => setDocs(e.target.value)} placeholder="https://developer.example.com/api"
        hint="The address of the pages that describe its API, for developers. Silo reads every page in that part of the site." error={fieldError(change.error, 'url')} />
      <Button type="submit" variant={item.reachable === false ? 'secondary' : 'primary'} pending={change.pending} blocked={change.blocked} disabled={docs.trim() === ''}>Read it</Button>
    </form>
  );
  // 10 Dec 2026: what the person can give where Silo could not read the documentation: the API description file itself.
  const [fileError, setFileError] = useState<string | undefined>(undefined);
  const giveFile = async (files: File[]) => {
    const file = files[0];
    setFileError(undefined);
    if (file === undefined) return;
    if (file.size > MOST_DESCRIPTION_BYTES) {
      setFileError('That file is larger than 2 MB, more than an API description is.');
      return;
    }
    await act({ change: 'description', text: await file.text() });
  };
  const giveDescription = (
    <FileField label="Or its API description file" accept=".json,.yaml,.yml,.wsdl,.xml,application/json,application/yaml,text/yaml,application/xml"
      hint="An OpenAPI or Swagger file (JSON or YAML), or a WSDL: from its developer portal, or ask its developers. Silo writes the connector from it at once."
      error={fileError ?? fieldError(change.error, 'text')} onFiles={(files) => void giveFile(files)} />
  );
  const ticket = item.ticketId !== null
    ? <span className={styles.muted}>Ticket raised. <Link href={hrefWith('/support/', { ticket: item.ticketId })}>See the replies in Support</Link>.</span>
    : <Button variant={item.reachable === false ? 'primary' : 'secondary'} icon="ticket" onClick={() => setTicketing(true)}>Raise a ticket</Button>;

  let body: React.ReactNode = null;
  switch (item.status) {
    case 'choosing':
      body = (
        <div className={styles.stack}>
          <RadioGroup name={`choice-${item.id}`} label={`Which is “${item.asked}”?`} value={choice} onChange={setChoice} options={item.options.map((o, i) => ({
            value: String(i), label: `${o.system}${o.maker !== null && o.maker !== o.system ? `, by ${o.maker}` : ''}`,
            hint: [o.about, o.connectorId !== null ? 'Already in Silo’s catalogue.' : o.documentation !== null ? `From its documentation at ${hostOf(o.documentation)}.` : 'Silo will ask for its documentation.']
              .filter(Boolean).join(' '),
          }))} />
          <div className={styles.row}>
            <Button variant="primary" pending={change.pending} blocked={change.blocked} disabled={choice === ''} onClick={() => void act({ change: 'choose', option: Number(choice) })}>Connect this one</Button>
            <Button variant="ghost" onClick={() => setGiving(!giving)}>None of these: give its documentation</Button>
          </div>
          {giving ? giveDocs : null}
        </div>
      );
      break;
    case 'documentation':
      body = item.reachable === false ? (
        <div className={styles.stack}>
          <p className={styles.muted}>Silo has nothing to go on for this one, and no site for it answered. Raise a ticket and Silo&apos;s team will connect it with you.</p>
          <div className={styles.row}>{ticket}</div>
          <details className={styles.disclosure}>
            <summary>Have its API documentation, or its API description file?</summary>
            {giveDocs}
            {giveDescription}
          </details>
        </div>
      ) : (
        <div className={styles.stack}>
          {giveDocs}
          {suggested === null ? giveDescription : null}
          <div className={styles.row}><span className={styles.muted}>Neither to hand?</span>{ticket}</div>
        </div>
      );
      break;
    case 'waiting':
      body = item.connectionId === null ? null : (
        <div className={styles.stack}>
          <WhatItNeeds connectionId={item.connectionId} onKeys={() => void act({ change: 'test' })} />
          <div className={styles.row}>
            <Button variant="primary" icon="play" pending={change.pending} blocked={change.blocked} onClick={() => void act({ change: 'test' })}>Test it</Button>
            <span className={styles.muted}>Saving its keys tests it. After signing in, test it here.</span>
          </div>
        </div>
      );
      break;
    case 'review':
      body = item.connectionId === null ? null : (
        <div className={styles.row}>
          <LinkButton variant="primary" href={connectionHref(item.connectionId)}>Check and confirm it</LinkButton>
        </div>
      );
      break;
    case 'connected':
      body = item.connectionId === null ? null : <div className={styles.row}><LinkButton href={connectionHref(item.connectionId)}>Open it</LinkButton></div>;
      break;
    case 'failed':
      body = (
        <div className={styles.stack}>
          <p className={own.failure}>{item.failure?.message ?? 'It stopped.'}</p>
          <div className={styles.row}>
            <Button variant="primary" icon="refresh" pending={change.pending} blocked={change.blocked} onClick={() => void act({ change: 'retry' })}>Try again</Button>
            {item.connectionId !== null ? <LinkButton href={hrefWith('/connect/connections/', { connection: item.connectionId, tab: 'setup' })}>Open it</LinkButton>
              // Silo's own model stopped it (ENG-760): documentation pages would stop the same way, as the AI reads them, but an
              // API description is written without it (ENG-805), so that is what is offered.
              : item.failure?.code.startsWith('model.') === true ? <Button variant="ghost" onClick={() => setGiving(!giving)}>Give its API description instead</Button>
              : <Button variant="ghost" onClick={() => setGiving(!giving)}>Give its documentation instead</Button>}
          </div>
          {giving && item.connectionId === null ? <>
            {item.failure?.code.startsWith('model.') === true
              ? <p className={styles.muted}>An API description (OpenAPI or Swagger, WSDL, OData or GraphQL), as a file or at its address, is written into a connector without Silo&apos;s AI, so it can be connected now.</p> : null}
            {giveDocs}{giveDescription}
          </> : null}
        </div>
      );
      break;
    default:
      body = null;
  }

  return (
    <li className={[own.item, item.status === 'removed' ? own.removed : ''].join(' ')}>
      <div className={own.head}>
        <div className={own.title}>
          <h3 className={styles.subheading}>{item.asked}</h3>
          {found !== null ? <span className={styles.muted}>{found}</span> : null}
        </div>
        <span className={styles.row}>
          {BUSY.has(item.status) ? <Spinner size={14} /> : null}
          <Badge tone={state.tone}>{state.label}</Badge>
          {item.status !== 'removed' && item.status !== 'connected' && !BUSY.has(item.status) ? (
            <Button size="sm" variant="ghost" icon="close" pending={change.pending} blocked={change.blocked} onClick={() => void act({ change: 'remove' })}>Take off</Button>
          ) : null}
        </span>
      </div>
      {item.progress !== null && item.status !== 'failed' ? <p className={styles.muted} aria-live="polite">{item.progress}</p> : null}
      {body}
      {ticketing ? (
        <TicketDialog item={item} onClose={() => setTicketing(false)} onRaised={(ticketId) => {
          setTicketing(false);
          void act({ change: 'ticket', ticketId });
        }} />
      ) : null}
    </li>
  );
}

export function BatchPage({ batchId }: { batchId: string }) {
  const read = useQuery('getConnectorBatch', { params: { batchId } });
  const testAll = useAction('testConnectorBatch', {
    failures: 'toast', invalidates: ['getConnectorBatch', 'listConnectorBatches'],
    said: (_d, input) => `Testing ${plural(input.body.itemIds.length, 'system')}: each reads a little of every object`,
  });
  const b = read.data;
  useRefreshWhile(b === undefined || b.working, read.refetch, 2500);
  usePageContext({ scope: { kind: 'page', page: 'connect' }, scopeLabel: 'Connecting several systems' });
  const crumbs = [{ label: 'Connections' }, { label: 'Connections', href: '/connect/connections/' }];

  if (b === undefined) {
    return (
      <Page title="Connecting several systems" crumbs={crumbs}>
        {read.status === 'error' ? <ErrorState error={read.error} what="The list" onRetry={read.refetch} /> : <Loading label="Reading the list" />}
      </Page>
    );
  }
  const live = b.items.filter((i) => i.status !== 'removed');
  const busy = live.filter((i) => BUSY.has(i.status)).length;
  const onYou = live.filter((i) => ON_YOU.has(i.status)).length;
  const connected = live.filter((i) => i.status === 'connected').length;
  // What Silo is doing or has done first; what it needs the person for after (flagged); what was taken off last.
  const going = live.filter((i) => !FLAGGED.has(i.status));
  const flagged = live.filter((i) => FLAGGED.has(i.status));
  const removed = b.items.filter((i) => i.status === 'removed');
  const waiting = live.filter((i) => i.status === 'waiting' && i.connectionId !== null);

  return (
    <Page title={`Connecting ${plural(live.length, 'system')}`} crumbs={crumbs}
      description={b.finish ? 'Each one that passes its tests is confirmed and made live.' : 'Each one that passes its tests waits for you to check what it read and confirm it.'}
      actions={<>
        {waiting.length > 1 ? (
          <Button icon="play" pending={testAll.pending} blocked={testAll.blocked} onClick={() => void testAll.run({ params: { batchId }, body: { itemIds: waiting.map((i) => i.id) } })}>
            Test the {waiting.length} waiting
          </Button>
        ) : null}
        <LinkButton href="/connect/connections/?several=1" icon="plus">Another list</LinkButton>
      </>}>
      {live.length === 0 ? (
        <EmptyState icon="plug" title="Nothing left on this list" action={<LinkButton href="/connect/connections/">Back to Connections</LinkButton>}>Every system was taken off it.</EmptyState>
      ) : (
        <>
          {busy > 0 ? (
            <Banner tone="info" title={`Silo is working on ${plural(busy, 'system')}`}>
              You can leave this page: Silo carries on, and tells you in your notifications when it has done all it can.
              {flagged.length > 0 ? ` ${plural(flagged.length, 'system needs', 'systems need')} your input: they are listed last, each saying what it needs.` : ''}
            </Banner>
          ) : onYou > 0 ? (
            <Banner tone="warn" title={`${plural(onYou, 'system needs', 'systems need')} you`}>
              Silo has done what it can alone. Each one below says what it needs.{connected > 0 ? ` ${connected} connected already.` : ''}
            </Banner>
          ) : connected === live.length ? (
            <Banner tone="ok" title="All connected">People can query each one, and Ask can answer from them.</Banner>
          ) : null}
          {going.length > 0 ? (
            <Panel padded={false}>
              <ul className={own.items} aria-label="The systems Silo is connecting">
                {going.map((i) => <BatchItem key={i.id} batch={b} item={i} />)}
              </ul>
            </Panel>
          ) : null}
          {flagged.length > 0 ? (
            <Section title="Needs your input" description="Silo could not connect these alone. It connects everything else first; each of these says what it needs from you.">
              <Panel padded={false}>
                <ul className={own.items} aria-label="The systems that need your input">
                  {flagged.map((i) => <BatchItem key={i.id} batch={b} item={i} />)}
                </ul>
              </Panel>
            </Section>
          ) : null}
          {removed.length > 0 ? (
            <details className={styles.disclosure}>
              <summary>{plural(removed.length, 'system')} taken off the list</summary>
              <ul className={own.items}>{removed.map((i) => <BatchItem key={i.id} batch={b} item={i} />)}</ul>
            </details>
          ) : null}
        </>
      )}
    </Page>
  );
}

/** On Connections: the person's lists still being worked on or waiting on them, each a link to follow it. */
export function BatchesUnderway() {
  const lists = useQuery('listConnectorBatches', { query: { limit: 5 } }, { staleMs: 30_000 });
  const underway = (lists.data?.batches ?? []).filter((x) => x.working || x.waitingOnYou > 0);
  if (underway.length === 0) return null;
  return (
    <Banner tone={underway.some((x) => x.waitingOnYou > 0) ? 'warn' : 'info'} title={underway.length === 1 ? 'Connecting several systems' : `Connecting ${underway.length} lists of systems`}>
      <span className={own.lists}>
        {underway.map((x) => (
          <Link key={x.id} href={batchHref(x.id)}>
            {x.connected} of {plural(x.total, 'system')} connected{x.waitingOnYou > 0 ? `, ${x.waitingOnYou} need${x.waitingOnYou === 1 ? 's' : ''} you` : ''}{x.working ? ', Silo still working' : ''}
          </Link>
        ))}
      </span>
    </Banner>
  );
}
