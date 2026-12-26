'use client';

// Connecting a system the catalogue does not have (D372): from Connections, as anyone connects
// anything, not from inside the builder. The person names the system (the name they searched for,
// to start with), gives the address of its API documentation if they know it, and the team that
// owns it. Without an address, Silo finds the documentation itself, as Connect several does for a
// list (D428), for this one system (ENG-760); other ways to describe it (pasted documentation,
// a description file, sample emails, its address alone) are folded away. Silo writes the
// connector in the background, saying each step as it goes, then opens the connection's own
// page, where the steps to finish connecting it are. A failure says what to try instead. In
// the connector builder the same dialog also offers writing a connector by hand.

import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import type { Input } from '../../api/client.api.ts';
import { Badge } from '../../components/badge.component.tsx';
import { Banner } from '../../components/banner.component.tsx';
import { PlanRoomNotice, usePlanRoom } from './planRoom.view.tsx';
import { Button } from '../../components/button.component.tsx';
import { Dialog } from '../../components/dialog.component.tsx';
import { fieldError, FormActions, RadioGroup, SelectField, TextArea, TextField } from '../../components/field.component.tsx';
import { Panel } from '../../components/page.component.tsx';
import { ErrorMessage } from '../../components/states.component.tsx';
import { Time } from '../../components/time.component.tsx';
import { useToast } from '../../components/toast.component.tsx';
import { useMutation, useQuery } from '../../data/query.data.ts';
import { useRefreshWhile } from '../../hooks/refresh.hook.ts';
import { hrefWith } from '../../utils/href.util.ts';
import { useOwningScope } from './owningScope.view.tsx';
import { batchHref } from './several.view.tsx';
import styles from './connect.view.module.css';

/**
 * A draft stopped because Silo's own model could not be reached (its sign-in, the provider, a time-out):
 * nothing about the documentation, so the person is not sent back to change it.
 */
const MODEL_UNREACHABLE = new Set([
  'model.credentials_unavailable', 'model.provider_auth', 'model.provider_unreachable', 'model.provider_capacity', 'model.provider_error',
  'model.timeout', 'model.role_unavailable', 'model.ledger_unavailable', 'model.call_failed',
]);

type Documentation = Input<'draftConnector'>['body']['documentation'];

const slugOf = (name: string) => name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 63) || 'connector';

/** D368: a draft as it is written, each step said as it happens; what to try where it stops. */
function DraftProgress({ draftId, onDone, onBack }: { draftId: string; onDone: (connectionId: string) => void; onBack: () => void }) {
  const progress = useQuery('getConnectorDraft', { params: { draftId } });
  const d = progress.data;
  useRefreshWhile(d === undefined || d.status === 'writing', progress.refetch, 1500);
  useEffect(() => {
    if (d?.status === 'done' && d.connectionId !== null) onDone(d.connectionId);
  }, [d?.status, d?.connectionId, onDone]);
  return (
    <div className={styles.stack} data-grow-host="">
      <Panel>
        <div className={styles.stack} data-grow-host="" aria-live="polite">
          <span className={styles.row}>
            <Badge tone={d?.status === 'failed' ? 'danger' : d?.status === 'done' ? 'ok' : 'info'}>{d?.status === 'failed' ? 'Stopped' : d?.status === 'done' ? 'Written' : 'Writing'}</Badge>
            <span className={styles.muted}>Silo reads the documentation, writes the connector and checks it. This takes a minute or two. You can leave this page: it carries on, and tells you when it is written.</span>
          </span>
          <ol className={styles.plainList} aria-label="What it is doing">
            {(d?.lines ?? []).map((l, i) => <li key={i}><span className={styles.muted}><Time value={l.at} /></span> {l.text}</li>)}
          </ol>
          {progress.status === 'error' ? <ErrorMessage error={progress.error} onRetry={progress.refetch} /> : null}
        </div>
      </Panel>
      {d?.status === 'failed' && d.error !== null ? (
        MODEL_UNREACHABLE.has(d.error.code) ? (
          <Banner tone="danger" title="Silo's AI model could not be reached">
            Nothing is wrong with the documentation you gave. The model that writes connectors could not be reached just now, so nothing was
            written. Try again in a few minutes; if it keeps happening, contact Silo support.
          </Banner>
        ) : (
          <Banner tone="danger" title="It could not write the connector">
            {d.error.message} Try the address of its API reference (the pages listing what you can read), or go back and paste the documentation instead.
          </Banner>
        )
      ) : null}
      <FormActions><Button onClick={onBack}>{d?.status === 'failed' ? 'Back, to try again' : 'Back'}</Button></FormActions>
    </div>
  );
}

