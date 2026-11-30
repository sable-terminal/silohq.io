'use client';

// The connector builder (spec 16.3, 16.4, 16.6): a connector for a system the catalogue does not
// have. From documentation, the AI route: an OpenAPI, WSDL, GraphQL or OData description, a
// documentation page or text, sample emails, or the base URL alone, drafted into a private
// connector and a sandbox connection, then probed, reconciled, tested and mapped, stage by stage,
// with the person confirming each object's mapping. By hand, the visual route: the manifest as
// YAML, checked step by step, tried against the sandbox (the rows read go back to the person
// and nowhere else), then published, which runs the conformance suite. A half-built connector
// stays a draft the editor can open.

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import type { Input, Output } from '../../api/client.api.ts';
import { Badge } from '../../components/badge.component.tsx';
import { Banner } from '../../components/banner.component.tsx';
import { Button, LinkButton } from '../../components/button.component.tsx';
import { Dialog } from '../../components/dialog.component.tsx';
import { fieldError, FormActions, RadioGroup, SelectField, TextArea, TextField } from '../../components/field.component.tsx';
import { Page, Panel, Section, Toolbar } from '../../components/page.component.tsx';
import { QueryView } from '../../components/query.component.tsx';
import { EmptyNote, EmptyState, ErrorMessage, Loading } from '../../components/states.component.tsx';
import { DataTable } from '../../components/table.component.tsx';
import { Time } from '../../components/time.component.tsx';
import { useToast } from '../../components/toast.component.tsx';
import { useBlocked, useData, useMutation, useQuery } from '../../data/query.data.ts';
import { useParams } from '../../hooks/params.hook.ts';
import { useRefreshWhile } from '../../hooks/refresh.hook.ts';
import { connectionHref } from '../../navigation/links.navigation.ts';
import { usePageContext, useWorkspace } from '../../shell/context.shell.tsx';
import { plural } from '../../utils/format.util.ts';
import { hrefWith } from '../../utils/href.util.ts';
import { useOwningScope } from './owningScope.view.tsx';
import { BuildPage } from './build.view.tsx';
import { Rows, SandboxSecrets } from './buildParts.view.tsx';
import styles from './connect.view.module.css';
import { Tutorial } from '../tutorial.view.tsx';

type Connector = Output<'listConnectors'>['connectors'][number];
type Documentation = Input<'draftConnector'>['body']['documentation'];
type Issue = Output<'validateDraft'>['issues'][number];
type Step = NonNullable<Input<'validateDraft'>['body']['step']>;
type Doc = Record<string, unknown>;

const STEP: Record<Step, string> = {
  transport: 'Transport', auth: 'Sign-in', objects: 'Objects', records: 'Records', fields: 'Fields', paging: 'Paging', pushdown: 'Filtering at the source', errors: 'Errors',
};
const ROUTE: Record<Connector['sourceRoute'], string> = { ai: 'From documentation', visual: 'By hand', catalogue: 'Catalogue', silo: 'Silo' };

const slugOf = (name: string) => name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 63) || 'connector';

/** A first manifest to start from by hand: one REST object, read with a bearer token. */
const STARTER = (name: string, provider: string): Doc => ({
  schemaVersion: '1',
  identity: { name, provider, version: '0.1.0' },
  transport: { viaAgent: false, baseUrl: 'https://api.example.com' },
  protocol: { kind: 'rest' },
  auth: { strategy: 'bearer', fields: [{ name: 'token', kind: 'secret', label: 'API token', role: 'token' }] },
  objects: [{
    name: 'records', identifier: ['id'],
    fields: [{ name: 'id', type: 'string' }, { name: 'name', type: 'string' }],
    source: { kind: 'rest', request: { method: 'GET', path: '/v1/records' }, records: { jsonata: 'results' } },
  }],
});

function Issues({ issues }: { issues: readonly Issue[] }) {
  if (issues.length === 0) return null;
  return (
    <ul className={styles.plainList} aria-label="Problems">
      {issues.map((i, n) => (
        <li key={n}><span className={styles.mono}>{i.path || '(document)'}{i.line !== undefined ? `, line ${i.line}${i.column !== undefined ? `:${i.column}` : ''}` : ''}</span>: {i.message}</li>
      ))}
    </ul>
  );
}

