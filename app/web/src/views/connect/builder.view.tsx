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
import { useEffect, useState, type FormEvent } from 'react';
import type { Input, Output } from '../../api/client.api.ts';
import { Badge } from '../../components/badge.component.tsx';
import { Banner } from '../../components/banner.component.tsx';
import { Button, LinkButton } from '../../components/button.component.tsx';
import { Dialog } from '../../components/dialog.component.tsx';
import { FormActions, RadioGroup, SelectField, TextArea, TextField } from '../../components/field.component.tsx';
import { Page, Panel, Section, Toolbar } from '../../components/page.component.tsx';
import { QueryView } from '../../components/query.component.tsx';
import { EmptyNote, ErrorMessage, Loading } from '../../components/states.component.tsx';
import { DataTable } from '../../components/table.component.tsx';
import { Time } from '../../components/time.component.tsx';
import { useToast } from '../../components/toast.component.tsx';
import { isActive, useJobFor } from '../../shell/jobs.shell.tsx';
import { useBlocked, useData, useMutation, useQuery } from '../../data/query.data.ts';
import { useParams } from '../../hooks/params.hook.ts';
import { connectionHref } from '../../navigation/links.navigation.ts';
import { usePageContext, useWorkspace } from '../../shell/context.shell.tsx';
import { plural } from '../../utils/format.util.ts';
import { hrefWith } from '../../utils/href.util.ts';
import { useOwningScope } from './owningScope.view.tsx';
import { NewConnectorDialog } from './newConnector.view.tsx';
import { Rows, SandboxSecrets } from './buildParts.view.tsx';
import { RecordingDialog, sayBrowserFailure } from './recording.view.tsx';
import styles from './connect.view.module.css';
import { Tutorial } from '../tutorial.view.tsx';

type Connector = Output<'listConnectors'>['connectors'][number];
type Issue = Output<'validateDraft'>['issues'][number];
type Step = NonNullable<Input<'validateDraft'>['body']['step']>;
type Doc = Record<string, unknown>;

const STEP: Record<Step, string> = {
  transport: 'Transport', auth: 'Sign-in', objects: 'Objects', records: 'Records', fields: 'Fields', paging: 'Paging', pushdown: 'Filtering at the source', errors: 'Errors',
};
const ROUTE: Record<Connector['sourceRoute'], string> = { ai: 'From documentation', visual: 'By hand', catalogue: 'Catalogue', silo: 'Silo' };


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

/**
 * What the test connection holds: reading a sample of each object takes time, so it is asked for and done in the background
 * (4 Dec 2026), the page saying so while it works; what it found is read from the probe once it is done.
 */