/**
 * A connector for a system the catalogue does not have, from its documentation; with byHand, in
 * the connector builder, also an empty one to write by hand (onByHand opens its editor).
 */
export function NewConnectorDialog({ open, onClose, byHand, codeOnly = false, initialName }: {
  open: boolean; onClose: () => void; byHand?: (connectorId: string) => void;
  /** Connector code: only a connector written in code (connecting from documentation is in Connections). */
  codeOnly?: boolean;
  /** The system's name as the person searched the catalogue for it (ENG-760), so it is not typed again. */
  initialName?: string | undefined;
}) {
  const say = useToast();
  const router = useRouter();
  const owning = useOwningScope();
  const draft = useMutation('draftConnector', { invalidates: ['listConnectors', 'listConnections'] });
  const start = useMutation('startConnectorDraft');
  const create = useMutation('createConnector', { invalidates: ['listConnectors'] });
  // ENG-760: no documentation address given: Silo finds it, as Connect several does, for this one system.
  const find = useMutation('startConnectorBatch', { invalidates: ['listConnectorBatches', 'listConnections'] });
  const [route, setRoute] = useState<'ai' | 'visual'>(codeOnly ? 'visual' : 'ai');
  const [name, setName] = useState(initialName?.trim() ?? '');
  const [slug, setSlug] = useState<string | undefined>(undefined);
  const [provider, setProvider] = useState('');
  const [kind, setKind] = useState<Documentation['kind']>('url');
  const [draftId, setDraftId] = useState<string | undefined>(undefined);
  const [text, setText] = useState('');
  const [url, setUrl] = useState('');
  const [baseUrl, setBaseUrl] = useState('');
  const slugValue = slug ?? slugOf(name);
  // D405: what the plan would refuse is said at the top, before anything is filled in.
  const planRefused = usePlanRoom(route).refused;
  const documentation = (): Documentation => {
    switch (kind) {
      case 'openapi': case 'wsdl': case 'graphql': case 'odata': return { kind, text };
      case 'text': return { kind, title: name.trim(), text };
      case 'email': return { kind, samples: text.split(/\n-{3,}\n/).map((s) => s.trim()).filter(Boolean) };
      case 'url': return { kind, url: url.trim() };
      case 'base_url': return { kind };
      case 'pages': return { kind };
    }
  };
  // D327: a system with only web pages is reached through a Silo Agent on its network.
  const pages = kind === 'pages';
  const pools = useQuery('listAgentPools', route === 'ai' && pages ? {} : null);
  const [poolId, setPoolId] = useState('');
  // D368: documentation the model reads (an address, or pasted text) is written in the background, said as it goes.
  const followed = route === 'ai' && (kind === 'url' || kind === 'text');
  // ENG-760: by name alone, where the person does not know the documentation's address.
  const byName = route === 'ai' && kind === 'url' && url.trim() === '';
  const error = route === 'ai' ? (byName ? find.error : followed ? start.error : draft.error) : create.error;
  const pending = draft.pending || create.pending || start.pending || find.pending || owning.pending || draftId !== undefined;
  const opened = useCallback((connectionId: string) => {
    say(`${name.trim() || 'The'} connector is written: follow the steps on this page to finish connecting it`);
    onClose();
    router.push(hrefWith('/connect/connections/', { connection: connectionId }) as never);
  }, [say, name, onClose, router]);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (route === 'ai') {
      const scope = await owning.resolve();
      if (scope === undefined) return;
      if (byName) {
        // Silo finds the documentation, writes and tests the connector, asks for the keys, and makes it live once its tests
        // pass; the batch's page says each step and what it needs from the person.
        const r = await find.run({ body: { names: [name.trim()], owningScopeId: scope, finish: true } });
        if (r.ok) {
          say(`Silo is finding ${name.trim()}'s documentation and writing its connector: this page says when it needs you`);
          onClose();
          router.push(batchHref(r.data.id) as never);
        }
        return;
      }
      const body = {
        name: name.trim(), slug: slugValue, documentation: documentation(),
        ...(baseUrl.trim() !== '' ? { baseUrl: baseUrl.trim() } : {}),
        sandbox: { name: name.trim(), owningScopeId: scope, ...(pages && poolId !== '' ? { agentPoolId: poolId } : {}) },
      };
      if (followed) {
        const r = await start.run({ body });
        if (r.ok) setDraftId(r.data.draftId);
        return;
      }
      const r = await draft.run({ body }, { timeoutMs: 270_000 });
      if (r.ok) opened(r.data.connectionId);
    } else {
      const r = await create.run({ body: { name: name.trim(), slug: slugValue, provider: provider.trim(), sourceRoute: 'visual' } });
      if (r.ok) {
        say(`${r.data.name} created: write it in the editor`);
        byHand?.(r.data.id);
      }
    }
  };
  const needsText = kind === 'openapi' || kind === 'wsdl' || kind === 'graphql' || kind === 'odata' || kind === 'text' || kind === 'email';
  const slugClash = fieldError(error, 'slug') !== undefined;
  if (draftId !== undefined) {
    return (
      <Dialog open={open} onClose={onClose} title={`Connecting ${name.trim()}`} size="lg">
        <DraftProgress draftId={draftId} onDone={opened} onBack={() => setDraftId(undefined)} />
      </Dialog>
    );
  }
  return (
    <Dialog open={open} onClose={onClose} title={codeOnly ? 'New connector, in code' : byHand === undefined ? 'Connect a system from its documentation' : 'New connector'} size="lg" busy={pending}
      description={route === 'ai' ? 'Silo reads the system\'s API documentation and writes its connector, finding the documentation itself if you only know the name. Then it walks you through signing in, a test read and going live.' : undefined}>
      <form onSubmit={submit} className={styles.form}>
        <PlanRoomNotice need={route} />
        {byHand !== undefined && !codeOnly ? (
          <RadioGroup name="route" label="How" value={route} onChange={setRoute} options={[
            { value: 'ai', label: 'From its documentation', hint: 'Silo reads the system\'s documentation and writes the connector; its connection\'s page takes you through the rest.' },
            { value: 'visual', label: 'By hand', hint: 'Write the connector yourself in the editor, trying it as you go.' },
          ]} />
        ) : null}
        <div className={styles.split}>
          <TextField label="System" required maxLength={200} value={name} onChange={(e) => setName(e.target.value)} data-autofocus error={fieldError(error, 'name') ?? fieldError(error, 'names')}
            placeholder="Gmail" hint="As people call it." />
          {route === 'visual' ? (
            <TextField label="Made by" required maxLength={200} value={provider} onChange={(e) => setProvider(e.target.value)} placeholder="Google"
              hint="The company that makes the system." error={fieldError(error, 'provider')} />
          ) : null}
          {route === 'visual' || slugClash ? (
            <TextField label="Short name" required value={slugValue} onChange={(e) => setSlug(e.target.value)} spellCheck={false}
              hint={slugClash ? 'Another connector has this one: change it.' : 'How Silo names it in addresses: lower-case letters, digits and hyphens.'} error={fieldError(error, 'slug')} />
          ) : null}
        </div>
        {route === 'ai' ? (
          <>
            {kind === 'url' ? (
              <TextField label="Its API documentation (optional)" type="url" value={url} onChange={(e) => setUrl(e.target.value)} error={fieldError(error, 'documentation.url')}
                placeholder="https://developers.google.com/workspace/gmail/api/reference/rest"
                hint="Leave it empty and Silo finds the documentation itself. If you know the address of its API documentation or reference, Silo reads every page in that part of the site." />
            ) : null}
            {needsText ? (
              <TextArea label={kind === 'email' ? 'Sample emails, whole, separated by a line of ---' : kind === 'text' ? 'Its documentation, pasted' : 'Paste it here'} required rows={10}
                value={text} onChange={(e) => setText(e.target.value)} spellCheck={false}
                hint={kind === 'email' ? 'Read in your cell, never by a model; only counts are kept, never a sample.' : kind === 'text' ? 'Documentation written for people, never records.' : undefined}
                error={fieldError(error, 'documentation.text')} />
            ) : null}
            {kind === 'base_url' || kind === 'graphql' || kind === 'odata' ? (
              <TextField label="The system's address" required value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="https://api.example.com" error={fieldError(error, 'baseUrl')} />
            ) : null}
            {pages ? (
              <>
                <TextField label="The address you open it at" required value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="https://erp.example.internal"
                  hint="As people open it in their browser. Silo reads its pages through your Silo Agent, which signs in with the login you give next." error={fieldError(error, 'baseUrl')} />
                <SelectField label="Silo Agent" required value={poolId} onChange={(e) => setPoolId(e.target.value)}
                  placeholder={(pools.data?.pools.length ?? 0) === 0 ? 'No agent yet: set one up in Agents' : 'The agent on its network'}
                  options={(pools.data?.pools ?? []).map((p) => ({ value: p.id, label: p.name }))}
                  hint="Its host needs a browser (Chrome, Chromium or Edge) named in the agent's settings, and this system's address among its targets." />
              </>
            ) : null}
            {owning.field}
            <details className={styles.disclosure}>
              <summary>Another way to describe it</summary>
              <div className={styles.stack} data-grow-host="">
                <SelectField label="What you have" value={kind} onChange={(e) => setKind(e.target.value as Documentation['kind'])} options={[
                  { value: 'url', label: 'The address of its documentation' }, { value: 'text', label: 'Its documentation, pasted' },
                  { value: 'openapi', label: 'An OpenAPI description' }, { value: 'wsdl', label: 'A WSDL (SOAP)' }, { value: 'graphql', label: 'A GraphQL schema' },
                  { value: 'odata', label: 'An OData $metadata document' }, { value: 'email', label: 'Sample emails (a system with no API)' }, { value: 'base_url', label: 'Only its address' },
                  { value: 'pages', label: 'Only its web pages (no API, database or file)' },
                ]} />
                {kind !== 'base_url' && kind !== 'graphql' && kind !== 'odata' && !pages ? (
                  <TextField label="The system's address, if the documentation gives none or another" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)}
                    placeholder="https://api.example.com" error={fieldError(error, 'baseUrl')} />
                ) : null}
              </div>
            </details>
          </>
        ) : null}
        {error !== undefined && ['name', 'names', 'provider', 'slug', 'baseUrl', 'documentation.text', 'documentation.url'].every((f) => fieldError(error, f) === undefined) ? <ErrorMessage error={error} /> : null}
        <FormActions>
          <Button onClick={onClose} disabled={pending}>Cancel</Button>
          <Button type="submit" variant="primary" pending={pending} blocked={route === 'ai' ? (byName ? find.blocked : followed ? start.blocked : draft.blocked) : create.blocked}
            disabled={planRefused || name.trim() === '' || (route === 'visual' && provider.trim() === '')
              || (route === 'ai' && (!owning.ready || (needsText && text.trim() === '') || (pages && (baseUrl.trim() === '' || poolId === ''))))}>
            {route === 'ai' ? `Connect ${name.trim() || 'it'}` : 'Create and open the editor'}
          </Button>
        </FormActions>
      </form>
    </Dialog>
  );
}
