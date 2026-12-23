'use client';

// Skills (8 Dec 2026; docs/siloWorkProgramme.doc.md): how work is done here. The library; a new skill described in the
// person's words with what they have (a sample of what the work starts from, the templates it is written in, the
// procedures it follows), written by Silo in the background; and a skill's own page: how it works (its procedure, and
// field by field where every value comes from and the rules it must pass), its versions with who approved them (never
// their author), its files, and a try on real input. ?skill= opens one. A skill goes elsewhere as a folder (ENG-565):
// exported from its approved version into Files, and imported from a zip as a new skill of the person's own.

import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { Badge } from '../../components/badge.component.tsx';
import { Banner } from '../../components/banner.component.tsx';
import { Button, LinkButton } from '../../components/button.component.tsx';
import { Markdown } from '../../components/markdown.component.tsx';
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
import { plural } from '../../utils/format.util.ts';
import { hrefWith } from '../../utils/href.util.ts';
import { isActive, stageWords, useJobFor, useWhenDone } from '../../shell/jobs.shell.tsx';
import { EffortSlider, useEffort } from '../ask/effort.view.tsx';
import { StartWork } from './runs.view.tsx';
import { attachedSamples, base64Of, handedOver, repeatedWork, sourceWords, type SkillDef } from './kit.view.ts';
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
  // Work started again and again in Ask: offered as a skill, so it is done the same way each time.
  const threads = useQuery('listAskThreads', { query: { archived: 'false', limit: 200 } }, { staleMs: 60_000 });
  const repeated = repeatedWork(threads.data?.threads ?? []).filter((r) => !skills.some((s) => s.name.toLowerCase() === r.title.toLowerCase()))[0];
  return (
    <Page title="Skills" description="How work is done here. Describe a piece of work and Silo writes the skill; it is tried, then approved by someone who did not write it, before anyone relies on it."
      actions={<span className={styles.row}>
        <Button icon="upload" onClick={() => set({ import: '1' })}>Import a skill</Button>
        <Button variant="primary" icon="sparkle" onClick={() => set({ new: '1' })}>New skill</Button>
      </span>}>
      {repeated !== undefined ? (
        <Banner tone="info" title="You do this often"
          action={<Button size="sm" icon="sparkle" onClick={() => {
            handedOver.description = `In Ask I keep starting the same piece of work: "${repeated.title}" (${repeated.count} times in the last 90 days). Turn it into a skill that does it the same way each time: what it starts from, what it looks up, what it checks and what it hands over.`;
            set({ new: '1' });
          }}>Keep it as a skill</Button>}>
          You have started {repeated.count} conversations in Ask like &ldquo;{repeated.title}&rdquo; in the last 90 days. As a skill it is done the same way each time, every value traced, and checked before anyone relies on it.
        </Banner>
      ) : null}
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
            { id: 'approved', header: 'In use', width: 'md', cell: (s) => (s.approvedVersion === null ? <Badge>Not approved yet</Badge> : <Badge tone="ok">Version {s.approvedVersion}</Badge>) },
            { id: 'open', header: 'Being changed', width: 'md', cell: (s) => (s.open === null ? '—' : (
              <Badge tone={s.open.state === 'review' ? 'accent' : s.open.state === 'returned' ? 'warn' : 'neutral'}>
                {`Version ${s.open.version} ${s.open.state === 'review' ? 'in review' : s.open.state === 'returned' ? 'returned' : 'draft'}${s.open.findings > 0 ? `, ${s.open.findings} to fix` : ''}`}
              </Badge>
            )) },
            { id: 'updated', header: 'Changed', width: 'sm', sortValue: (s) => s.updatedAt, cell: (s) => <Time value={s.updatedAt} /> },
          ]} />
        )}
      </QueryView>
      {params.get('new') !== null ? <NewSkill onClose={() => set({ new: undefined })} /> : null}
      {params.get('import') !== null ? <ImportSkill onClose={() => set({ import: undefined })} /> : null}
    </Page>
  );
}

