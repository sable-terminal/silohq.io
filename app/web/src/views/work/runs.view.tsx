'use client';

// Your work (8 Dec 2026; docs/siloWorkProgramme.doc.md J3): each run of a skill. A run's page shows every value of every
// item with where it came from; what is flagged is marked, says why, and is settled by the person (a value set, a record
// chosen, a difference accepted, an item left out), never waved through where it blocks; once nothing is open the
// deliverables are produced into Files. ?run= opens one.

import { useRouter } from 'next/navigation';
import { useMemo, useState } from 'react';
import { Badge } from '../../components/badge.component.tsx';
import { Banner } from '../../components/banner.component.tsx';
import { Button, LinkButton } from '../../components/button.component.tsx';
import { Dialog } from '../../components/dialog.component.tsx';
import { FileField, FormActions, SelectField, TextField } from '../../components/field.component.tsx';
import { Page, Section } from '../../components/page.component.tsx';
import { QueryView } from '../../components/query.component.tsx';
import { Spinner } from '../../components/spinner.component.tsx';
import { EmptyState, ErrorMessage } from '../../components/states.component.tsx';
import { DataTable } from '../../components/table.component.tsx';
import { Time } from '../../components/time.component.tsx';
import { useToast } from '../../components/toast.component.tsx';
import { useMutation, useQuery } from '../../data/query.data.ts';
import { useParams } from '../../hooks/params.hook.ts';
import { stageWords } from '../../shell/jobs.shell.tsx';
import { hrefWith } from '../../utils/href.util.ts';
import { useDownload } from '../files/fileDetail.view.tsx';
import { base64Of, provenanceWords, runLabel, type SkillDef } from './kit.view.ts';
import styles from './work.view.module.css';

export const runHref = (runId: string) => hrefWith('/work/runs/', { run: runId });

const STATE: Record<string, { label: string; tone: 'ok' | 'warn' | 'neutral' | 'info' | 'danger' }> = {
  queued: { label: 'Waiting to start', tone: 'neutral' }, working: { label: 'Working', tone: 'info' }, review: { label: 'For your review', tone: 'warn' },
  produced: { label: 'Produced', tone: 'ok' }, failed: { label: 'Could not finish', tone: 'danger' }, cancelled: { label: 'Cancelled', tone: 'neutral' },
};

export function Runs() {
  const [params] = useParams();
  const runId = params.get('run');
  return runId === null ? <YourWork /> : <RunPage key={runId} runId={runId} />;
}

