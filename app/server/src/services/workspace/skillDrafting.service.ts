// Silo writing a skill (8 Dec 2026; docs/siloWorkProgramme.doc.md J4: "if silo could also create its own skills too").
// A person describes the work in their own words and gives what they have: a sample of the spreadsheet the work starts
// from, the templates its deliverables are written in, the procedures it follows. The skill is made at once (theirs,
// marked as Silo's), seeded with what is certain: the sample's columns as its first input (their headers and types,
// read here; no row leaves this request), and each template with the placeholders it asks for. In the background Silo's
// AI completes it from the organisation's names, the seed and the person's words; Studio-style, everything it writes is
// checked as a person's would be, corrected once, and saved as a draft with what it assumed and what it needs the person
// to confirm written into its procedure. It is a draft: tried, then approved by someone who did not write it, before
// anyone relies on it. It never grants itself anything: it runs as whoever runs it.

import { z } from 'zod';
import { listActionTypes } from '../../contracts/actions/actionType.contract.ts';
import { getVocabulary, type Effort } from '../../contracts/compile/compile.contract.ts';
import { charge } from '../../contracts/metering/charge.contract.ts';
import { callModel, outputSpec, parseOutput } from '../../contracts/model-gateway/call.contract.ts';
import { skillDefinition, type FieldType } from '../../contracts/workspace/skill.contract.ts';
import type { SkillVersionView, SkillView } from '../../contracts/workspace/work.contract.ts';
import { inTransaction } from '../../infra/postgres.infra.ts';
import { skillFileRepo, skillRepo, skillVersionRepo, workDecisionRepo } from '../../repos/workspace/index.repo.ts';
import { parseDelimited } from '../../utils/delimited.util.ts';
import { AppError, isAppError } from '../../utils/errors.util.ts';
import { readTemplate } from '../../utils/officeTemplate.util.ts';
import { enqueueJob, type JobHandler } from '../jobs/jobs.service.ts';
import { parseWorkbook } from '../siloes-import/workbook.service.ts';
import { demand, member, type Context, type WorkspaceDeps } from './deps.service.ts';
import { addSkillFile, createSkill, findingsOfSkill, saveSkillDraft } from './skills.service.ts';
import { typed } from './workEngine.service.ts';

export const SKILL_DRAFT_JOB = 'skill_draft';

const keyOf = (header: string, taken: Set<string>): string => {
  let k = header.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').replace(/^(\d)/, 'c_$1').slice(0, 60) || 'column';
  if (!/^[a-z]/.test(k)) k = `c_${k}`;
  let out = k;
  for (let n = 2; taken.has(out); n += 1) out = `${k}_${n}`;
  taken.add(out);
  return out;
};

/** A column's type from what its cells hold: the narrowest every filled cell is, text otherwise. Read here; never sent. */
function typeOf(values: readonly string[], dateSystem: 1900 | 1904): FieldType {
  const filled = values.filter((v) => v.trim() !== '').slice(0, 200);
  if (filled.length === 0) return 'text';
  for (const t of ['number', 'boolean', 'date'] as const) {
    if (t === 'date' && filled.every((v) => /^\d{4}-\d{2}-\d{2}/.test(v.trim()))) return 'date';
    if (t !== 'date' && filled.every((v) => !('invalid' in typed(v, t, dateSystem)))) return t;
  }
  return 'text';
}

/** A sample's columns as the skill's first input: headers as written, keys from them, types from the cells. */
export function seedInput(name: string, bytes: Buffer): { key: string; label: string; columns: { key: string; header: string; type: FieldType; required: boolean }[] } {
  const book = /\.xlsx$/i.test(name) ? parseWorkbook(bytes) : { ...parseDelimited(bytes, /\.tsv$/i.test(name) ? '\t' : ','), dateSystem: 1900 as const };
  const taken = new Set<string>();
  const columns = book.header.filter((h) => h.trim() !== '').slice(0, 100).map((header) => ({
    key: keyOf(header, taken), header, type: typeOf(book.rows.map((r) => r[header] ?? ''), book.dateSystem), required: book.rows.length > 0 && book.rows.every((r) => (r[header] ?? '').trim() !== ''),
  }));
  return { key: keyOf(name.replace(/\.[^.]+$/, ''), new Set()), label: name.replace(/\.[^.]+$/, '').slice(0, 120) || 'Sheet', columns };
}

export interface DraftSkillInput {
  description: string; name?: string | undefined; effort: Effort;
  files: { name: string; contentBase64: string; role: 'sample' | 'template' | 'reference' }[];
}

