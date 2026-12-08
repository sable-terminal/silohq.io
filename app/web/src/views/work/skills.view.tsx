'use client';

// Skills (8 Dec 2026; docs/siloWorkProgramme.doc.md): how work is done here. The library; a new skill described in the
// person's words with what they have (a sample of what the work starts from, the templates it is written in, the
// procedures it follows), written by Silo in the background; and a skill's own page: how it works (its procedure, and
// field by field where every value comes from and the rules it must pass), its versions with who approved them (never
// their author), its files, and a try on real input. ?skill= opens one.

import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { Badge } from '../../components/badge.component.tsx';
import { Banner } from '../../components/banner.component.tsx';
import { Button } from '../../components/button.component.tsx';
import { Dialog } from '../../components/dialog.component.tsx';
import { FileField, FormActions, TextArea, TextField } from '../../components/field.component.tsx';
import { Page, Panel, Section } from '../../components/page.component.tsx';
import { QueryView } from '../../components/query.component.tsx';
import { Spinner } from '../../components/spinner.component.tsx';
import { EmptyState, ErrorMessage } from '../../components/states.component.tsx';
import { DataTable } from '../../components/table.component.tsx';
import { TabPanel, Tabs, useTab, type TabDef } from '../../components/tabs.component.tsx';
import { Time } from '../../components/time.component.tsx';
import { useToast } from '../../components/toast.component.tsx';
import { useData, useMutation, useQuery } from '../../data/query.data.ts';
import { useDirectory } from '../../hooks/directory.hook.ts';
import { useParams } from '../../hooks/params.hook.ts';
import { hrefWith } from '../../utils/href.util.ts';
import { isActive, stageWords, useJobFor, useWhenDone } from '../../shell/jobs.shell.tsx';
import { EffortSlider, useEffort } from '../ask/effort.view.tsx';
import { StartWork } from './runs.view.tsx';
import { attachedSamples, base64Of, sourceWords, type SkillDef } from './kit.view.ts';
import styles from './work.view.module.css';

export const skillHref = (skillId: string) => hrefWith('/work/skills/', { skill: skillId });

export function Skills() {
  const [params] = useParams();
  const skillId = params.get('skill');
  return skillId === null ? <Library /> : <SkillPage key={skillId} skillId={skillId} />;
}

function Library() {
  const [params, set] = useParams();
  const list = useQuery('listSkills', { query: {} });
  const skills = list.data?.skills ?? [];
  return (
    <Page title="Skills" description="How work is done here. Describe a piece of work and Silo writes the skill; it is tried, then approved by someone who did not write it, before anyone relies on it."
      actions={<Button variant="primary" icon="sparkle" onClick={() => set({ new: '1' })}>New skill</Button>}>
      <QueryView query={list} what="Skills" isEmpty={() => skills.length === 0}
        empty={<EmptyState icon="sparkle" title="No skills yet" action={<Button variant="primary" icon="sparkle" onClick={() => set({ new: '1' })}>New skill</Button>}>
          Describe a piece of work you do (where it starts, what you look up, what you check, what you hand over), attach a sample and your templates, and Silo writes the skill.
        </EmptyState>}>
        {() => (
          <DataTable label="Skills" rows={skills} rowKey={(s) => s.id} rowHref={(s) => skillHref(s.id)} columns={[
            { id: 'name', header: 'Skill', primary: true, cell: (s) => (
              <span className={styles.stackTight}>
                <span className={styles.row}>{s.name}{s.origin === 'silo' ? <Badge tone="info">Written by Silo</Badge> : null}</span>
                {s.description !== null ? <span className={styles.muted}>{s.description}</span> : null}
              </span>
            ) },
            { id: 'approved', header: 'In use', cell: (s) => (s.approvedVersion === null ? <span className={styles.muted}>Not approved yet</span> : `Version ${s.approvedVersion}`) },
            { id: 'open', header: 'Being changed', cell: (s) => (s.open === null ? '—' : `Version ${s.open.version}: ${s.open.state === 'review' ? 'in review' : s.open.state === 'returned' ? 'returned' : 'draft'}${s.open.findings > 0 ? `, ${s.open.findings} to fix` : ''}`) },
            { id: 'updated', header: 'Changed', width: 'sm', sortValue: (s) => s.updatedAt, cell: (s) => <Time value={s.updatedAt} /> },
          ]} />
        )}
      </QueryView>
      {params.get('new') !== null ? <NewSkill onClose={() => set({ new: undefined })} /> : null}
    </Page>
  );
}