function YourWork() {
  const runs = useQuery('listWorkRuns', { query: {} }, { refreshMs: 10_000 });
  const skills = useQuery('listSkills', { query: {} });
  const [choosing, setChoosing] = useState(false);
  const [chosen, setChosen] = useState<string | undefined>();
  const usable = (skills.data?.skills ?? []).filter((s) => s.approvedVersion !== null);
  const skill = usable.find((s) => s.id === chosen);
  const version = useQuery('getSkillVersion', skill === undefined ? null : { params: { skillId: skill.id, version: skill.approvedVersion! } });
  const rows = runs.data?.runs ?? [];
  return (
    <Page title="Your work" description="Work you do with Silo. Each run finds every value from where its skill says, flags what it cannot settle, and produces the deliverables once you have."
      actions={<Button variant="primary" icon="play" onClick={() => setChoosing(true)}>Start work</Button>}>
      <QueryView query={runs} what="Your work" isEmpty={() => rows.length === 0}
        empty={<EmptyState icon="work" title="No work yet" action={<Button variant="primary" icon="play" onClick={() => setChoosing(true)}>Start work</Button>}>
          Start from one of your organisation&apos;s skills, or describe a new piece of work under Skills and Silo writes it.
        </EmptyState>}>
        {() => (
          <DataTable label="Your work" rows={rows} rowKey={(r) => r.id} rowHref={(r) => runHref(r.id)} columns={[
            // UI polish, 8 Dec 2026: runs of one skill told apart by what each was given ("Unit 7 · Build 2").
            { id: 'skill', header: 'Work', primary: true, cell: (r) => (
              <span className={styles.twoLine}>
                <span>{r.skillName}</span>
                <span className={styles.muted}>{[runLabel(r), `version ${r.skillVersion}`].filter(Boolean).join(' · ')}</span>
              </span>
            ) },
            { id: 'state', header: 'State', cell: (r) => <Badge tone={STATE[r.state]!.tone}>{r.state === 'working' && r.stage !== null ? stageWords(r.stage) ?? 'Working' : STATE[r.state]!.label}</Badge> },
            { id: 'items', header: 'Items', cell: (r) => (r.counts === null ? '—' : (
              <span className={styles.tally}>
                <span>{r.counts.items} items</span>
                <span data-tone="ok">{r.counts.ok} clear</span>
                {r.counts.flagged > 0 ? <span data-tone="warn">{r.counts.flagged} flagged</span> : null}
                {r.counts.open > 0 ? <span data-tone="danger">{r.counts.open} open</span> : null}
              </span>
            )) },
            { id: 'when', header: 'Started', width: 'sm', sortValue: (r) => r.createdAt, cell: (r) => <Time value={r.createdAt} /> },
          ]} />
        )}
      </QueryView>
      {choosing && skill === undefined ? (
        <Dialog open onClose={() => setChoosing(false)} title="Start work" size="md" description="Choose how the work is done: one of your organisation's approved skills.">
          <div className={styles.form}>
            <SelectField label="Skill" value={chosen ?? ''} placeholder={usable.length === 0 ? 'No skill is approved yet' : 'Choose a skill'} onChange={(e) => setChosen(e.target.value || undefined)}
              options={usable.map((s) => ({ value: s.id, label: s.name }))} hint={usable.length === 0 ? 'Write one under Skills: describe the work and Silo writes it.' : undefined} />
            <FormActions><Button onClick={() => setChoosing(false)}>Cancel</Button></FormActions>
          </div>
        </Dialog>
      ) : null}
      {choosing && skill !== undefined && version.data !== undefined ? (
        <StartWork skillId={skill.id} version={version.data.version} def={version.data.definition as unknown as SkillDef} sample={undefined}
          onClose={() => { setChoosing(false); setChosen(undefined); }} />
      ) : null}
    </Page>
  );
}