// ----------------------------------------------------------------------------- new connector

/** D368: a draft from documentation as it is written, each step said as it happens; the build opened when it is done. */
function DraftProgress({ draftId, onDone }: { draftId: string; onDone: (connectionId: string) => void }) {
  const progress = useQuery('getConnectorDraft', { params: { draftId } });
  const d = progress.data;
  useRefreshWhile(d === undefined || d.status === 'writing', progress.refetch, 1500);
  useEffect(() => {
    if (d?.status === 'done' && d.connectionId !== null) onDone(d.connectionId);
  }, [d?.status, d?.connectionId, onDone]);
  return (
    <Panel>
      <div className={styles.stack} data-grow-host="" aria-live="polite">
        <span className={styles.row}>
          <Badge tone={d?.status === 'failed' ? 'danger' : d?.status === 'done' ? 'ok' : 'info'}>{d?.status === 'failed' ? 'Stopped' : d?.status === 'done' ? 'Written' : 'Writing'}</Badge>
          <span className={styles.muted}>It reads the documentation, writes the connector and checks it. This takes a minute or two.</span>
        </span>
        <ol className={styles.plainList} aria-label="What it is doing">
          {(d?.lines ?? []).map((l, i) => <li key={i}><span className={styles.muted}><Time value={l.at} /></span> {l.text}</li>)}
        </ol>
        {d?.status === 'failed' && d.error !== null ? <Banner tone="danger" title="It could not write the connector">{d.error.message}</Banner> : null}
        {progress.status === 'error' ? <ErrorMessage error={progress.error} onRetry={progress.refetch} /> : null}
      </div>
    </Panel>
  );
}

function NewConnectorDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const say = useToast();
  const [, set] = useParams();
  const owning = useOwningScope();
  const draft = useMutation('draftConnector', { invalidates: ['listConnectors', 'listConnections'] });
  const start = useMutation('startConnectorDraft');
  const create = useMutation('createConnector', { invalidates: ['listConnectors'] });
  const [route, setRoute] = useState<'ai' | 'visual'>('ai');
  const [name, setName] = useState('');
  const [slug, setSlug] = useState<string | undefined>(undefined);
  const [provider, setProvider] = useState('');
  const [kind, setKind] = useState<Documentation['kind']>('url');
  const [draftId, setDraftId] = useState<string | undefined>(undefined);
  const [text, setText] = useState('');
  const [title, setTitle] = useState('');
  const [url, setUrl] = useState('');
  const [baseUrl, setBaseUrl] = useState('');
  const slugValue = slug ?? slugOf(name);
  const documentation = (): Documentation => {
    switch (kind) {
      case 'openapi': case 'wsdl': case 'graphql': case 'odata': return { kind, text };
      case 'text': return { kind, title: title.trim() || name.trim(), text };
      case 'email': return { kind, samples: text.split(/\n-{3,}\n/).map((s) => s.trim()).filter(Boolean) };
      case 'url': return { kind, url: url.trim() };
      case 'base_url': return { kind };
    }
  };
  // D368: documentation the model reads (an address, or pasted text) is drafted in the background, said as it goes.
  const followed = route === 'ai' && (kind === 'url' || kind === 'text');
  const error = route === 'ai' ? (followed ? start.error : draft.error) : create.error;
  const pending = draft.pending || create.pending || start.pending || owning.pending || draftId !== undefined;
  const opened = useCallback((connectionId: string) => {
    say('Written: the steps to connect it are on this page');
    set({ new: undefined, build: connectionId }, { push: true });
  }, [say, set]);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (route === 'ai') {
      const scope = await owning.resolve();
      if (scope === undefined) return;
      const body = {
        name: name.trim(), slug: slugValue, ...(provider.trim() !== '' ? { provider: provider.trim() } : {}), documentation: documentation(),
        ...(baseUrl.trim() !== '' ? { baseUrl: baseUrl.trim() } : {}), sandbox: { name: name.trim(), owningScopeId: scope },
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
      if (r.ok) set({ new: undefined, edit: r.data.id }, { push: true });
    }
  };
  const needsText = kind === 'openapi' || kind === 'wsdl' || kind === 'graphql' || kind === 'odata' || kind === 'text' || kind === 'email';
  const slugClash = fieldError(error, 'slug') !== undefined;
  if (draftId !== undefined) {
    return (
      <Dialog open={open} onClose={onClose} title={`Writing ${name.trim()}`} size="lg">
        <DraftProgress draftId={draftId} onDone={opened} />
        <FormActions><Button onClick={() => setDraftId(undefined)}>Back</Button></FormActions>
      </Dialog>
    );
  }
  return (
    <Dialog open={open} onClose={onClose} title="New connector" size="lg" busy={pending}>
      <form onSubmit={submit} className={styles.form}>
        <RadioGroup name="route" label="How" value={route} onChange={setRoute} options={[
          { value: 'ai', label: 'From its documentation', hint: 'Silo reads the system\'s documentation, writes the connector and a sandbox connection, reads the system, tests it and proposes object types for you to confirm.' },
          { value: 'visual', label: 'By hand', hint: 'Write the manifest yourself, step by step, and try it against a sandbox as you go.' },
        ]} />
        <div className={styles.split}>
          <TextField label="Name" required maxLength={200} value={name} onChange={(e) => setName(e.target.value)} data-autofocus error={fieldError(error, 'name')}
            placeholder="Gmail" hint="The system you are connecting, as people call it." />
          {route === 'visual' ? (
            <TextField label="Made by" required maxLength={200} value={provider} onChange={(e) => setProvider(e.target.value)} placeholder="Google"
              hint="The company that makes the system." error={fieldError(error, 'provider')} />
          ) : null}
          {route === 'visual' || slugClash ? (
            <TextField label="Short name" required value={slugValue} onChange={(e) => setSlug(e.target.value)} spellCheck={false}
              hint="How Silo names it in addresses: lower-case letters, digits and hyphens." error={fieldError(error, 'slug')} />
          ) : null}
        </div>
        {route === 'ai' ? (
          <>
            <SelectField label="What you have" value={kind} onChange={(e) => setKind(e.target.value as Documentation['kind'])} options={[
              { value: 'url', label: 'The address of its documentation' }, { value: 'text', label: 'Documentation, pasted' },
              { value: 'openapi', label: 'An OpenAPI description' }, { value: 'wsdl', label: 'A WSDL (SOAP)' }, { value: 'graphql', label: 'A GraphQL schema' },
              { value: 'odata', label: 'An OData $metadata document' }, { value: 'email', label: 'Sample emails (a system with no API)' }, { value: 'base_url', label: 'Only its address' },
            ]} hint={kind === 'url' ? 'Its API documentation\'s first page: Silo reads every page in that part of the site.' : undefined} />
            {kind === 'text' ? <TextField label="Documentation title" value={title} onChange={(e) => setTitle(e.target.value)} /> : null}
            {needsText ? (
              <TextArea label={kind === 'email' ? 'Sample emails, whole, separated by a line of ---' : 'Paste it here'} required rows={10} value={text} onChange={(e) => setText(e.target.value)} spellCheck={false}
                hint={kind === 'email' ? 'Drafted in your cell, never by a model; only counts are kept, never a sample.' : kind === 'text' ? 'Documentation written for people: never record values.' : undefined}
                error={fieldError(error, 'documentation.text')} />
            ) : null}
            {kind === 'url' ? <TextField label="Address" type="url" required value={url} onChange={(e) => setUrl(e.target.value)} error={fieldError(error, 'documentation.url')} /> : null}
            <TextField label={kind === 'base_url' || kind === 'graphql' || kind === 'odata' ? 'The system\'s address' : 'The system\'s address (if the description gives none or another)'}
              required={kind === 'base_url' || kind === 'graphql' || kind === 'odata'} value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="https://api.example.com"
              error={fieldError(error, 'baseUrl')} />
            {owning.field}
          </>
        ) : null}
        {error !== undefined && ['name', 'provider', 'slug', 'baseUrl', 'documentation.text', 'documentation.url'].every((f) => fieldError(error, f) === undefined) ? <ErrorMessage error={error} /> : null}
        <FormActions>
          <Button onClick={onClose} disabled={pending}>Cancel</Button>
          <Button type="submit" variant="primary" pending={pending} blocked={route === 'ai' ? (followed ? start.blocked : draft.blocked) : create.blocked}
            disabled={name.trim() === '' || (route === 'visual' && provider.trim() === '') || (route === 'ai' && (!owning.ready || (needsText && text.trim() === '') || (kind === 'url' && url.trim() === '')))}>
            {route === 'ai' ? 'Write it' : 'Create and open the editor'}
          </Button>
        </FormActions>
      </form>
    </Dialog>
  );
}