/** A piece of work described, with what the person has: Silo writes the skill in the background. */
function NewSkill({ onClose }: { onClose: () => void }) {
  const router = useRouter();
  const draft = useMutation('draftSkill', { invalidates: ['listSkills', 'listMyBackgroundJobs'] });
  const [description, setDescription] = useState('');
  const [name, setName] = useState('');
  const [sample, setSample] = useState<File | undefined>();
  const [templates, setTemplates] = useState<File[]>([]);
  const [procedures, setProcedures] = useState<File[]>([]);
  const [effort, setEffort] = useEffort();
  const ready = description.trim().length >= 10;
  return (
    <Dialog open onClose={onClose} title="New skill" size="lg" busy={draft.pending}
      description="Silo writes the skill from your words and what you attach: where every value comes from, the checks it makes, and the deliverables in your own templates.">
      <form className={styles.form} onSubmit={async (e) => {
        e.preventDefault();
        if (!ready) return;
        const files = [
          ...(sample === undefined ? [] : [{ name: sample.name, role: 'sample' as const, contentBase64: await base64Of(sample) }]),
          ...await Promise.all(templates.map(async (f) => ({ name: f.name, role: 'template' as const, contentBase64: await base64Of(f) }))),
          ...await Promise.all(procedures.map(async (f) => ({ name: f.name, role: 'reference' as const, contentBase64: await base64Of(f) }))),
        ];
        const r = await draft.run({ body: { description: description.trim(), ...(name.trim() === '' ? {} : { name: name.trim() }), effort, files } });
        if (!r.ok) return;
        // The sample stays in this tab for the first try: it is not stored with the skill.
        if (sample !== undefined) attachedSamples.set(r.data.skill.id, sample);
        router.push(skillHref(r.data.skill.id) as never);
      }}>
        <TextArea label="What is the work?" required rows={7} maxLength={8000} value={description} onChange={(e) => setDescription(e.target.value)} data-autofocus
          placeholder="For example: every batch I get a spreadsheet from production. For each component I look its batch up in the ERP for the lot and date code, and its part in the PLM system for the PAD issue and variant, check the test reports are there, compare it with the as-designed list, and write it up in our as-built template."
          hint="Say where it starts, what you look up and where, what you check, and what you hand over. Silo never guesses a value: what it cannot find is flagged for you." />
        <TextField label="Name" maxLength={200} value={name} onChange={(e) => setName(e.target.value)} hint="Optional: leave it blank and Silo names it." />
        <FileField label="A sample of what it starts from" accept=".xlsx,.csv,.tsv" onFiles={(f) => setSample(f[0])}
          hint="A spreadsheet or CSV. Silo reads its column headers to write the skill; its rows are only used when you try it." />
        <FileField label="Templates for what it produces" accept=".docx,.xlsx" multiple onFiles={setTemplates}
          hint="Your Word or Excel templates with {{placeholders}}: a row with {{items.field}} is repeated for each item. They are kept with the skill." />
        <FileField label="Procedures it follows" accept=".md,.txt" multiple onFiles={setProcedures} hint="Optional: written procedures, as text." />
        <EffortSlider value={effort} onChange={setEffort} />
        {draft.error !== undefined ? <ErrorMessage error={draft.error} /> : null}
        <FormActions>
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" icon="sparkle" pending={draft.pending} disabled={!ready}>Write the skill</Button>
        </FormActions>
      </form>
    </Dialog>
  );
}

type Tab = 'how' | 'versions' | 'files' | 'definition';
const TABS: TabDef<Tab>[] = [{ id: 'how', label: 'How it works' }, { id: 'versions', label: 'Versions' }, { id: 'files', label: 'Files' }, { id: 'definition', label: 'Definition' }];