/** A skill's folder, exported from this or another organisation (ENG-565): a new draft of the person's own. */
function ImportSkill({ onClose }: { onClose: () => void }) {
  const router = useRouter();
  const imp = useMutation('importSkillPackage', { invalidates: ['listSkills'] });
  const [file, setFile] = useState<File | undefined>();
  const [name, setName] = useState('');
  const made = imp.data;
  return (
    <Dialog open onClose={onClose} title="Import a skill" size="md" busy={imp.pending}
      description="A skill exported as a folder (a .silo-skill.zip file), from this organisation or another. It becomes a new draft of yours, with its templates, and someone else approves it before anyone relies on it.">
      <form className={styles.stack} onSubmit={async (e) => {
        e.preventDefault();
        if (file === undefined) return;
        await imp.run({ body: { contentBase64: await base64Of(file), ...(name.trim() === '' ? {} : { name: name.trim() }) } });
      }}>
        <FileField label="The skill's folder, zipped" accept=".zip,application/zip" onFiles={(files) => {
          setFile(files[0]);
          imp.reset();
        }} />
        <TextField label="Its name here" hint="Leave it empty to keep the name it was exported with." value={name} maxLength={200} onChange={(e) => setName(e.target.value)} />
        {made !== undefined ? (
          <Banner tone={made.version.findings.length === 0 ? 'ok' : 'warn'} title={`${made.skill.name} is a new draft`}>
            {made.templates > 0 ? `${plural(made.templates, 'template')} kept with it. ` : ''}
            {made.version.findings.length === 0
              ? 'Everything it names was found here. Try it, then send it for approval.'
              : `${plural(made.version.findings.length, 'thing')} it names ${made.version.findings.length === 1 ? 'needs' : 'need'} fixing for this organisation before it can be approved: they are listed on the skill.`}
          </Banner>
        ) : null}
        {imp.error !== undefined ? <ErrorMessage error={imp.error} /> : null}
        <FormActions>
          <Button onClick={onClose}>{made === undefined ? 'Cancel' : 'Close'}</Button>
          {made === undefined
            ? <Button type="submit" variant="primary" pending={imp.pending} blocked={imp.blocked} disabled={file === undefined}>Import</Button>
            : <Button variant="primary" onClick={() => router.push(skillHref(made.skill.id) as never)}>Open the skill</Button>}
        </FormActions>
      </form>
    </Dialog>
  );
}