// ----------------------------------------------------------------------------- the visual route's editor

function ImportDialog({ open, onClose, onImported }: { open: boolean; onClose: () => void; onImported: (document: Doc, notes: readonly string[]) => void }) {
  const importing = useMutation('importDraft');
  const [kind, setKind] = useState<'graphql' | 'odata' | 'wsdl'>('wsdl');
  const [text, setText] = useState('');
  const [name, setName] = useState('');
  const [provider, setProvider] = useState('');
  const [baseUrl, setBaseUrl] = useState('');
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const r = await importing.run({ body: { kind, text, name: name.trim(), provider: provider.trim(), ...(baseUrl.trim() !== '' ? { baseUrl: baseUrl.trim() } : {}) } });
    if (r.ok && r.data.issues.length === 0) {
      onImported(r.data.document, r.data.notes);
      onClose();
    }
  };
  return (
    <Dialog open={open} onClose={onClose} title="Start from a service description" size="lg" busy={importing.pending}
      description="Compiled without a model. What could not be carried over is named. It replaces what is in the editor.">
      <form onSubmit={submit} className={styles.form}>
        <RadioGroup name="import-kind" label="Description" value={kind} onChange={setKind} options={[
          { value: 'wsdl', label: 'WSDL (SOAP)' }, { value: 'graphql', label: 'GraphQL schema or introspection' }, { value: 'odata', label: 'OData $metadata' },
        ]} />
        <div className={styles.split}>
          <TextField label="Name" required value={name} onChange={(e) => setName(e.target.value)} />
          <TextField label="System maker" required value={provider} onChange={(e) => setProvider(e.target.value)} />
          <TextField label="The system's address" required={kind !== 'wsdl'} value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="https://" />
        </div>
        <TextArea label="Paste it here" required rows={10} spellCheck={false} value={text} onChange={(e) => setText(e.target.value)} />
        {importing.data !== undefined && importing.data.issues.length > 0 ? <Banner tone="warn" title="It could not be compiled"><Issues issues={importing.data.issues} /></Banner> : null}
        {importing.error !== undefined ? <ErrorMessage error={importing.error} /> : null}
        <FormActions>
          <Button onClick={onClose} disabled={importing.pending}>Cancel</Button>
          <Button type="submit" variant="primary" pending={importing.pending} blocked={importing.blocked} disabled={text.trim() === '' || name.trim() === '' || provider.trim() === ''}>Import</Button>
        </FormActions>
      </form>
    </Dialog>
  );
}