function SkillPage({ skillId }: { skillId: string }) {
  const say = useToast();
  const people = useDirectory();
  const { cache } = useData();
  const read = useQuery('getSkill', { params: { skillId } });
  const job = useJobFor('skill_draft', 'skillId', skillId);
  const writing = job !== undefined && isActive(job);
  useWhenDone(job, () => cache.invalidate((n) => n === 'getSkill' || n === 'getSkillVersion' || n === 'listSkills' || n === 'listSkillFiles'));
  const skill = read.data?.skill;
  const shown = skill?.open?.version ?? skill?.approvedVersion ?? undefined;
  const version = useQuery('getSkillVersion', shown === undefined ? null : { params: { skillId, version: shown } });
  const [tab, setTab] = useTab(TABS);
  const [trying, setTrying] = useState(false);
  const submit = useMutation('submitSkillVersion', { invalidates: ['getSkill', 'getSkillVersion', 'listSkills'] });
  const decide = useMutation('decideSkillVersion', { invalidates: ['getSkill', 'getSkillVersion', 'listSkills'] });
  // A skill Silo has just written from a sample in this tab: offered a first try on it at once.
  useEffect(() => {
    if (!writing && job !== undefined && job.status === 'succeeded' && attachedSamples.has(skillId) && version.data?.findings.length === 0) setTrying(true);
  }, [writing, job, skillId, version.data]);

  if (skill === undefined) return <Page title="Skill" crumbs={[{ label: 'Work' }, { label: 'Skills', href: '/work/skills/' }]}><QueryView query={read} what="The skill">{() => null}</QueryView></Page>;
  const v = version.data;
  const def = v?.definition as unknown as SkillDef | undefined;
  return (
    <Page title={skill.name} description={skill.description ?? undefined} crumbs={[{ label: 'Work' }, { label: 'Skills', href: '/work/skills/' }]}
      meta={<span className={styles.row}>
        {skill.origin === 'silo' ? <Badge tone="info">Written by Silo</Badge> : null}
        {skill.approvedVersion !== null ? <Badge tone="ok">Version {skill.approvedVersion} in use</Badge> : <Badge tone="neutral">Not approved yet</Badge>}
        {skill.open !== null ? <Badge tone={skill.open.state === 'review' ? 'warn' : 'neutral'}>Version {skill.open.version} {skill.open.state === 'review' ? 'in review' : skill.open.state}</Badge> : null}
      </span>}
      actions={<Button variant="primary" icon="play" disabled={writing || def === undefined || (v?.findings.length ?? 1) > 0} onClick={() => setTrying(true)}>
        {skill.approvedVersion !== null && v?.state === 'approved' ? 'Do this work' : 'Try it'}
      </Button>}>
      {writing ? (
        <Banner tone="info" title="Silo is writing this skill">
          <span className={styles.row} role="status"><Spinner /> {stageWords(job!.stage) ?? 'Working'}</span>
          <p className={styles.muted}>It reads your description, your templates and the names in your organisation model. You can leave this page: Silo tells you when it is done.</p>
        </Banner>
      ) : job?.status === 'failed' ? <Banner tone="warn" title="Silo could not write the skill">{job.failureMessage ?? 'Try again.'}</Banner> : null}
      {v !== undefined && v.findings.length > 0 && !writing ? (
        <Banner tone="warn" title={`${v.findings.length} ${v.findings.length === 1 ? 'thing' : 'things'} to fix before it can be tried`}>
          <ul className={styles.plainList}>{v.findings.map((f, i) => <li key={i}><span className={styles.mono}>{f.path}</span>: {f.message}</li>)}</ul>
        </Banner>
      ) : null}
      <Tabs label="Skill" tabs={TABS} current={tab} onChange={setTab} />
      <TabPanel id={tab}>
        {tab === 'how' ? (v === undefined ? <QueryView query={version} what="The version">{() => null}</QueryView> : <HowItWorks procedure={v.procedure} def={def} />)
          : tab === 'versions' ? (
            <DataTable label="Versions" rows={[...(read.data?.versions ?? [])].reverse()} rowKey={(x) => x.id} columns={[
              { id: 'v', header: 'Version', primary: true, width: 'sm', cell: (x) => x.version },
              { id: 'state', header: 'State', cell: (x) => <Badge tone={x.state === 'approved' ? 'ok' : x.state === 'review' ? 'warn' : 'neutral'}>{x.state === 'review' ? 'In review' : x.state[0]!.toUpperCase() + x.state.slice(1)}</Badge> },
              { id: 'origin', header: 'Written by', cell: (x) => `${people.nameOf(x.authoredBy)}${x.origin === 'silo' ? ' with Silo' : x.origin === 'improvement' ? ', an improvement' : ''}` },
              { id: 'note', header: 'Change', cell: (x) => x.changeNote ?? '—' },
              { id: 'reviewed', header: 'Approved by', cell: (x) => (x.reviewedBy === null ? '—' : people.nameOf(x.reviewedBy)) },
              { id: 'act', header: <span className="visually-hidden">Act</span>, align: 'end', cell: (x) => (
                x.state === 'draft' ? <Button size="sm" pending={submit.pending} disabled={x.findings.length > 0}
                  onClick={() => void submit.run({ params: { skillId, version: x.version }, body: { lockVersion: x.lockVersion } }).then((r) => r.ok && say('Sent for review: someone else approves it'))}>Send for review</Button>
                  : x.state === 'review' ? (
                    <span className={styles.row}>
                      <Button size="sm" variant="primary" pending={decide.pending} blocked={decide.blocked}
                        onClick={() => void decide.run({ params: { skillId, version: x.version }, body: { decision: 'approve', lockVersion: x.lockVersion } }).then((r) => r.ok && say(`Version ${x.version} approved: people run it now`))}>Approve</Button>
                      <Button size="sm" pending={decide.pending} blocked={decide.blocked}
                        onClick={() => void decide.run({ params: { skillId, version: x.version }, body: { decision: 'return', lockVersion: x.lockVersion } }).then((r) => r.ok && say('Returned to its author'))}>Return</Button>
                    </span>
                  ) : null
              ) },
            ]} />
          ) : tab === 'files' ? <SkillFiles skillId={skillId} /> : <DefinitionEditor skillId={skillId} version={v} />}
      </TabPanel>
      {submit.error !== undefined ? <ErrorMessage error={submit.error} /> : null}
      {decide.error !== undefined ? <ErrorMessage error={decide.error} /> : null}
      {trying && def !== undefined && v !== undefined ? (
        <StartWork skillId={skillId} version={v.version} def={def} sample={attachedSamples.get(skillId)} onClose={() => {
          setTrying(false);
          attachedSamples.delete(skillId);
        }} />
      ) : null}
    </Page>
  );
}