/** A piece of work described, with what the person has: Silo writes the skill in the background. */
function NewSkill({ onClose }: { onClose: () => void }) {
  const router = useRouter();
  const draft = useMutation('draftSkill', { invalidates: ['listSkills', 'listMyBackgroundJobs'] });
  // Handed over from an Ask conversation in this tab: taken once.
  const [description, setDescription] = useState(() => {
    const given = handedOver.description ?? '';
    delete handedOver.description;
    return given;
  });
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

type Tab = 'how' | 'versions' | 'tests' | 'files' | 'definition';
const TABS: TabDef<Tab>[] = [
  { id: 'how', label: 'How it works' }, { id: 'versions', label: 'Versions' }, { id: 'tests', label: 'Test cases' }, { id: 'files', label: 'Files' }, { id: 'definition', label: 'Definition' },
];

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
  const [changing, setChanging] = useState<string | undefined>();
  const submit = useMutation('submitSkillVersion', { invalidates: ['getSkill', 'getSkillVersion', 'listSkills'] });
  const decide = useMutation('decideSkillVersion', { invalidates: ['getSkill', 'getSkillVersion', 'listSkills'] });
  const exportIt = useMutation('exportSkillPackage');
  // A skill Silo has just written from a sample in this tab: offered a first try on it at once.
  useEffect(() => {
    if (!writing && job !== undefined && job.status === 'succeeded' && attachedSamples.has(skillId) && version.data?.findings.length === 0) setTrying(true);
  }, [writing, job, skillId, version.data]);

  if (skill === undefined) return <Page title="Skill" crumbs={[{ label: 'Work' }, { label: 'Skills', href: '/work/skills/' }]}><QueryView query={read} what="The skill">{() => null}</QueryView></Page>;
  const v = version.data;
  const def = v?.definition as unknown as SkillDef | undefined;
  const changeMode = job !== undefined && typeof job.subject['change'] === 'number';
  // Values people set by hand, again and again: the skill reads the wrong place, or needs a rule.
  const usage = read.data?.usage;
  const corrected = (usage?.decisions ?? []).filter((d) => d.decision === 'set' && d.field !== null && d.runs >= 2);
  const fieldLabel = (key: string | null) => def?.fields?.find((f) => f.key === key)?.label ?? key ?? 'an item';
  return (
    <Page title={skill.name} description={skill.description ?? undefined} crumbs={[{ label: 'Work' }, { label: 'Skills', href: '/work/skills/' }]}
      meta={<span className={styles.row}>
        {skill.origin === 'silo' ? <Badge tone="info">Written by Silo</Badge> : null}
        {skill.approvedVersion !== null ? <Badge tone="ok">Version {skill.approvedVersion} in use</Badge> : <Badge tone="neutral">Not approved yet</Badge>}
        {skill.open !== null ? <Badge tone={skill.open.state === 'review' ? 'warn' : 'neutral'}>Version {skill.open.version} {skill.open.state === 'review' ? 'in review' : skill.open.state}</Badge> : null}
      </span>}
      actions={<span className={styles.row}>
        <Button icon="download" pending={exportIt.pending} blocked={skill.approvedVersion === null ? 'A skill is exported once a version is approved' : exportIt.blocked}
          onClick={() => void exportIt.run({ params: { skillId }, body: {} }).then((r) => r.ok && say(`Saved to Files as ${r.data.file.name}`))}>Export</Button>
        <Button icon="sparkle" disabled={writing || skill.open?.state === 'review'} onClick={() => setChanging('')}>Ask for a change</Button>
        <Button variant="primary" icon="play" disabled={writing || def === undefined || (v?.findings.length ?? 1) > 0} onClick={() => setTrying(true)}>
          {skill.approvedVersion !== null && v?.state === 'approved' ? 'Do this work' : 'Try it'}
        </Button>
      </span>}>
      {exportIt.data !== undefined ? (
        <Banner tone="ok" title={`Version ${exportIt.data.version} exported as a folder`}
          action={<LinkButton size="sm" href={hrefWith('/files/all/', { file: exportIt.data.file.id })}>Open it in Files</LinkButton>}>
          {exportIt.data.file.name} holds {exportIt.data.templates > 0 ? `SKILL.md, the definition and ${plural(exportIt.data.templates, 'template')}` : 'SKILL.md and the definition'}. Its tests are not in it: they hold your records. Another organisation imports it from its Skills page.
        </Banner>
      ) : null}
      {exportIt.error !== undefined ? <ErrorMessage error={exportIt.error} /> : null}
      {writing ? (
        <Banner tone="info" title={changeMode ? 'Silo is making the change you asked for' : 'Silo is writing this skill'}>
          <span className={styles.row} role="status"><Spinner /> {stageWords(job!.stage) ?? 'Working'}</span>
          <p className={styles.muted}>{changeMode
            ? 'It reads the skill as it is, what you asked, and what people decided when they reviewed its work. The change becomes a new draft version: tested on the skill\u2019s cases and approved by someone else before it is used.'
            : 'It reads your description, your templates and the names in your organisation model.'} You can leave this page: Silo tells you when it is done.</p>
        </Banner>
      ) : job?.status === 'failed' ? <Banner tone="warn" title={changeMode ? 'Silo could not make the change' : 'Silo could not write the skill'}>{job.failureMessage ?? 'Try again.'}</Banner> : null}
      {!writing && corrected.length > 0 && skill.open?.state !== 'review' ? (
        <Banner tone="info" title="People correct some of its values by hand"
          action={<Button size="sm" icon="sparkle" onClick={() => setChanging(`People keep setting ${corrected.slice(0, 3).map((d) => fieldLabel(d.field)).join(', ')} by hand when they review this work. Work out from what they decided why the skill gets ${corrected.length === 1 ? 'it' : 'them'} wrong, and fix where ${corrected.length === 1 ? 'it comes' : 'they come'} from or the rules ${corrected.length === 1 ? 'it' : 'they'} must pass.`)}>Ask Silo to improve it</Button>}>
          {corrected.slice(0, 4).map((d) => `${fieldLabel(d.field)}: set by a person in ${d.runs} of ${usage!.runs} pieces of work`).join('; ')}.
        </Banner>
      ) : null}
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
                  onClick={() => void submit.run({ params: { skillId, version: x.version }, body: { lockVersion: x.lockVersion } }).then((r) => r.ok && say('Sent for review: its test cases run now, and someone else approves it once they pass'))}>Send for review</Button>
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
          ) : tab === 'tests' ? (v === undefined ? <QueryView query={version} what="The version">{() => null}</QueryView> : <SkillTests skillId={skillId} version={v.version} def={def} />)
          : tab === 'files' ? <SkillFiles skillId={skillId} /> : <DefinitionEditor skillId={skillId} version={v} />}
      </TabPanel>
      {submit.error !== undefined ? <ErrorMessage error={submit.error} /> : null}
      {decide.error !== undefined ? <ErrorMessage error={decide.error} /> : null}
      {changing !== undefined ? <AskForChange skillId={skillId} initial={changing} onClose={() => setChanging(undefined)} /> : null}
      {trying && def !== undefined && v !== undefined ? (
        <StartWork skillId={skillId} version={v.version} def={def} sample={attachedSamples.get(skillId)} onClose={() => {
          setTrying(false);
          attachedSamples.delete(skillId);
        }} />
      ) : null}
    </Page>
  );
}