function InferPanel({ connectionId }: { connectionId: string }) {
  const infer = useMutation('inferConnection');
  const out = infer.data;
  return (
    <Section title="What the sandbox holds" description="Silo reads a sample of each object and works out its fields, identifier, paging and relationships, to help you write them.">
      <Toolbar end={<Button icon="search" pending={infer.pending} blocked={infer.blocked} onClick={() => void infer.run({ params: { connectionId }, body: {} }, { timeoutMs: 120_000 })}>Work it out</Button>} />
      {infer.error !== undefined ? <ErrorMessage error={infer.error} /> : null}
      {out !== undefined ? (
        <div className={styles.stack} data-grow-host="">
          {out.failures.length > 0 ? <Banner tone="warn" title="Some objects could not be read">{out.failures.map((f) => `${f.object}: ${f.meaning ?? f.code}`).join('; ')}</Banner> : null}
          {out.schema.objects.map((o) => (
            <Panel key={o.name}>
              <h3 className={styles.subheading}>{o.name} <span className={styles.muted}>({plural(o.sampled, 'record')} sampled{o.recordsPath !== null ? `, records at ${o.recordsPath}` : ''})</span></h3>
              <p className={styles.muted}>
                Identified by {o.identifier === null ? 'nothing found unique' : `${o.identifier.fields.join(', ')} (${Math.round(o.identifier.confidence * 100)}%)`}
                {o.paging.length > 0 ? `; pages by ${o.paging[0]!.style} at ${o.paging[0]!.path}` : ''}
              </p>
              <DataTable label={`Fields of ${o.name}`} rows={o.fields} rowKey={(f) => f.path} dense columns={[
                { id: 'name', header: 'Field', primary: true, cell: (f) => <span className={styles.mono}>{f.name}</span> },
                { id: 'path', header: 'Path', cell: (f) => <span className={styles.mono}>{f.path}</span> },
                { id: 'type', header: 'Type', width: 'sm', cell: (f) => `${f.type}${f.format !== null ? ` (${f.format})` : ''}${f.nullable ? ', may be empty' : ''}` },
                { id: 'sure', header: 'Sure', width: 'xs', align: 'end', cell: (f) => `${Math.round(f.confidence * 100)}%` },
              ]} />
              {o.relationships.length > 0 ? <p className={styles.muted}>Refers to: {o.relationships.map((r) => `${r.field} → ${r.targetObject}.${r.targetField}`).join('; ')}</p> : null}
            </Panel>
          ))}
        </div>
      ) : null}
    </Section>
  );
}