function InferPanel({ connectionId }: { connectionId: string }) {
  const say = useToast();
  const infer = useMutation('startConnectionInference', { invalidates: ['listMyBackgroundJobs'] });
  const job = useJobFor('schema_inference', 'connectionId', connectionId);
  const working = job !== undefined && isActive(job);
  const probeRunId = job?.status === 'succeeded' && typeof job.result?.['probeRunId'] === 'string' ? job.result['probeRunId'] : undefined;
  const read = useQuery('readConnectionInference', probeRunId === undefined ? null : { params: { probeRunId } }, { staleMs: 10 * 60_000 });
  const out = read.data?.schema === null || read.data === undefined ? undefined : { schema: read.data.schema, failures: read.data.failures };
  return (
    <Section title="What the test connection holds" description="Silo reads a sample of each object and works out its fields, identifier, paging and relationships, to help you write them.">
      <Toolbar end={<Button icon="search" pending={infer.pending || working} blocked={infer.blocked}
        onClick={() => void infer.run({ params: { connectionId }, body: {} }).then((r) => r.ok && say('Reading a sample of each object: Silo tells you when it is done'))}>Work it out</Button>} />
      {working ? <p className={styles.muted} role="status">Reading a sample of each object. You can leave this page: Silo carries on, and tells you when it is done.</p> : null}
      {job?.status === 'failed' || job?.status === 'interrupted' ? <p className={styles.muted} role="status">It could not be worked out: {job.failureMessage ?? 'something went wrong'}.</p> : null}
      {infer.error !== undefined ? <ErrorMessage error={infer.error} /> : null}
      {read.error !== undefined ? <ErrorMessage error={read.error} /> : null}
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
  const owning = useOwningScope({ label: 'Team that owns its test connection' });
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
  const [recording, setRecording] = useState(false);
  const [poolId, setPoolId] = useState('');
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
  // A connector reached through the Silo Agent (a browser connector, D327) tries its reads through one of the organisation's pools.
  const viaAgent = (parsed?.['transport'] as { viaAgent?: unknown } | undefined)?.viaAgent === true;
  const pools = useQuery('listAgentPools', viaAgent && sandboxId === undefined ? {} : null);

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
        : { connection: { name: `${connector.data?.name ?? 'Connector'} (test)`, owningScopeId: scope!, ...(viaAgent && poolId !== '' ? { agentPoolId: poolId } : {}) } }) },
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
    <Page title={connector.data?.name ?? 'Connector'} width="full" crumbs={[{ label: 'Connections' }, { label: 'Connector builder', href: '/connect/builder/' }]}
      meta={latest !== undefined ? <span className={styles.row}><span>Latest version {latest.version}</span><Time value={latest.createdAt} /></span> : <span>No version yet</span>}
      actions={<>
        <Button icon="upload" onClick={() => setImporting(true)}>Start from a description</Button>
        <Button icon="upload" disabled={yaml === undefined} onClick={() => setRecording(true)}>Start from a recording</Button>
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
          <Section title="Try it" description="Saves a draft version, moves the test connection to it and reads one object. The rows are shown to you and kept nowhere.">
            <div className={styles.form}>
              <SelectField label="Test connection" value={sandboxId ?? ''} onChange={(e) => set({ connection: e.target.value })}
                placeholder={sandboxes.length === 0 ? 'Made on the first try' : undefined} options={sandboxes.map((c) => ({ value: c.id, label: `${c.name} (${c.status})` }))} />
              {sandboxId === undefined ? owning.field : null}
              {sandboxId === undefined && viaAgent ? (
                <SelectField label="Silo Agent" value={poolId} onChange={(e) => setPoolId(e.target.value)} required
                  placeholder={(pools.data?.pools.length ?? 0) === 0 ? 'No agent yet: set one up in Agents' : 'The agent that reaches it'}
                  options={(pools.data?.pools ?? []).map((p) => ({ value: p.id, label: p.name }))} />
              ) : null}
              <SelectField label="Object" value={object} onChange={(e) => setObject(e.target.value)} placeholder={objects.length === 0 ? 'Check the manifest to list its objects' : 'Choose an object'}
                options={objects.map((o) => ({ value: o, label: o }))} />
              <FormActions><Button variant="primary" icon="play" pending={attempt.pending || owning.pending} blocked={attempt.blocked}
                disabled={object === '' || yaml === undefined || (sandboxId === undefined && (!owning.ready || (viaAgent && poolId === '')))} onClick={() => void tryIt()}>Try it</Button></FormActions>
            </div>
            {attempt.error !== undefined ? <ErrorMessage error={attempt.error} /> : null}
            {tried !== undefined ? (
              tried.outcome === 'refused' ? (
                <Banner tone="warn" title="The system refused the read">{tried.failure?.browser !== undefined ? sayBrowserFailure(tried.failure.browser)
                  : tried.failure?.meaning ?? tried.failure?.code ?? 'It gave no reason.'}</Banner>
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
              <Section title="Test connection's credentials"><SandboxSecrets connectionId={sandboxId} fields={authFields}
                strategy={String((parsed?.['auth'] as { strategy?: unknown } | undefined)?.strategy ?? 'none')}
                provider={String((parsed?.['identity'] as { provider?: unknown } | undefined)?.provider ?? 'the provider')} /></Section>
              <InferPanel connectionId={sandboxId} />
              <p className={styles.muted}><Link href={connectionHref(sandboxId)}>Open the test connection</Link></p>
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
      {recording ? <RecordingDialog open onClose={() => setRecording(false)} document={parsed} onDone={(doc) => {
        setParsed(doc);
        setNotes(['From the recording: check its steps, then try it']);
        void api.call('convertDraft', { body: { to: 'yaml', document: doc as never } }).then((r) => setYaml(r.yaml ?? JSON.stringify(doc, null, 2)), () => setYaml(JSON.stringify(doc, null, 2)));
      }} /> : null}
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
    <Page title="Connector code" description="For developers: write and fix connectors as code, try them against a test connection, and publish their versions. To connect a system, use Connections, where Silo writes its connector for you."
      crumbs={[{ label: 'Connections' }]}
      actions={<Button variant="primary" icon="plus" blocked={blocked} onClick={() => set({ new: '1' })}>New connector</Button>}>
      <QueryView query={list} what="Connectors" isEmpty={() => own.length === 0}
        empty={<Tutorial of="connect.builder" icon="edit" title="No connector of your own yet" action={<Button variant="primary" blocked={blocked} onClick={() => set({ new: '1' })}>Write one</Button>}>
          Connectors Silo writes when you connect a system appear here too, to fix in code when they need it.
        </Tutorial>}>
        {() => (
          <DataTable label="Your connectors" rows={own} rowKey={(c) => c.id} rowHref={(c) => hrefWith('/connect/builder/', { edit: c.id })} columns={[
            { id: 'name', header: 'Connector', primary: true, sortValue: (c) => c.name, cell: (c) => c.name },
            { id: 'provider', header: 'System', width: 'md', cell: (c) => c.provider },
            { id: 'route', header: 'Made', width: 'md', cell: (c) => ROUTE[c.sourceRoute] },
            { id: 'state', header: 'State', width: 'md', cell: (c) => (c.currentManifestId === null ? <Badge>Draft</Badge> : c.status === 'active' ? <Badge tone="ok">Published</Badge> : <Badge>{c.status}</Badge>) },
            { id: 'building', header: 'Building', width: 'md', cell: (c) => (sandboxOf(c) === undefined ? '—' : <Link href={hrefWith('/connect/builder/', { edit: c.id, connection: sandboxOf(c)!.id })}>Sandbox {sandboxOf(c)!.status}</Link>) },
            { id: 'at', header: 'Created', width: 'sm', sortValue: (c) => c.createdAt, cell: (c) => <Time value={c.createdAt} /> },
          ]} />
        )}
      </QueryView>
      {params.get('new') !== null ? <NewConnectorDialog open onClose={() => set({ new: undefined })} codeOnly byHand={(id) => set({ new: undefined, edit: id }, { push: true })} /> : null}
    </Page>
  );
}

/** A build's old address: its steps are on its connection's own page now (D372). */
function ToConnection({ connectionId }: { connectionId: string }) {
  const router = useRouter();
  useEffect(() => {
    router.replace(hrefWith('/connect/connections/', { connection: connectionId }) as never);
  }, [router, connectionId]);
  return <Loading label="Opening its connection" />;
}

export function Builder() {
  const [params] = useParams();
  const build = params.get('build');
  const edit = params.get('edit');
  if (build !== null) return <ToConnection key={build} connectionId={build} />;
  if (edit !== null) return <Editor key={edit} connectorId={edit} />;
  return <ConnectorList />;
}