/** What a run of a skill starts from: each input the skill names, a file attached or a value entered. */
export function StartWork({ skillId, version, def, sample, onClose }: { skillId: string; version: number; def: SkillDef; sample: File | undefined; onClose: () => void }) {
  const router = useRouter();
  const start = useMutation('startWorkRun', { invalidates: ['listWorkRuns'] });
  const firstTable = def.inputs.find((i) => i.kind === 'table')?.key;
  const [files, setFiles] = useState<Record<string, File | undefined>>(firstTable !== undefined && sample !== undefined ? { [firstTable]: sample } : {});
  const [values, setValues] = useState<Record<string, string>>({});
  // Skills composed: a table input may be a piece of work the person finished with another skill.
  const [fromRun, setFromRun] = useState<Record<string, string>>({});
  const finished = (useQuery('listWorkRuns', { query: {} }).data?.runs ?? []).filter((r) => r.state === 'produced' && r.skillId !== skillId);
  const missing = def.inputs.filter((i) => i.required && (i.kind === 'value' ? (values[i.key] ?? '').trim() === '' : files[i.key] === undefined && (fromRun[i.key] ?? '') === ''));
  return (
    <Dialog open onClose={onClose} title="Start the work" size="md" busy={start.pending} description="Silo reads what you give it as you, finds every value it needs, and shows you what it found and what it could not settle.">
      <form className={styles.form} onSubmit={async (e) => {
        e.preventDefault();
        const inputs: Record<string, { upload: { name: string; contentBase64: string } } | { value: string | number | boolean | null } | { fromRun: string }> = {};
        for (const i of def.inputs) {
          if (i.kind === 'value') {
            const raw = (values[i.key] ?? '').trim();
            if (raw !== '') inputs[i.key] = { value: i.type === 'number' ? Number(raw) : i.type === 'boolean' ? raw === 'yes' : raw };
          } else if ((fromRun[i.key] ?? '') !== '') {
            inputs[i.key] = { fromRun: fromRun[i.key]! };
          } else if (files[i.key] !== undefined) {
            inputs[i.key] = { upload: { name: files[i.key]!.name, contentBase64: await base64Of(files[i.key]!) } };
          }
        }
        const r = await start.run({ body: { skillId, version, inputs } });
        if (r.ok) router.push(runHref(r.data.id) as never);
      }}>
        {def.inputs.map((i) => (i.kind === 'value' ? (
          i.options !== undefined && i.options.length > 0
            ? <SelectField key={i.key} label={i.label} required={i.required} value={values[i.key] ?? ''} placeholder="Choose" onChange={(e) => setValues({ ...values, [i.key]: e.target.value })} options={i.options.map((o) => ({ value: o, label: o }))} />
            : <TextField key={i.key} label={i.label} required={i.required} type={i.type === 'number' ? 'number' : i.type === 'date' ? 'date' : 'text'} value={values[i.key] ?? ''} onChange={(e) => setValues({ ...values, [i.key]: e.target.value })} />
        ) : (
          <div key={i.key} className={styles.stackTight}>
            <FileField label={i.label} required={i.required && files[i.key] === undefined && (fromRun[i.key] ?? '') === ''} accept={i.kind === 'table' ? '.xlsx,.csv,.tsv' : undefined} onFiles={(f) => setFiles({ ...files, [i.key]: f[0] })}
              hint={files[i.key] !== undefined ? `Attached: ${files[i.key]!.name}` : i.kind === 'table' ? `A spreadsheet with ${i.columns.map((c) => `"${c.header}"`).join(', ')}` : undefined} />
            {i.kind === 'table' && finished.length > 0 ? (
              <SelectField label={`Or use work you finished, for ${i.label}`} value={fromRun[i.key] ?? ''} placeholder="Not this time" onChange={(e) => setFromRun({ ...fromRun, [i.key]: e.target.value })}
                hint="Its items, each value by the name it had there; what was left out stays out."
                options={[{ value: '', label: 'Not this time' }, ...finished.map((r) => ({ value: r.id, label: `${r.skillName}, ${new Date(r.createdAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}${r.counts === null ? '' : ` (${r.counts.items} items)`}` }))]} />
            ) : null}
          </div>
        )))}
        {start.error !== undefined ? <ErrorMessage error={start.error} /> : null}
        <FormActions>
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" icon="play" pending={start.pending} disabled={missing.length > 0}>Start</Button>
        </FormActions>
      </form>
    </Dialog>
  );
}

const PUBLISHED: Record<string, string> = {
  previewed: 'Proposed', awaiting_approval: 'Waiting for approval', approved: 'Approved', canary: 'Trying a sample', executing: 'Being written',
  completed: 'Written', completed_with_divergence: 'Written, some differ', partially_failed: 'Partly written', failed: 'Failed', refused: 'Refused',
  rejected: 'Rejected', expired: 'Expired',
};
const REFUSED: Record<string, string> = {
  policy_gate: 'you may not write through this system', 'workspace.publish_type_gone': 'its Action type is no longer confirmed',
  'workspace.publish_no_record': 'the record it changes was not found', resolve: 'the record could not be found in the system',
};