/** The procedure, then the skill field by field: where each value comes from and what it must pass. */
function HowItWorks({ procedure, def }: { procedure: string; def: SkillDef | undefined }) {
  return (
    <div className={styles.stack}>
      <Section title="The procedure"><div className={styles.procedure}>{procedure}</div></Section>
      {def?.inputs !== undefined ? (
        <Section title="What it starts from">
          <ul className={styles.plainList}>{def.inputs.map((i) => (
            <li key={i.key}><strong>{i.label}</strong> <span className={styles.muted}>{i.kind === 'table' ? `a spreadsheet: ${i.columns.map((c) => c.header).join(', ')}` : i.kind === 'value' ? `a ${i.type} you enter` : 'a document'}{i.required ? '' : ' (optional)'}</span></li>
          ))}</ul>
        </Section>
      ) : null}
      {(def?.fields ?? []).length > 0 ? (
        <Section title="Every value it produces">
          <DataTable label="Fields" rows={def!.fields!} rowKey={(f) => f.key} columns={[
            { id: 'label', header: 'Value', primary: true, cell: (f) => <>{f.label}{f.required ? '' : <span className={styles.muted}> (optional)</span>}</> },
            { id: 'source', header: 'Comes from', cell: (f) => sourceWords(f.source, def!) },
            { id: 'rules', header: 'Must', cell: (f) => ((f.rules ?? []).length === 0 ? '—' : f.rules!.map((r) => r.message).join('; ')) },
          ]} />
        </Section>
      ) : null}
      {(def?.checks ?? []).length > 0 || def?.comparison !== undefined ? (
        <Section title="What it checks">
          <ul className={styles.plainList}>
            {(def?.checks ?? []).map((c) => <li key={c.key}><strong>{c.label}</strong>: {c.message} <Badge tone={c.severity === 'block' ? 'danger' : 'warn'}>{c.severity === 'block' ? 'Must be fixed' : 'A person decides'}</Badge></li>)}
            {def?.comparison !== undefined ? <li><strong>Against the {def.comparison.label}</strong>: each item matched on {def.comparison.on.map((o) => o.field).join(' and ')}, and {def.comparison.compare.map((c) => c.field).join(', ')} must agree.</li> : null}
          </ul>
        </Section>
      ) : null}
      {(def?.deliverables ?? []).length > 0 ? (
        <Section title="What it hands over">
          <ul className={styles.plainList}>{def!.deliverables!.map((d) => <li key={d.key}><strong>{d.name}</strong> <span className={styles.muted}>{d.template !== undefined ? 'in your template' : `a spreadsheet of ${(d.columns ?? []).length} columns`}</span></li>)}</ul>
        </Section>
      ) : null}
    </div>
  );
}