/** The skill made now, seeded; Silo completes it in the background. */
export async function draftSkill(deps: WorkspaceDeps, ctx: Context, input: DraftSkillInput): Promise<{ skill: SkillView; jobId: string }> {
  const me = member(ctx);
  await demand(deps, ctx, { permission: 'skill.save' });
  const samples = input.files.filter((f) => f.role === 'sample').map((f) => ({ name: f.name, seed: seedInput(f.name, Buffer.from(f.contentBase64, 'base64')) }));
  const seed = {
    schemaVersion: '1',
    inputs: samples.map((s) => ({ kind: 'table', key: s.seed.key, label: s.seed.label, required: true, columns: s.seed.columns })),
  };
  const procedure = `# ${input.name ?? 'A new skill'}\n\nAs described:\n\n${input.description.trim()}\n`;
  const made = await createSkill(deps, ctx, { name: input.name ?? 'New skill', procedure, definition: seed }, 'silo');
  // The person's templates and procedures, kept with the skill (theirs, not records). Samples are not kept here.
  for (const f of input.files.filter((x) => x.role !== 'sample')) await addSkillFile(deps, ctx, made.skill.id, { name: f.name, contentBase64: f.contentBase64 });
  const jobId = await inTransaction(deps.databases.pool('control'), me.request, async (db) => (await enqueueJob(db, me.request, {
    kind: SKILL_DRAFT_JOB, service: 'workspace', subject: { skillId: made.skill.id, effort: input.effort, named: input.name !== undefined },
  })).id);
  deps.wake?.();
  return { skill: made.skill, jobId };
}

/**
 * A change asked for in words (J5, evolution). The new draft is made now from the version being worked on, or the one in
 * use: the request kept as its change note (a job's subject names records, never words). Silo rewrites it in the
 * background with what people decided in review; it is tested on the skill's cases and approved by someone else.
 */
export async function askToChangeSkill(deps: WorkspaceDeps, ctx: Context, skillId: string, input: { request: string; effort: Effort }): Promise<{ version: SkillVersionView; jobId: string }> {
  const me = member(ctx);
  await demand(deps, ctx, { permission: 'skill.save' });
  const base = await inTransaction(deps.databases.pool('control'), me.request, async (db) => {
    const skill = await skillRepo.findById(db, skillId);
    if (skill === undefined) throw new AppError('not_found', 'no such skill', { code: 'workspace.skill_not_found' });
    const versions = await skillVersionRepo.listForSkill(db, skillId);
    if (versions.some((v) => v.state === 'review')) throw new AppError('conflict', 'a version is in review: it is approved or returned first', { code: 'workspace.skill_in_review' });
    return versions.find((v) => v.state === 'draft') ?? versions.find((v) => v.state === 'returned') ?? versions.find((v) => v.version === skill.approvedVersion) ?? versions.at(-1);
  }, { readOnly: true });
  if (base === undefined) throw new AppError('not_found', 'no such skill', { code: 'workspace.skill_not_found' });
  const version = await saveSkillDraft(deps, ctx, skillId, {
    procedure: base.procedure, definition: base.definition as never, changeNote: input.request,
    ...(base.state === 'draft' ? { lockVersion: base.lockVersion } : {}),
  });
  const jobId = await inTransaction(deps.databases.pool('control'), me.request, async (db) => (await enqueueJob(db, me.request, {
    kind: SKILL_DRAFT_JOB, service: 'workspace', subject: { skillId, effort: input.effort, named: true, change: version.version },
  })).id);
  deps.wake?.();
  return { version, jobId };
}

// ----------------------------------------------------------------------------- the model