type Flag = { code: string; message: string; severity: 'block' | 'review'; decided?: { decision: string; note: string | null } };
type Found = { value: string | number | boolean | null; source: { kind: string; [k: string]: unknown }; flags: Flag[] };
type Choice = { lookup: string; label: string; candidates: { id: string; values: Record<string, string | number | boolean | null> }[] };
type Item = { index: number; row: number; label: string; values: Record<string, Found>; flags: Flag[]; excluded: boolean; choices?: Choice[] };
type Evidence = { items: Item[]; flags: Flag[]; counts: { items: number; ok: number; flagged: number; open: number } };
type Pending = { item: number; field: string | null; decision: 'confirm' | 'set' | 'exclude' | 'choose'; value?: string | number | boolean | null; note?: string };

const open = (f: Flag) => f.decided === undefined;
const shown = (v: Found['value']) => (v === null ? '—' : typeof v === 'boolean' ? (v ? 'Yes' : 'No') : String(v));

function RunPage({ runId }: { runId: string }) {
  const say = useToast();
  const read = useQuery('getWorkRun', { params: { runId } });
  const busy = read.data !== undefined && (read.data.run.state === 'queued' || read.data.run.state === 'working');
  useQuery('getWorkRun', busy ? { params: { runId } } : null, { refreshMs: 1_500 });
  const run = read.data?.run;
  const version = useQuery('getSkillVersion', run === undefined ? null : { params: { skillId: run.skillId, version: run.skillVersion } });
  const def = version.data?.definition as unknown as SkillDef | undefined;
  const evidence = (read.data?.evidence as { evidence?: Evidence } | null)?.evidence;
  const decide = useMutation('decideWorkRun', { invalidates: ['getWorkRun', 'listWorkRuns'] });
  const produce = useMutation('produceWorkRun', { invalidates: ['getWorkRun', 'listWorkRuns'] });
  const publish = useMutation('publishWorkRun', { invalidates: ['getWorkRun', 'listWorkRuns'] });
  const { download, pending: downloading } = useDownload();
  const [pending, setPending] = useState<Pending[]>([]);
  const [focus, setFocus] = useState<{ item: number; field: string | null } | undefined>();
  const [entered, setEntered] = useState<Record<string, string>>({});
  const [keeping, setKeeping] = useState(false);
  const fields = def?.fields ?? [];
  const asked = (def?.deliverables ?? []).flatMap((d) => (d.values ?? []).filter((v) => v.from.kind === 'person').map((v) => ({ key: v.key, label: v.from.label ?? v.key })));

  if (run === undefined) return <Page title="Work" crumbs={[{ label: 'Work' }, { label: 'Your work', href: '/work/runs/' }]}><QueryView query={read} what="The work">{() => null}</QueryView></Page>;
  const queue = (p: Pending) => setPending((all) => [...all.filter((x) => !(x.item === p.item && x.field === p.field)), p]);
  const testing = run.purpose === 'test';
  const settles = run.state === 'review' && !testing;
  return (
    <Page title={run.skillName} documentTitle={run.skillName} width="full" crumbs={[{ label: 'Work' }, { label: 'Your work', href: '/work/runs/' }]}
      meta={<span className={styles.row}><Badge tone={STATE[run.state]!.tone}>{STATE[run.state]!.label}</Badge><span className={styles.muted}>{runLabel(run) !== undefined ? `${runLabel(run)} · ` : ''}Version {run.skillVersion} · started <Time value={run.createdAt} /></span></span>}
      actions={!testing && (run.state === 'review' || run.state === 'produced') ? <Button icon="check" onClick={() => setKeeping(true)}>Keep as a test case</Button> : undefined}>
      {testing ? (
        <Banner tone="info" title={`A test of version ${run.skillVersion}`} action={<LinkButton size="sm" href={hrefWith('/work/skills/', { skill: run.skillId, tab: 'tests' })}>The skill's test cases</LinkButton>}>
          Version {run.skillVersion} run on one of the skill's test cases and compared with its known answers. It is never settled or produced.
        </Banner>
      ) : null}
      {keeping ? <KeepAsTest runId={run.id} skillName={run.skillName} onClose={() => setKeeping(false)} /> : null}
      {busy ? <Banner tone="info" title="Silo is doing the work"><span className={styles.row} role="status"><Spinner /> {stageWords(run.stage) ?? 'Working'}</span></Banner> : null}
      {run.state === 'failed' ? <Banner tone="warn" title="It could not finish">{run.failureMessage ?? 'Try again.'}</Banner> : null}
      {evidence !== undefined ? (
        <>
          <div className={styles.counts} role="group" aria-label="What it found">
            <span><strong className={styles.figure}>{evidence.counts.items}</strong> items</span>
            <span data-tone="ok"><strong className={styles.figure}>{evidence.counts.ok}</strong> clear</span>
            <span data-tone={evidence.counts.flagged > 0 ? 'warn' : undefined}><strong className={styles.figure}>{evidence.counts.flagged}</strong> flagged</span>
            <span data-tone={evidence.counts.open > 0 ? 'danger' : undefined}><strong className={styles.figure}>{evidence.counts.open}</strong> still open</span>
            {/* UI polish, 8 Dec 2026: what each mark in the table means, beside the figures. */}
            <span className={styles.legend} aria-hidden="true">
              <span data-mark="block">Blocks the work</span>
              <span data-mark="review">For review</span>
              <span data-mark="decided">Decided</span>
              <span data-mark="queued">Your decision, to apply</span>
            </span>
          </div>
          {evidence.flags.length > 0 ? (
            <Section title="About the work as a whole">
              <ul className={styles.plainList}>{evidence.flags.map((f, i) => (
                <li key={i} className={styles.row}>{f.message} {open(f) ? (settles ? <Button size="sm" onClick={() => queue({ item: -1, field: String(i), decision: 'confirm' })}>Accept</Button> : null) : <Badge tone="ok">Accepted</Badge>}</li>
              ))}</ul>
            </Section>
          ) : null}
          <div className={styles.evidenceWrap}>
            <table className={styles.evidence}>
              <caption className="visually-hidden">Every value of every item, with what is flagged</caption>
              <thead><tr><th scope="col">Item</th>{fields.map((f) => <th key={f.key} scope="col">{f.label}</th>)}<th scope="col">Checks</th></tr></thead>
              <tbody>{evidence.items.map((it) => (
                <tr key={it.index} className={it.excluded ? styles.excluded : undefined}>
                  <th scope="row" data-state={!it.excluded && (it.flags.some(open) || Object.values(it.values).some((v) => v.flags.some(open))) ? 'open' : undefined}>
                    <button type="button" className={styles.cell} onClick={() => setFocus({ item: it.index, field: null })}>{it.label}{it.excluded ? <span className={styles.muted}> (left out)</span> : null}</button>
                  </th>
                  {fields.map((f) => {
                    const v = it.values[f.key];
                    const flags = v?.flags ?? [];
                    const blocking = flags.some((x) => open(x) && x.severity === 'block');
                    const reviewing = flags.some((x) => open(x) && x.severity === 'review');
                    const queued = pending.some((p) => p.item === it.index && p.field === f.key);
                    return (
                      <td key={f.key} data-state={queued ? 'queued' : it.excluded ? undefined : blocking ? 'block' : reviewing ? 'review' : flags.length > 0 ? 'decided' : undefined}>
                        <button type="button" className={styles.cell} onClick={() => setFocus({ item: it.index, field: f.key })} title={v === undefined ? '' : `${provenanceWords(v.source)}${flags.length > 0 ? `\n${flags.map((x) => x.message).join('\n')}` : ''}`}>
                          {v === undefined ? '—' : shown(v.value)}
                        </button>
                      </td>
                    );
                  })}
                  <td data-state={it.flags.some(open) ? 'review' : undefined}>
                    {it.flags.length === 0 ? '—' : <button type="button" className={styles.cell} onClick={() => setFocus({ item: it.index, field: null })}>{it.flags.map((x) => x.message).join('; ')}</button>}
                  </td>
                </tr>
              ))}</tbody>
            </table>
          </div>
          {focus !== undefined ? <Decide evidence={evidence} fields={fields} focus={focus} editable={settles} onQueue={queue} onClose={() => setFocus(undefined)} /> : null}
          {settles && pending.length > 0 ? (
            <Banner tone="info" title={`${pending.length} ${pending.length === 1 ? 'decision' : 'decisions'} to apply`}
              action={<span className={styles.row}>
                <Button size="sm" onClick={() => setPending([])}>Discard</Button>
                <Button size="sm" variant="primary" pending={decide.pending} onClick={() => void decide.run({ params: { runId }, body: { decisions: pending.map((p) => ({ ...p, ...(p.note === undefined || p.note === '' ? { note: undefined } : {}) })) as never, lockVersion: run.lockVersion } }).then((r) => {
                  if (r.ok) { setPending([]); say('Applied: Silo works it out again with your decisions'); }
                })}>Apply and work it out again</Button>
              </span>}>
              Silo works the run out again with them, so what depends on a value you set follows it.
            </Banner>
          ) : null}
          {settles ? (
            <Section title="Produce the deliverables">
              {evidence.counts.open > 0 ? <p className={styles.muted}>{evidence.counts.open} {evidence.counts.open === 1 ? 'item is' : 'items are'} still open: settle {evidence.counts.open === 1 ? 'it' : 'them'} first. Click a marked value to see why and decide.</p> : (
                <form className={styles.form} onSubmit={(e) => {
                  e.preventDefault();
                  void produce.run({ params: { runId }, body: { entered: Object.fromEntries(Object.entries(entered).filter(([, v]) => v.trim() !== '')), lockVersion: run.lockVersion } }).then((r) => r.ok && say('Produced: your deliverables are in Files'));
                }}>
                  {asked.map((a) => <TextField key={a.key} label={a.label} required value={entered[a.key] ?? ''} onChange={(e) => setEntered({ ...entered, [a.key]: e.target.value })} />)}
                  <FormActions><Button type="submit" variant="primary" icon="check" pending={produce.pending}>Produce them</Button></FormActions>
                </form>
              )}
            </Section>
          ) : null}
          {!testing && run.state === 'produced' && (def?.publish ?? []).length > 0 ? (
            <Section title="Publish to systems">
              {run.published.length === 0 ? (
                <div className={styles.stack}>
                  <ul className={styles.plainList}>{def!.publish!.map((p) => (
                    <li key={p.key}><strong>{p.label}</strong> <span className={styles.muted}>through the Action {p.actionType}, {p.per === 'work' ? 'once for the whole piece of work' : `for each of the ${evidence.items.filter((it) => !it.excluded).length} items kept`}</span></li>
                  ))}</ul>
                  <p className={styles.muted}>Each is proposed as you, and goes through its Action&rsquo;s own approvals before anything is written. You can follow and undo each one under Changes.</p>
                  <div className={styles.row}><Button variant="primary" icon="send" pending={publish.pending} blocked={publish.blocked}
                    onClick={() => void publish.run({ params: { runId }, body: { lockVersion: run.lockVersion } }).then((r) => r.ok && say(`Proposed: ${r.data.published.filter((p) => p.mutationId !== null).length} of ${r.data.published.length}`))}>Publish</Button></div>
                </div>
              ) : (
                <DataTable label="What was proposed" rows={run.published} rowKey={(p) => `${p.step}.${p.item}`} columns={[
                  { id: 'step', header: 'Step', primary: true, cell: (p) => def?.publish?.find((x) => x.key === p.step)?.label ?? p.step },
                  { id: 'item', header: 'Item', cell: (p) => (p.item < 0 ? 'The whole piece of work' : evidence.items[p.item]?.label ?? `Item ${p.item + 1}`) },
                  { id: 'state', header: 'State', cell: (p) => <Badge tone={p.mutationId === null || ['refused', 'rejected', 'failed', 'expired', 'partially_failed'].includes(p.status) ? 'danger' : p.status === 'completed' ? 'ok' : 'warn'}>{PUBLISHED[p.status] ?? p.status}</Badge> },
                  { id: 'why', header: 'Why not', cell: (p) => (p.reason === null ? '—' : REFUSED[p.reason] ?? p.reason) },
                  { id: 'open', header: <span className="visually-hidden">Open</span>, align: 'end', cell: (p) => (p.mutationId === null ? null : <LinkButton size="sm" href={hrefWith('/governance/changes/', { change: p.mutationId })}>Open the change</LinkButton>) },
                ]} />
              )}
            </Section>
          ) : null}
          {run.deliverables.length > 0 ? (
            <Section title="What it produced">
              <ul className={styles.plainList}>{run.deliverables.map((d) => (
                <li key={d.fileId} className={styles.row}><strong>{d.name}</strong><Button size="sm" icon="download" pending={downloading === d.fileId} onClick={() => void download({ id: d.fileId, size: null })}>Download</Button></li>
              ))}</ul>
            </Section>
          ) : null}
        </>
      ) : null}
      {decide.error !== undefined ? <ErrorMessage error={decide.error} /> : null}
      {produce.error !== undefined ? <ErrorMessage error={produce.error} /> : null}
      {publish.error !== undefined ? <ErrorMessage error={publish.error} /> : null}
    </Page>
  );
}

/** A settled piece of work kept as a case with known answers: every later version of the skill is run on it before approval. */
function KeepAsTest({ runId, skillName, onClose }: { runId: string; skillName: string; onClose: () => void }) {
  const say = useToast();
  const keep = useMutation('keepRunAsTest', { invalidates: ['listSkillTests'] });
  const [name, setName] = useState(`${skillName}, ${new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}`);
  return (
    <Dialog open onClose={onClose} title="Keep as a test case" size="sm">
      <form className={styles.form} onSubmit={(e) => {
        e.preventDefault();
        void keep.run({ params: { runId }, body: { name: name.trim() } }).then((r) => {
          if (r.ok) { say('Kept: every new version of the skill is tested on it before it is approved'); onClose(); }
        });
      }}>
        <p className={styles.muted}>What it started from, and the answers as you settled them, become a case every new version of this skill must answer the same way: the same values, and the same things flagged for a person. A version that answers differently is not approved.</p>
        <TextField label="Name" required value={name} onChange={(e) => setName(e.target.value)} />
        {keep.error !== undefined ? <ErrorMessage error={keep.error} /> : null}
        <FormActions><Button onClick={onClose}>Cancel</Button><Button type="submit" variant="primary" pending={keep.pending} disabled={name.trim() === ''}>Keep it</Button></FormActions>
      </form>
    </Dialog>
  );
}

/** One value or item: where it came from, why it is flagged, and the decisions open to the person. */
function Decide({ evidence, fields, focus, editable, onQueue, onClose }: {
  evidence: Evidence; fields: NonNullable<SkillDef['fields']>; focus: { item: number; field: string | null }; editable: boolean;
  onQueue: (p: Pending) => void; onClose: () => void;
}) {
  const it = evidence.items[focus.item]!;
  const field = fields.find((f) => f.key === focus.field);
  const v = focus.field === null ? undefined : it.values[focus.field];
  // The item as a whole: its own flags and every one of its values', each named by its field.
  const flags = focus.field === null
    ? [...it.flags, ...Object.entries(it.values).flatMap(([k, x]) => x.flags.map((f) => ({ ...f, message: `${fields.find((ff) => ff.key === k)?.label ?? k}: ${f.message}` })))]
    : v?.flags ?? [];
  const [value, setValue] = useState(v?.value === null || v === undefined ? '' : String(v.value));
  const [note, setNote] = useState('');
  // Several records found and none chosen: those this value (or this item) is read from, for the person to choose.
  const choices = (it.choices ?? []).filter((c) => field === undefined || (field.source.kind === 'record' && field.source['lookup'] === c.lookup));
  const [picked, setPicked] = useState<Record<string, string>>({});
  const blocks = flags.some((f) => open(f) && f.severity === 'block');
  const label = useMemo(() => (field === undefined ? it.label : `${it.label}: ${field.label}`), [field, it.label]);
  return (
    <Dialog open onClose={onClose} title={label} size="md" drawer>
      <div className={styles.stack}>
        {v !== undefined ? <p><strong>{shown(v.value)}</strong><br /><span className={styles.muted}>{provenanceWords(v.source)}</span></p> : null}
        {flags.length === 0 ? <p className={styles.muted}>Nothing is flagged here.</p> : (
          <ul className={styles.plainList}>{flags.map((f, i) => (
            <li key={i}><Badge tone={!open(f) ? 'ok' : f.severity === 'block' ? 'danger' : 'warn'}>{!open(f) ? 'Settled' : f.severity === 'block' ? 'Must be fixed' : 'You decide'}</Badge> {f.message}</li>
          ))}</ul>
        )}
        {editable && choices.length > 0 ? choices.map((c) => (
          <fieldset key={c.lookup} className={styles.choice}>
            <legend>{c.label}: {c.candidates.length} records found. Which one is it?</legend>
            {c.candidates.map((x) => (
              <label key={x.id} className={styles.candidate}>
                <input type="radio" name={`choice-${c.lookup}`} value={x.id} checked={picked[c.lookup] === x.id} onChange={() => setPicked({ ...picked, [c.lookup]: x.id })} />
                <span>{Object.entries(x.values).map(([k, val]) => `${k.replace(/_/g, ' ')} ${val === null ? '—' : String(val)}`).join(' · ')}</span>
              </label>
            ))}
            <Button size="sm" variant="primary" disabled={picked[c.lookup] === undefined} onClick={() => {
              onQueue({ item: it.index, field: `lookup:${c.lookup}`, decision: 'choose', value: picked[c.lookup]!, note });
              onClose();
            }}>Use this record</Button>
          </fieldset>
        )) : null}
        {editable && flags.some(open) ? (
          <form className={styles.form} onSubmit={(e) => e.preventDefault()}>
            {field !== undefined ? <TextField label={`Set ${field.label}`} value={value} onChange={(e) => setValue(e.target.value)} hint="Your value is checked by the same rules, and named as yours in the evidence." /> : null}
            <TextField label="Why" value={note} onChange={(e) => setNote(e.target.value)} hint="Kept with your decision." />
            <FormActions>
              <Button onClick={() => { onQueue({ item: it.index, field: null, decision: 'exclude', note }); onClose(); }}>Leave the item out</Button>
              {!blocks && (focus.field !== null || it.flags.some(open) || Object.values(it.values).some((x) => x.flags.some(open))) ? <Button onClick={() => {
                if (focus.field !== null) onQueue({ item: it.index, field: focus.field, decision: 'confirm', note });
                else {
                  // The whole item accepted: its own flags, and each of its values' that a person decides.
                  if (it.flags.some(open)) onQueue({ item: it.index, field: null, decision: 'confirm', note });
                  for (const [k, x] of Object.entries(it.values)) if (x.flags.some((f) => open(f) && f.severity === 'review')) onQueue({ item: it.index, field: k, decision: 'confirm', note });
                }
                onClose();
              }}>Accept as it is</Button> : null}
              {field !== undefined ? <Button variant="primary" disabled={value.trim() === ''} onClick={() => {
                onQueue({ item: it.index, field: field.key, decision: 'set', value: field.type === 'number' ? Number(value) : field.type === 'boolean' ? value.toLowerCase() === 'yes' : value.trim(), note });
                onClose();
              }}>Use this value</Button> : null}
            </FormActions>
            {blocks ? <p className={styles.muted}>This must be fixed: set the value, or leave the item out. It cannot be accepted as it is.</p> : null}
          </form>
        ) : null}
      </div>
    </Dialog>
  );
}