function Editor({ connectorId }: { connectorId: string }) {
  const say = useToast();
  const router = useRouter();
  const { api } = useData();
  const workspace = useWorkspace();
  const [params, set] = useParams();
  const connector = useQuery('getConnector', { params: { connectorId } });
  const versions = useQuery('listConnectorVersions', { params: { connectorId } });
  const connections = useQuery('listConnections', { query: { limit: 500 } });
  const owning = useOwningScope({ label: 'Team that owns its sandbox' });
  const sandboxes =(connections.data?.connections ?? []).filter((c) => c.connectorId === connectorId && c.status !== 'revoked');
  const sandboxId = params.get('connection') ?? sandboxes[0]?.id;
  const latest = versions.data?.versions[0];
  const opened = useQuery('getConnectorDocument', latest === undefined ? null : { params: { connectorId, versionId: latest.id } });
  const validate = useMutation('validateDraft');
  const attempt = useMutation('tryDraft', { invalidates: ['listConnectorVersions', 'listConnections'] });
  const publish = useMutation('publishDraft', { invalidates: ['listConnectorVersions', 'listConnections'] });
  const save = useMutation('createManifestVersion', { invalidates: ['listConnectorVersions'] });
  const [yaml, setYaml] = useState<string | undefined>(undefined);
  const [issues, setIssues] = useState<readonly Issue[]>([]);
  const [notes, setNotes] = useState<readonly string[]>([]);
  const [step, setStep] = useState<Step | ''>('');
  const [object, setObject] = useState('');
  const [importing, setImporting] = useState(false);
  const [parsed, setParsed] = useState<Doc | undefined>(undefined);
  usePageContext({ scope: { kind: 'page', page: 'connect' }, scopeLabel: connector.data?.name ?? 'Connector editor' });

  // The editor opens the latest version, or a starter for a connector with none.
  useEffect(() => {
    if (yaml !== undefined || versions.data === undefined || connector.data === undefined) return;
    if (latest !== undefined && opened.data === undefined) return;
    const doc = opened.data?.document ?? STARTER(connector.data.name, connector.data.provider);
    void api.call('convertDraft', { body: { to: 'yaml', document: doc as never } }).then((r) => {
      setYaml(r.yaml ?? '');
      setParsed(doc);
    }, () => setYaml(JSON.stringify(doc, null, 2)));
  }, [yaml, versions.data, connector.data, latest, opened.data, api]);

  /** The editor's text as a document, or its problems placed at their lines. */
  const toDocument = async (): Promise<Doc | undefined> => {
    try {
      const r = await api.call('convertDraft', { body: { to: 'json', yaml: yaml ?? '' } });
      setIssues(r.issues);
      if (r.document !== null) setParsed(r.document);
      return r.document ?? undefined;
    } catch (e) {
      setIssues([{ path: '', code: 'convert', message: e instanceof Error ? e.message : 'It could not be read.' }]);
      return undefined;
    }
  };
  const objects = Array.isArray(parsed?.['objects']) ? (parsed['objects'] as { name?: unknown }[]).map((o) => String(o.name ?? '')).filter(Boolean) : [];
  const authFields = (((parsed?.['auth'] as { fields?: unknown } | undefined)?.fields) ?? []) as { name: string; kind: string; label: string }[];

  const check = async () => {
    const doc = await toDocument();
    if (doc === undefined) return;
    const r = await validate.run({ body: { document: doc as never, ...(step !== '' ? { step } : {}), ...(object !== '' && step !== '' && ['records', 'fields', 'paging', 'pushdown'].includes(step) ? { object } : {}) } });
    if (r.ok) {
      setIssues(r.data.issues);
      if (r.data.issues.length === 0) say(r.data.complete ? (r.data.valid ? 'A complete, valid manifest' : 'Complete, with problems') : 'No problems in that step');
    }
  };
  const tryIt = async () => {
    const doc = await toDocument();
    if (doc === undefined || object === '') return;
    const scope = sandboxId === undefined ? await owning.resolve() : undefined;
    if (sandboxId === undefined && scope === undefined) return;
    const r = await attempt.run({
      body: { connectorId, document: doc as never, object, limit: 10, ...(sandboxId !== undefined ? { connectionId: sandboxId }
        : { connection: { name: `${connector.data?.name ?? 'Connector'} (sandbox)`, owningScopeId: scope! } }) },
    }, { timeoutMs: 120_000 });
    if (r.ok && sandboxId === undefined) set({ connection: r.data.connection.id });
  };
  const publishIt = async () => {
    const doc = await toDocument();
    if (doc === undefined || sandboxId === undefined) return;
    const r = await publish.run({ body: { connectorId, connectionId: sandboxId, document: doc as never } });
    if (r.ok) {
      say(`Version ${r.data.manifest.version} published: its tests are running`);
      router.push(hrefWith('/connect/connections/', { connection: r.data.connection.id, tab: 'tests', run: r.data.conformanceRunId }) as never);
    }
  };
  const saveVersion = async () => {
    const doc = await toDocument();
    if (doc === undefined) return;
    const r = await save.run({ params: { connectorId }, body: { document: doc as never, ...(latest !== undefined ? { parentVersionId: latest.id } : {}) } });
    if (r.ok) say(`Saved as version ${r.data.version}`);
  };
  const tried = attempt.data;
  const own = connector.data?.organisationId === workspace.session.organisationId;
  const error = validate.error ?? publish.error ?? save.error;

  return (
    <Page title={connector.data?.name ?? 'Connector'} width="full" crumbs={[{ label: 'Connect' }, { label: 'Connector builder', href: '/connect/builder/' }]}
      meta={latest !== undefined ? <span className={styles.row}><span>Latest version {latest.version}</span><Time value={latest.createdAt} /></span> : <span>No version yet</span>}
      actions={<>
        <Button icon="upload" onClick={() => setImporting(true)}>Start from a description</Button>
        <Button pending={save.pending} blocked={save.blocked} disabled={yaml === undefined} onClick={() => void saveVersion()}>Save as a version</Button>
        <Button variant="primary" pending={publish.pending} blocked={publish.blocked ?? (sandboxId === undefined ? 'Try it once first: that makes its sandbox connection' : undefined)}
          disabled={yaml === undefined} onClick={() => void publishIt()}>Publish</Button>
      </>}>
      {connector.data !== undefined && !own ? <Banner tone="warn">Only your organisation's own connectors are edited here.</Banner> : null}
      {notes.length > 0 ? <Banner tone="info" title="Carried over with notes">{notes.join('; ')}</Banner> : null}
      <div className={styles.split}>
        <Section title="Manifest" description="The connector as YAML: transport, sign-in, objects, their records, fields, paging, filtering and errors.">
          {yaml === undefined ? <Loading label="Opening the manifest" /> : (
            <TextArea label="Manifest (YAML)" hideLabel rows={28} spellCheck={false} value={yaml} className={styles.code} onChange={(e) => setYaml(e.target.value)} />
          )}
          <Toolbar end={<Button pending={validate.pending} onClick={() => void check()}>Check</Button>}>
            <SelectField label="Step" value={step} onChange={(e) => setStep(e.target.value as Step | '')} placeholder="The whole manifest"
              options={(Object.keys(STEP) as Step[]).map((s) => ({ value: s, label: STEP[s] }))} />
          </Toolbar>
          {issues.length > 0 ? <Banner tone="warn" title={plural(issues.length, 'problem')}><Issues issues={issues} /></Banner> : null}
          {error !== undefined ? <ErrorMessage error={error} /> : null}
        </Section>
        <div className={styles.stack} data-grow-host="">
          <Section title="Try it" description="Saves a draft version, moves the sandbox to it and reads one object. The rows are shown to you and kept nowhere.">
            <div className={styles.form}>
              <SelectField label="Sandbox connection" value={sandboxId ?? ''} onChange={(e) => set({ connection: e.target.value })}
                placeholder={sandboxes.length === 0 ? 'Made on the first try' : undefined} options={sandboxes.map((c) => ({ value: c.id, label: `${c.name} (${c.status})` }))} />
              {sandboxId === undefined ? owning.field : null}
              <SelectField label="Object" value={object} onChange={(e) => setObject(e.target.value)} placeholder={objects.length === 0 ? 'Check the manifest to list its objects' : 'Choose an object'}
                options={objects.map((o) => ({ value: o, label: o }))} />
              <FormActions><Button variant="primary" icon="play" pending={attempt.pending || owning.pending} blocked={attempt.blocked}
                disabled={object === '' || yaml === undefined || (sandboxId === undefined && !owning.ready)} onClick={() => void tryIt()}>Try it</Button></FormActions>
            </div>
            {attempt.error !== undefined ? <ErrorMessage error={attempt.error} /> : null}
            {tried !== undefined ? (
              tried.outcome === 'refused' ? (
                <Banner tone="warn" title="The system refused the read">{tried.failure?.meaning ?? tried.failure?.code ?? 'It gave no reason.'}</Banner>
              ) : (
                <>
                  <p className={styles.muted}>Draft {tried.manifest.version}: {plural(tried.rows.length, 'row')}{tried.stats !== null ? ` from ${plural(tried.stats.pages, 'page')}, ${tried.stats.typeMismatches} type mismatches, ${tried.stats.retries} retries` : ''}.</p>
                  <Rows rows={tried.rows} label={`Rows of ${object}`} />
                </>
              )
            ) : null}
          </Section>
          {sandboxId !== undefined ? (
            <>
              <Section title="Sandbox credentials"><SandboxSecrets connectionId={sandboxId} fields={authFields}
                strategy={String((parsed?.['auth'] as { strategy?: unknown } | undefined)?.strategy ?? 'none')}
                provider={String((parsed?.['identity'] as { provider?: unknown } | undefined)?.provider ?? 'the provider')} /></Section>
              <InferPanel connectionId={sandboxId} />
              <p className={styles.muted}><Link href={connectionHref(sandboxId)}>Open the sandbox connection</Link></p>
            </>
          ) : null}
          <Section title="Versions">
            <QueryView query={versions} what="Versions" isEmpty={(d) => d.versions.length === 0} empty={<EmptyNote>None yet.</EmptyNote>}>
              {(d) => (
                <DataTable label="Versions" rows={d.versions} rowKey={(v) => v.id} dense columns={[
                  { id: 'version', header: 'Version', primary: true, cell: (v) => v.version },
                  { id: 'route', header: 'Made', width: 'sm', cell: (v) => ROUTE[v.sourceRoute] },
                  { id: 'used', header: 'First used', width: 'sm', cell: (v) => (v.firstUsedAt === null ? 'Not yet' : <Time value={v.firstUsedAt} />) },
                  { id: 'at', header: 'Saved', width: 'sm', cell: (v) => <Time value={v.createdAt} /> },
                ]} />
              )}
            </QueryView>
          </Section>
        </div>
      </div>
      {importing ? <ImportDialog open onClose={() => setImporting(false)} onImported={(doc, n) => {
        setNotes(n);
        setParsed(doc);
        void api.call('convertDraft', { body: { to: 'yaml', document: doc as never } }).then((r) => setYaml(r.yaml ?? JSON.stringify(doc, null, 2)), () => setYaml(JSON.stringify(doc, null, 2)));
      }} /> : null}
    </Page>
  );
}

// ----------------------------------------------------------------------------- the list

function ConnectorList() {
  const [params, set] = useParams();
  const workspace = useWorkspace();
  const list = useQuery('listConnectors', { query: { limit: 200 } });
  const connections = useQuery('listConnections', { query: { limit: 500 } });
  const blocked = useBlocked('draftConnector');
  usePageContext({ scope: { kind: 'page', page: 'connect' }, scopeLabel: 'Connector builder' });
  const own = (list.data?.connectors ?? []).filter((c) => c.kind === 'private' && c.organisationId === workspace.session.organisationId);
  const sandboxOf = (c: Connector) => (connections.data?.connections ?? []).find((x) => x.connectorId === c.id && (x.status === 'draft' || x.status === 'probing'));
  return (
    <Page title="Connector builder" description="Build a connector for a system the catalogue does not have: from its documentation, or by hand."
      crumbs={[{ label: 'Connect' }]}
      actions={<Button variant="primary" icon="plus" blocked={blocked} onClick={() => set({ new: '1' })}>New connector</Button>}>
      <QueryView query={list} what="Connectors" isEmpty={() => own.length === 0}
        empty={<Tutorial of="connect.builder" icon="edit" title="No connector of your own yet" action={<Button variant="primary" blocked={blocked} onClick={() => set({ new: '1' })}>Build one</Button>}>
          Start from an OpenAPI description, a documentation page, a WSDL, GraphQL or OData description, sample emails, or write it by hand.
        </Tutorial>}>
        {() => (
          <DataTable label="Your connectors" rows={own} rowKey={(c) => c.id} rowHref={(c) => (c.sourceRoute === 'ai' && sandboxOf(c) !== undefined
            ? hrefWith('/connect/builder/', { build: sandboxOf(c)!.id }) : hrefWith('/connect/builder/', { edit: c.id }))} columns={[
            { id: 'name', header: 'Connector', primary: true, sortValue: (c) => c.name, cell: (c) => c.name },
            { id: 'provider', header: 'System', width: 'md', cell: (c) => c.provider },
            { id: 'route', header: 'Made', width: 'md', cell: (c) => ROUTE[c.sourceRoute] },
            { id: 'state', header: 'State', width: 'md', cell: (c) => (c.currentManifestId === null ? <Badge>Draft</Badge> : c.status === 'active' ? <Badge tone="ok">Published</Badge> : <Badge>{c.status}</Badge>) },
            { id: 'building', header: 'Building', width: 'md', cell: (c) => (sandboxOf(c) === undefined ? '—' : <Link href={hrefWith('/connect/builder/', { edit: c.id, connection: sandboxOf(c)!.id })}>Sandbox {sandboxOf(c)!.status}</Link>) },
            { id: 'at', header: 'Created', width: 'sm', sortValue: (c) => c.createdAt, cell: (c) => <Time value={c.createdAt} /> },
          ]} />
        )}
      </QueryView>
      {params.get('new') !== null ? <NewConnectorDialog open onClose={() => set({ new: undefined })} /> : null}
    </Page>
  );
}

export function Builder() {
  const [params] = useParams();
  const build = params.get('build');
  const edit = params.get('edit');
  if (build !== null) return <BuildPage key={build} connectionId={build} />;
  if (edit !== null) return <Editor key={edit} connectorId={edit} />;
  return <ConnectorList />;
}