function SkillFiles({ skillId }: { skillId: string }) {
  const say = useToast();
  const files = useQuery('listSkillFiles', { params: { skillId } });
  const add = useMutation('addSkillFile', { invalidates: ['listSkillFiles'] });
  return (
    <div className={styles.stack}>
      <QueryView query={files} what="Files" isEmpty={(d) => d.files.length === 0} empty={<p className={styles.muted}>No templates or procedures kept with this skill.</p>}>
        {(d) => (
          <DataTable label="Files" rows={d.files} rowKey={(f) => f.id} columns={[
            { id: 'name', header: 'File', primary: true, cell: (f) => f.name },
            { id: 'asks', header: 'It asks for', cell: (f) => (f.fields === null ? '—' : [...f.fields.values.map((x) => `{{${x}}}`), ...Object.entries(f.fields.lists).map(([l, fs]) => `a row per ${l}: ${fs.join(', ')}`)].join('; ') || 'nothing') },
            { id: 'added', header: 'Added', width: 'sm', cell: (f) => <Time value={f.createdAt} /> },
          ]} />
        )}
      </QueryView>
      <FileField label="Add a template or procedure" accept=".docx,.xlsx,.md,.txt" onFiles={async (f) => {
        const file = f[0];
        if (file === undefined) return;
        const r = await add.run({ params: { skillId }, body: { name: file.name, contentBase64: await base64Of(file) } });
        if (r.ok) say(`${file.name} kept with the skill`);
      }} />
      {add.error !== undefined ? <ErrorMessage error={add.error} /> : null}
    </div>
  );
}

/** The definition itself, for its owner to change by hand: saved as a draft with what is wrong with it. */
function DefinitionEditor({ skillId, version }: { skillId: string; version: { procedure: string; definition: Record<string, unknown>; lockVersion: number; state: string } | undefined }) {
  const say = useToast();
  const save = useMutation('saveSkillDraft', { invalidates: ['getSkill', 'getSkillVersion', 'listSkills'] });
  const [procedure, setProcedure] = useState(version?.procedure ?? '');
  const [text, setText] = useState(JSON.stringify(version?.definition ?? {}, null, 2));
  const [problem, setProblem] = useState<string | undefined>();
  return (
    <Panel>
      <form className={styles.form} onSubmit={async (e) => {
        e.preventDefault();
        let definition: Record<string, unknown>;
        try {
          definition = JSON.parse(text) as Record<string, unknown>;
        } catch {
          setProblem('The definition is not valid JSON.');
          return;
        }
        setProblem(undefined);
        const r = await save.run({ params: { skillId }, body: { procedure, definition: definition as never, ...(version?.state === 'draft' ? { lockVersion: version.lockVersion } : {}) } });
        if (r.ok) say(r.data.findings.length === 0 ? 'Saved. Nothing to fix.' : `Saved with ${r.data.findings.length} to fix`);
      }}>
        <TextArea label="SKILL.md (the procedure)" rows={10} value={procedure} onChange={(e) => setProcedure(e.target.value)} className={styles.code} />
        <TextArea label="Definition" rows={24} value={text} onChange={(e) => setText(e.target.value)} className={styles.code} spellCheck={false} error={problem}
          hint="What Silo runs: inputs, items, lookups, fields with their sources and rules, checks, comparison and deliverables. Saved as a draft; approved by someone else before it is used." />
        {save.error !== undefined ? <ErrorMessage error={save.error} /> : null}
        <FormActions><Button type="submit" variant="primary" pending={save.pending} blocked={save.blocked}>Save as a draft</Button></FormActions>
      </form>
    </Panel>
  );
}