const INSTRUCTIONS = [
  'You are Silo\'s skill writer. A person described a piece of work they do (in the documentation, "As described"), and Silo seeded a skill',
  'definition with what is certain: the tables they gave (an input per sample, its columns by header, key and type) and their templates (each',
  'file\'s name and the placeholders it asks for). Complete the skill so Silo can do the work exactly, every value from a named source.',
  '',
  'The definition (answer it whole, in the output schema):',
  '- inputs: keep every seeded input exactly as given. Add what the work needs each time and the seed lacks: a value the person gives (a board',
  '  number, a date), or another table (a reference list to compare with), with its columns as headers would be written.',
  '- items: from (the table whose rows are what the deliverable is about) and label (the field that names each item to a person).',
  '- lookups: records each item needs from a connected system, found by keys: objectType (a name the vocabulary lists), match (properties of',
  '  that type equal to fields of the item), choose (only: exactly one record; latest: the greatest orderBy where a system keeps several, such',
  '  as revisions). Fields read the lookup\'s properties, so an item\'s values from one record come from the same record.',
  '- fields: every value the deliverable holds, each with key, label, type (text, number, date, boolean), required, source and rules:',
  '  column (of the items\' table), value (a value input), record (lookup and property), rule (CEL over item.<field> and values.<input>, today',
  '  as YYYY-MM-DD text), person (entered at review), constant, read (Silo\'s AI reads it from a text field; always confirmed). rules: CEL over',
  '  value, item.<field>, values.<input>, each with the message a person reads when it fails (a format, a range, a relation to another field).',
  '- checks: rules across an item\'s fields (block: the item cannot pass as it is; review: a person decides), each with its message.',
  '- comparison: where the work compares the items with a reference table the person gives (as built against as designed), against that',
  '  input, on (item fields matched to its columns) and compare (fields that must agree).',
  '- deliverables: what is produced. For a template given, template is its id exactly as the documentation gives it (kind document for a Word',
  '  template, spreadsheet for Excel), and every template given is used by a deliverable; map its placeholders: {{items.<field>}} are field',
  '  keys, so name fields to match the placeholders; one-value placeholders are values: value (an input), person (entered when produced), fact',
  '  (today, items, flagged, decided, prepared_by, skill, version) or constant. {{markings}} is always filled. Without a template: a spreadsheet',
  '  with the columns named.',
  '- publish: only where the work ends by putting results into a system (a status set on each record, a document uploaded), a step',
  '  through one of the organisation\'s Action types ("Action types" in the documentation, exactly as named): per item (target: the lookup',
  '  whose record it changes; absent when it creates) or once for the work; parameters from a field, a value input, a constant, or a',
  '  deliverable (part content: its bytes as base64; name: its file name). Never invent an Action type: where none fits, leave publish',
  '  empty and say in questions what the person would need. Publishing is proposed as the person and approved as each Action requires.',
  '',
  'Rules:',
  '- Use only object types and properties the vocabulary lists, exactly as written. Where the work needs data no connected system holds, make',
  '  it a person field or a value input, and say so in questions.',
  '- Never invent a value: no constant that should come from a record, no default for something a person must decide.',
  '- A rule or check comparing text with a word the person used (a status) compares it ignoring case, with the word as they wrote it, in lower',
  '  case: item.po_status.lowerAscii() == "confirmed". Never change the word, and never assume how the system capitalises it.',
  '- Where a record holds another record\'s key (an order\'s supplier_id) and the deliverable shows that record (the supplier), add a lookup of',
  '  it by its key and read its name, rather than showing the key.',
  '- Never assume which revision, unit or format applies: where the description does not say, ask in questions and choose the safe reading',
  '  (choose only, which flags several records rather than picking one).',
  '- procedure: the work as SKILL.md, in plain words for the people who will run and review it: objective, inputs, steps, validation, outputs.',
  '- name: a few plain words; description: one sentence.',
  '- questions: what the person must confirm or answer before this is relied on (at most 10, plain sentences). assumptions: what you decided.',
].join('\n');

/** For a change: what is asked of a skill that exists and is relied on. */
const CHANGE_INSTRUCTIONS = [
  'This skill exists and people rely on it. The documentation gives it as it is ("The skill as it is"), what the person asks to change',
  '("Asked"), and what people decided in review when they ran it ("Decided in review": how often a field\'s value was set by a person,',
  'accepted as flagged, or an item left out; and the asker\'s own reasons). Answer the whole skill with the change made:',
  '- Change only what is asked, and what the decisions show is wrong where the request asks for that. Keep every other input, column, key,',
  '  field, lookup, check and deliverable exactly as it is: its test cases and templates depend on the keys.',
  '- A field people set by hand again and again usually reads the wrong source or needs a rule; a flag people accept again and again usually',
  '  checks the wrong thing. Never make a check pass by removing it unless asked: a check that flagged something is how a person knew.',
  '- procedure: the whole SKILL.md as it now reads. questions and assumptions: about this change only.',
].join('\n');

const draftAnswer = z.object({
  name: z.string().trim().min(1).max(200),
  description: z.string().trim().max(1_000),
  procedure: z.string().trim().min(1).max(60_000),
  definition: skillDefinition,
  questions: z.array(z.string().trim().min(1).max(400)).max(10),
  assumptions: z.array(z.string().trim().min(1).max(400)).max(10),
});
type DraftAnswer = z.infer<typeof draftAnswer>;