/** A change asked for in words: Silo rewrites the skill as a new draft version, tested and approved as any other. */
function AskForChange({ skillId, initial, onClose }: { skillId: string; initial: string; onClose: () => void }) {
  const say = useToast();
  const ask = useMutation('askToChangeSkill', { invalidates: ['getSkill', 'getSkillVersion', 'listSkills', 'listMyBackgroundJobs'] });
  const [request, setRequest] = useState(initial);
  const [effort, setEffort] = useEffort();
  return (
    <Dialog open onClose={onClose} title="Ask for a change" size="md" busy={ask.pending}>
      <form className={styles.form} onSubmit={(e) => {
        e.preventDefault();
        void ask.run({ params: { skillId }, body: { request: request.trim(), effort } }).then((r) => {
          if (r.ok) { say(`Silo is changing it: version ${r.data.version.version}, a draft`); onClose(); }
        });
      }}>
        <TextArea label="What should change?" rows={6} required value={request} onChange={(e) => setRequest(e.target.value)}
          hint="In your own words: a value it should read from somewhere else, a check it should make, a column to add, a template that changed. Silo keeps everything else as it is." />
        <p className={styles.muted}>The change becomes a new draft version. The version in use stays in use until the new one passes the skill&rsquo;s test cases and someone else approves it.</p>
        <EffortSlider value={effort} onChange={setEffort} />
        {ask.error !== undefined ? <ErrorMessage error={ask.error} /> : null}
        <FormActions><Button onClick={onClose}>Cancel</Button><Button type="submit" variant="primary" icon="sparkle" pending={ask.pending} disabled={request.trim().length < 5}>Make the change</Button></FormActions>
      </form>
    </Dialog>
  );
}

/** The procedure, then the skill field by field: where each value comes from and what it must pass. */
function HowItWorks({ procedure, def }: { procedure: string; def: SkillDef | undefined }) {
  return (
    <div className={styles.stack}>
      <Section title="The procedure"><Markdown text={procedure} /></Section>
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
      {(def?.publish ?? []).length > 0 ? (
        <Section title="Where it publishes">
          <ul className={styles.plainList}>{def!.publish!.map((p) => (
            <li key={p.key}><strong>{p.label}</strong> <span className={styles.muted}>through the Action {p.actionType}, {p.per === 'work' ? 'once for the whole piece of work' : 'for each item kept'}{p.target !== undefined ? `, changing the record ${def!.lookups?.find((l) => l.key === p.target)?.label ?? p.target}` : ''}; proposed as the person and approved as that Action requires, once the work is produced</span></li>
          ))}</ul>
        </Section>
      ) : null}
    </div>
  );
}