/** The output schema without its defaults: the gateway refuses keywords that carry sample values. */
function withoutDefaults<T>(spec: T): T {
  const strip = (v: unknown): unknown => (Array.isArray(v) ? v.map(strip)
    : v !== null && typeof v === 'object' ? Object.fromEntries(Object.entries(v).filter(([k]) => k !== 'default' && k !== 'examples').map(([k, x]) => [k, strip(x)])) : v);
  return strip(spec) as T;
}

export function skillDraftJob(deps: WorkspaceDeps): JobHandler {
  const pool = deps.databases.pool('control');
  return {
    kind: SKILL_DRAFT_JOB,
    async run(job) {
      const { skillId, effort, named, change } = job.job.subject as { skillId: string; effort: Effort; named: boolean; change?: number };
      const ctx: Context = { request: job.ctx.request, correlationId: job.ctx.correlationId, caller: 'workspace' };
      const me = member(ctx);
      const options = { request: ctx.request, correlationId: ctx.correlationId };
      await job.stage('reading_model');
      const { version, files, decided, notes } = await inTransaction(pool, me.request, async (db) => ({
        version: (await skillVersionRepo.findVersion(db, skillId, change ?? 1))!, files: await skillFileRepo.listForSkill(db, skillId),
        decided: change === undefined ? [] : await workDecisionRepo.summaryForSkill(db, skillId),
        notes: change === undefined ? [] : await workDecisionRepo.notesForSkill(db, skillId, me.membershipId, 30),
      }), { readOnly: true });
      if (change !== undefined && version.state !== 'draft') return { skillId, version: version.version, findings: 0 };
      const vocabulary = await deps.services.call(getVocabulary, { query: {} }, options);
      const typeName = new Map(vocabulary.objectTypes.map((t) => [t.id, t.apiName]));
      const modelVocabulary = {
        objectTypes: vocabulary.objectTypes.slice(0, 500).map((t) => ({
          name: t.apiName, description: `${t.displayName}${t.description === null ? '' : `: ${t.description}`}`.slice(0, 2_000),
          properties: t.properties.filter((p) => p.yours !== true && p.inSet === undefined).slice(0, 500).map((p) => ({ name: p.apiName, type: p.dataType, description: p.displayName.slice(0, 2_000) })),
        })),
        linkTypes: vocabulary.linkTypes.filter((l) => typeName.has(l.fromTypeId) && typeName.has(l.toTypeId)).slice(0, 1_000)
          .map((l) => ({ name: l.apiName, from: typeName.get(l.fromTypeId)!, to: typeName.get(l.toTypeId)!, description: `${l.forwardName} / ${l.reverseName}`.slice(0, 2_000) })),
      };
      const templates = files.flatMap((f) => {
        try {
          return [{ name: f.name, id: f.id, fields: readTemplate(f.bytes) }];
        } catch {
          return [];
        }
      });
      const references = files.filter((f) => /^text\//.test(f.contentType)).map((f) => ({ title: `Procedure: ${f.name}`.slice(0, 200), text: f.bytes.toString('utf8').slice(0, 20_000) }));
      // The Action types results may be published through: names, the type each changes and its parameters (never a value).
      // Unreachable, the skill is written without publishing (it can be asked for later), never with an Action type guessed.
      const actionTypes = (await deps.services.call(listActionTypes, { query: { status: 'confirmed', limit: 200 } }, options).catch(() => ({ actionTypes: [] }))).actionTypes
        .filter((t) => t.current !== null && !t.isSystem)
        .map((t) => ({ name: t.apiName, displayName: t.displayName, changes: typeName.get(t.current!.objectTypeId) ?? null, parameters: t.current!.parameters.map((x) => ({ name: x.name, type: x.type, required: x.required && x.default === undefined })) }));
      const documentation = [
        ...(change === undefined ? [
          { title: 'As described', text: version.procedure.slice(0, 20_000) },
          { title: 'The seeded definition', text: JSON.stringify(version.definition).slice(0, 20_000) },
        ] : [
          { title: 'Asked', text: (version.changeNote ?? '').slice(0, 4_000) },
          { title: 'The skill as it is: SKILL.md', text: version.procedure.slice(0, 20_000) },
          { title: 'The skill as it is: definition', text: JSON.stringify(version.definition).slice(0, 20_000) },
          { title: 'Decided in review', text: JSON.stringify({ counts: decided.slice(0, 100), yourReasons: notes.map((n) => ({ ...n, note: n.note.slice(0, 300) })) }).slice(0, 20_000) },
        ]),
        ...templates.map((t) => ({ title: `Template: ${t.name}`, text: JSON.stringify({ id: t.id, file: t.name, kind: t.fields.kind, values: t.fields.values, lists: t.fields.lists }) })),
        ...(actionTypes.length === 0 ? [] : [{ title: 'Action types', text: JSON.stringify(actionTypes).slice(0, 20_000) }]),
        ...references,
      ].slice(0, 100);

      const role = effort === 'low' ? 'compile' as const : 'compile_advanced' as const;
      const ask = async (correction: string | undefined): Promise<DraftAnswer> => {
        const body = {
          role, instructions: `${INSTRUCTIONS}${change === undefined ? '' : `\n\n${CHANGE_INSTRUCTIONS}`}${correction === undefined ? '' : `\n\nYour previous answer was not right: ${correction}\nAnswer again, whole, corrected.`}`,
          vocabulary: { ...modelVocabulary, documentation }, question: change === undefined ? 'Complete this skill so Silo can do the work exactly.' : 'Make the change asked for, and answer the whole skill.',
          output: withoutDefaults(outputSpec('skill_draft', draftAnswer)), ...(effort === 'medium' ? {} : { effort }),
        };
        let result;
        try {
          result = await deps.services.call(callModel, { body }, options);
        } catch (error) {
          if (!isAppError(error) || error.code !== 'model.role_unavailable' || role !== 'compile_advanced') throw error;
          result = await deps.services.call(callModel, { body: { ...body, role: 'compile' } }, options);
        }
        await deps.services.call(charge, { body: { operation: body.role === 'compile_advanced' ? 'advanced_compile' : 'compile', correlationId: result.callId } },
          { ...options, idempotencyKey: `skill.draft.${skillId}.${result.callId}` });
        return parseOutput(draftAnswer, result.output);
      };
      // Templates are named by their file; the skill keeps them by id.
      const resolved = (a: DraftAnswer) => ({
        ...a.definition,
        deliverables: a.definition.deliverables.map((d) => (d.template === undefined ? d : { ...d, template: templates.find((t) => t.name === d.template || t.id === d.template)?.id ?? d.template })),
      });
      const templateProblems = (def: ReturnType<typeof resolved>) => def.deliverables.flatMap((d) => (d.template === undefined || templates.some((t) => t.id === d.template) ? [] : [`deliverables: ${d.template} is not one of the templates given`]));

      await job.stage('drafting');
      let answer = await ask(undefined);
      let def = resolved(answer);
      let problems = [...(await findingsOfSkill(deps, ctx, def as never)).map((f) => `${f.path}: ${f.message}`), ...templateProblems(def)];
      if (problems.length > 0) {
        await job.stage('correcting');
        const again = await ask(problems.slice(0, 30).join('; '));
        const againDef = resolved(again);
        const againProblems = [...(await findingsOfSkill(deps, ctx, againDef as never)).map((f) => `${f.path}: ${f.message}`), ...templateProblems(againDef)];
        if (againProblems.length <= problems.length) {
          answer = again;
          def = againDef;
          problems = againProblems;
        }
      }
      await job.stage('saving');
      const said = (title: string, lines: readonly string[]) => (lines.length === 0 ? '' : `\n\n## ${title}\n\n${lines.map((l) => `- ${l}`).join('\n')}`);
      const procedure = `${answer.procedure}${said('Questions for you before this is relied on', answer.questions)}${said('What Silo assumed', answer.assumptions)}`;
      const saved = await saveSkillDraft(deps, ctx, skillId, {
        procedure, definition: def as never,
        changeNote: change === undefined ? 'Drafted by Silo from the description, the templates and the sample given' : `${version.changeNote ?? 'Changed as asked'} (changed by Silo)`.slice(0, 2_000),
      }, change === undefined ? 'silo' : 'improvement');
      if (!named) {
        await inTransaction(pool, me.request, async (db) => {
          const skill = (await skillRepo.findForUpdate(db, skillId))!;
          await skillRepo.update(db, skillId, { name: answer.name, description: answer.description === '' ? null : answer.description, lockVersion: skill.lockVersion + 1 });
        });
      }
      return { skillId, version: saved.version, findings: saved.findings.length };
    },
  };
}