const DIFFERENCE: Record<string, string> = {
  value: 'a different value', flagged: 'flagged now, clear in the case', unflagged: 'no longer flagged for a person',
  missing_item: 'the item is missing', extra_item: 'an item the case does not have',
};
const FAILURE: Record<string, string> = {
  'files.cannot_open': 'you cannot open one of its files (they belong to whoever kept the case): ask them to run the cases',
  'files.not_found': 'one of its files is no longer in Files',
};

/** The skill's cases with known answers, and how the version shown answered each: approved only once every one passes. */
function SkillTests({ skillId, version, def }: { skillId: string; version: number; def: SkillDef | undefined }) {
  const say = useToast();
  const list = useQuery('listSkillTests', { params: { skillId, version } });
  const running = (list.data?.tests ?? []).some((t) => t.result?.state === 'running');
  useQuery('listSkillTests', running ? { params: { skillId, version } } : null, { refreshMs: 1_500 });
  const rerun = useMutation('runSkillTests', { invalidates: ['listSkillTests'] });
  const label = (key: string | null) => (key === null ? 'the item' : def?.fields?.find((f) => f.key === key)?.label ?? key);
  return (
    <div className={styles.stack}>
      <p className={styles.muted}>
        A test case is a piece of work someone settled and kept, with its answers. Each new version is run on every case when it is sent for review, and is approved only if it answers each the same way:
        the same values, and the same things flagged for a person. Keep one from a finished piece of work with “Keep as a test case”.
      </p>
      <QueryView query={list} what="Test cases" isEmpty={(d) => d.tests.length === 0}
        empty={<EmptyState icon="check" title="No test cases yet">Open a piece of work done with this skill and choose “Keep as a test case”: its answers become what every later version must give.</EmptyState>}>
        {(d) => (
          <>
            <DataTable label="Test cases" rows={d.tests} rowKey={(t) => t.id} columns={[
              { id: 'name', header: 'Case', primary: true, cell: (t) => (
                <span className={styles.stackTight}>{t.name}<span className={styles.muted}>Kept <Time value={t.createdAt} /></span></span>
              ) },
              { id: 'result', header: `On version ${version}`, cell: (t) => (t.result === null ? <span className={styles.muted}>Not run on it yet</span>
                : t.result.state === 'running' ? <span className={styles.row} role="status"><Spinner /> Running</span>
                  : t.result.state === 'passed' ? <Badge tone="ok">Passed</Badge>
                    : t.result.state === 'failed' ? <Badge tone="danger">{`${t.result.differences.length} ${t.result.differences.length === 1 ? 'difference' : 'differences'}`}</Badge>
                      : <Badge tone="warn">Could not run</Badge>) },
              { id: 'why', header: 'Where it differs', cell: (t) => (t.result === null || t.result.state === 'passed' || t.result.state === 'running' ? '—'
                : t.result.state === 'error' ? (FAILURE[t.result.failureCode ?? ''] ?? 'it could not finish: open the run to see why')
                  : (
                    <ul className={styles.plainList}>{t.result.differences.slice(0, 8).map((x, i) => (
                      <li key={i}>{x.item >= 0 ? `Item ${x.item + 1}` : 'A new item'}{x.kind === 'value' || x.kind === 'flagged' || x.kind === 'unflagged' ? `, ${label(x.field)}` : ''}: {DIFFERENCE[x.kind]}</li>
                    ))}{t.result.differences.length > 8 ? <li className={styles.muted}>and {t.result.differences.length - 8} more</li> : null}</ul>
                  )) },
              { id: 'run', header: <span className="visually-hidden">Open</span>, align: 'end', cell: (t) => (t.result === null ? null
                : <LinkButton size="sm" href={hrefWith('/work/runs/', { run: t.result.runId })}>Open the run</LinkButton>) },
            ]} />
            <div className={styles.row}>
              <Button icon="play" pending={rerun.pending} blocked={rerun.blocked} disabled={running}
                onClick={() => void rerun.run({ params: { skillId, version }, body: {} }).then((r) => r.ok && say(`Running ${r.data.started} ${r.data.started === 1 ? 'case' : 'cases'} on version ${version}`))}>
                Run the cases on version {version}
              </Button>
            </div>
          </>
        )}
      </QueryView>
      {rerun.error !== undefined ? <ErrorMessage error={rerun.error} /> : null}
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

