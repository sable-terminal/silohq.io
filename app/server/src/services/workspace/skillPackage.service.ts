// A skill as a folder (ENG-565; docs/siloWorkProgramme.doc.md J2; contracts/workspace/work.contract.ts
// exportSkillPackage, importSkillPackage).
//
// The folder, zipped, is <skill name>/ holding:
// - SKILL.md: the procedure in words, its name and description at the top (as other tools that read skills expect);
// - skill.json: the format, the version it was made from, its change note and the definition, each deliverable's template
//   named by its path in the folder (templates/<file>), never by this organisation's file id;
// - templates/: every file kept with the skill, as it was given.
// Its tests are not in it: they are kept from runs and hold the organisation's records.
//
// Exported from a version someone approved (reviewed content only), into Files as the person's governed export, its
// lineage the skill version (Files checks file.export). Imported as a new skill owned by the person importing it: its
// templates kept with it (each read as addSkillFile reads it), the definition's paths pointed at them, checked against this
// organisation's names (what is wrong is its findings), and approved by someone else before anyone runs it. A folder that
// names a template it does not hold, or is not a skill's folder, is refused whole.

import { z } from 'zod';
import { createExport, previewExportMarkings, type FileView } from '../../contracts/files/file.contract.ts';
import type { SkillVersionView, SkillView } from '../../contracts/workspace/work.contract.ts';
import type { HandlerContext } from '../../infra/http.infra.ts';
import { inTransaction } from '../../infra/postgres.infra.ts';
import { skillFileRepo, skillRepo, skillVersionRepo } from '../../repos/workspace/index.repo.ts';
import { sha256 } from '../../utils/crypto.util.ts';
import { AppError, isAppError } from '../../utils/errors.util.ts';
import { uuidv7 } from '../../utils/id.util.ts';
import { readTemplate } from '../../utils/officeTemplate.util.ts';
import { zipContents, zipEntries, type ZipSource } from '../../utils/zip.util.ts';
import { zipFiles } from '../../utils/zipWrite.util.ts';
import { demand, member, recordEvent, type Context, type WorkspaceDeps } from './deps.service.ts';
import { contentTypeOf, findingsOfSkill, loadSkill, skillView, versionView } from './skills.service.ts';

type Keyed = Context & Pick<HandlerContext, 'idempotencyKey'>;

export const SKILL_PACKAGE_FORMAT = 'silo-skill';
const TEMPLATES = 'templates/';
/** As a skill's own files are bounded (workspace.skill_files): each at most 10 MiB. */
const MAX_TEMPLATE_BYTES = 10 * 1024 * 1024;
const MAX_TEMPLATES = 50;
const MAX_TEXT_BYTES = 2 * 1024 * 1024;
const MAX_UNPACKED_BYTES = 60 * 1024 * 1024;

const refused = (why: string): AppError => new AppError('validation', `this is not a skill's folder Silo can read: ${why}`, { code: 'workspace.skill_package_invalid' });

const manifest = z.object({
  format: z.literal(SKILL_PACKAGE_FORMAT),
  formatVersion: z.literal(1),
  name: z.string().trim().min(1).max(200),
  description: z.string().max(1_000).nullable(),
  version: z.int().min(1),
  changeNote: z.string().max(2_000).nullable(),
  markings: z.array(z.string()).max(100),
  exportedAt: z.string(),
  definition: z.record(z.string(), z.json()),
  templates: z.array(z.object({ path: z.string().startsWith(TEMPLATES).max(220), sha256: z.string().regex(/^[0-9a-f]{64}$/) })).max(MAX_TEMPLATES),
});
export type SkillPackageManifest = z.infer<typeof manifest>;

/** The folder's name: the skill's, in letters, digits and hyphens. */
export function folderName(name: string): string {
  const folder = name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60).replace(/-+$/, '');
  return folder.length === 0 ? 'skill' : folder;
}

/** Each file's place in templates/: its own name, made unique where two share one, never a path of its own. */
function templatePaths(files: readonly { id: string; name: string }[]): Map<string, string> {
  const taken = new Set<string>();
  const out = new Map<string, string>();
  for (const f of files) {
    const base = f.name.replace(/[\\/]+/g, '_').replace(/^\.+/, '_').slice(0, 200) || 'file';
    const dot = base.lastIndexOf('.');
    const [stem, ext] = dot > 0 ? [base.slice(0, dot), base.slice(dot)] : [base, ''];
    let candidate = base;
    for (let n = 2; taken.has(candidate.toLowerCase()); n += 1) candidate = `${stem} (${n})${ext}`;
    taken.add(candidate.toLowerCase());
    out.set(f.id, `${TEMPLATES}${candidate}`);
  }
  return out;
}

/** The definition with each template's id (or path) replaced through the map; one not in it is left as it is. */
function withTemplates(definition: Record<string, unknown>, map: ReadonlyMap<string, string>): Record<string, unknown> {
  const deliverables = Array.isArray(definition['deliverables']) ? definition['deliverables'] as Record<string, unknown>[] : [];
  return {
    ...definition,
    ...(Array.isArray(definition['deliverables']) ? {
      deliverables: deliverables.map((d) => (typeof d?.['template'] === 'string' && map.has(d['template'] as string) ? { ...d, template: map.get(d['template'] as string) } : d)),
    } : {}),
  };
}

const frontMatter = (name: string, description: string | null): string =>
  `---\nname: ${JSON.stringify(name)}\ndescription: ${JSON.stringify((description ?? '').replace(/\s+/g, ' ').trim())}\n---\n\n`;

/** The folder, zipped: equal skills give equal bytes but for when it was exported. */
export function writeSkillPackage(input: {
  name: string; description: string | null; version: number; changeNote: string | null; procedure: string; definition: Record<string, unknown>;
  markings: readonly string[]; files: readonly { id: string; name: string; bytes: Buffer }[]; exportedAt: string;
}): { zip: Buffer; templates: number } {
  const root = `${folderName(input.name)}/`;
  const paths = templatePaths(input.files);
  const pkg: SkillPackageManifest = {
    format: SKILL_PACKAGE_FORMAT, formatVersion: 1, name: input.name, description: input.description, version: input.version,
    changeNote: input.changeNote, markings: [...input.markings], exportedAt: input.exportedAt,
    definition: withTemplates(input.definition, paths) as SkillPackageManifest['definition'],
    templates: input.files.map((f) => ({ path: paths.get(f.id)!, sha256: sha256(f.bytes).toString('hex') })),
  };
  const marked = input.markings.length === 0 ? '' : `Markings: ${input.markings.join(', ')}\n\n`;
  const parts: [string, Buffer][] = [
    [`${root}SKILL.md`, Buffer.from(`${frontMatter(input.name, input.description)}${marked}${input.procedure}${input.procedure.endsWith('\n') ? '' : '\n'}`, 'utf8')],
    [`${root}skill.json`, Buffer.from(`${JSON.stringify(pkg, null, 2)}\n`, 'utf8')],
    ...input.files.map((f): [string, Buffer] => [`${root}${paths.get(f.id)!}`, f.bytes]),
  ];
  return { zip: zipFiles(parts), templates: input.files.length };
}

export interface ReadSkillPackage {
  manifest: SkillPackageManifest;
  procedure: string;
  /** Each template by its path in the folder. */
  templates: Map<string, Buffer>;
}

const bufferSource = (bytes: Buffer): ZipSource => ({ size: bytes.length, read: async (start, end) => bytes.subarray(start, end) });

/** A skill's folder read from its zip, whole or refused: at its root, or inside one folder (as exported). */
export async function readSkillPackage(bytes: Buffer): Promise<ReadSkillPackage> {
  let archive: Awaited<ReturnType<typeof zipEntries>>;
  try {
    archive = await zipEntries(bufferSource(bytes));
  } catch (error) {
    if (isAppError(error) && error.code === 'zip.malformed') throw refused('it is not a zip file');
    throw error;
  }
  const ignored = (name: string) => name.endsWith('/') || name.startsWith('__MACOSX/') || /(^|\/)\.DS_Store$/.test(name);
  const entries = archive.entries.filter((e) => !ignored(e.name));
  if (entries.some((e) => e.name.includes('..') || e.name.startsWith('/') || e.name.includes('\\'))) throw refused('it holds a path outside its folder');
  // One folder around everything, as an export makes it: read inside it.
  const first = entries[0]?.name.split('/')[0];
  const wrapped = first !== undefined && entries.every((e) => e.name.startsWith(`${first}/`)) && !entries.some((e) => e.name === 'skill.json');
  const within = (name: string) => (wrapped ? name.slice(first!.length + 1) : name);
  const wanted = entries.filter((e) => ['SKILL.md', 'skill.json'].includes(within(e.name)) || within(e.name).startsWith(TEMPLATES));
  if (wanted.filter((e) => within(e.name).startsWith(TEMPLATES)).length > MAX_TEMPLATES) throw refused(`it holds more than ${MAX_TEMPLATES} templates`);
  for (const e of wanted) {
    const limit = within(e.name).startsWith(TEMPLATES) ? MAX_TEMPLATE_BYTES : MAX_TEXT_BYTES;
    if (e.size > limit) throw refused(`${within(e.name)} is larger than a skill's file may be`);
  }
  if (wanted.reduce((n, e) => n + e.size, 0) > MAX_UNPACKED_BYTES) throw refused('it is larger than a skill may be');

  const read = new Map<string, Buffer>();
  for await (const { entry, body } of zipContents(bufferSource(bytes), { entries: wanted, directoryOffset: archive.directoryOffset })) {
    read.set(within(entry.name), body);
  }
  const json = read.get('skill.json');
  if (json === undefined) throw refused('it has no skill.json');
  let parsed: SkillPackageManifest;
  try {
    const result = manifest.safeParse(JSON.parse(json.toString('utf8')));
    if (!result.success) throw refused(`skill.json: ${result.error.issues[0]?.path.join('.') || '(root)'}: ${result.error.issues[0]?.message ?? 'not as a skill package writes it'}`);
    parsed = result.data;
  } catch (error) {
    if (isAppError(error)) throw error;
    throw refused('skill.json is not JSON');
  }
  const markdown = read.get('SKILL.md')?.toString('utf8') ?? '';
  // The procedure is what SKILL.md says below its name and description (and the markings line an export writes).
  const procedure = markdown.replace(/^---\n[\s\S]*?\n---\n\n?/, '').replace(/^Markings: [^\n]*\n\n/, '').replace(/\n$/, '');
  if (procedure.length > 100_000) throw refused('SKILL.md is longer than a procedure may be');

  const templates = new Map<string, Buffer>();
  for (const t of parsed.templates) {
    const body = read.get(t.path);
    if (body === undefined) throw refused(`skill.json names ${t.path}, which the folder does not hold`);
    if (body.length === 0) throw refused(`${t.path} is empty`);
    if (sha256(body).toString('hex') !== t.sha256) throw refused(`${t.path} is not the file skill.json says it is`);
    templates.set(t.path, body);
  }
  for (const d of Array.isArray(parsed.definition['deliverables']) ? parsed.definition['deliverables'] as Record<string, unknown>[] : []) {
    const path = d?.['template'];
    if (typeof path === 'string' && !templates.has(path)) throw refused(`a deliverable's template, ${path}, is not in the folder`);
  }
  return { manifest: parsed, procedure, templates };
}

// ----------------------------------------------------------------------------- export and import

export async function exportSkillPackage(deps: WorkspaceDeps, ctx: Keyed, skillId: string, input: { version?: number | undefined; folderId?: string | undefined })
  : Promise<{ file: FileView; version: number; templates: number }> {
  const me = member(ctx);
  await demand(deps, ctx, { permission: 'skill.save' });
  const { skill, row, files } = await inTransaction(deps.databases.pool('control'), me.request, async (db) => {
    const found = await loadSkill(db, skillId);
    const version = input.version ?? found.approvedVersion;
    return {
      skill: found,
      row: version === null ? undefined : await skillVersionRepo.findVersion(db, skillId, version),
      files: await skillFileRepo.listForSkill(db, skillId),
    };
  }, { readOnly: true });
  if (row === undefined || (row.state !== 'approved' && row.state !== 'superseded')) {
    throw new AppError('validation', 'a skill is exported from a version someone approved', { code: 'workspace.skill_package_needs_approved' });
  }
  const options = { request: ctx.request, correlationId: ctx.correlationId };
  const inputs = [{ node: { kind: 'skill_version' as const, refId: skillId, version: row.id }, relation: 'exported_from' as const }];
  const { markings } = await deps.services.call(previewExportMarkings, { body: { inputs, carriedMarkingIds: [] } }, options);
  const { zip, templates } = writeSkillPackage({
    name: skill.name, description: skill.description, version: row.version, changeNote: row.changeNote, procedure: row.procedure,
    definition: row.definition as Record<string, unknown>, markings: markings.map((m) => m.name),
    files: files.map((f) => ({ id: f.id, name: f.name, bytes: f.bytes })), exportedAt: new Date().toISOString(),
  });
  const file = await deps.services.call(createExport, {
    body: {
      name: `${skill.name.slice(0, 180)}.silo-skill.zip`, contentType: 'application/zip', content: zip.toString('base64'),
      source: { kind: 'skill_package', skillVersionId: row.id }, ...(input.folderId === undefined ? {} : { folderId: input.folderId }),
      inputs, printedMarkingIds: markings.map((m) => m.id), carriedMarkingIds: [], fieldPolicies: [], connectionIds: [],
    },
  }, { ...options, idempotencyKey: `workspace.skill_package.${ctx.idempotencyKey ?? row.id}` });
  await inTransaction(deps.databases.pool('control'), me.request, (db) => recordEvent(db, me, ctx.correlationId, {
    event: 'skill_package_exported', resource: { type: 'skill', id: skillId }, detail: { version: row.version, file_id: file.id, templates },
  }));
  return { file, version: row.version, templates };
}

export async function importSkillPackage(deps: WorkspaceDeps, ctx: Keyed, input: { contentBase64: string; name?: string | undefined })
  : Promise<{ skill: SkillView; version: SkillVersionView; templates: number }> {
  const me = member(ctx);
  await demand(deps, ctx, { permission: 'skill.save' });
  const pkg = await readSkillPackage(Buffer.from(input.contentBase64, 'base64'));
  // Each template read as one added by hand is: a Word or Excel template must be one Silo fills.
  const files = [...pkg.templates].map(([path, bytes]) => {
    const name = path.slice(TEMPLATES.length);
    const contentType = contentTypeOf(name);
    if (contentType.includes('officedocument')) {
      try {
        readTemplate(bytes);
      } catch {
        throw refused(`${path} is not a Word or Excel file Silo can fill`);
      }
    }
    return { id: uuidv7(), path, name, contentType, bytes };
  });
  const definition = withTemplates(pkg.manifest.definition, new Map(files.map((f) => [f.path, f.id])));
  const findings = await findingsOfSkill(deps, ctx, definition);
  const name = input.name ?? pkg.manifest.name;
  const made = await inTransaction(deps.databases.pool('control'), me.request, async (db) => {
    const skill = await skillRepo.insert(db, {
      id: uuidv7(), organisationId: me.organisationId, ownerMembershipId: me.membershipId, name, description: pkg.manifest.description, origin: 'import',
    });
    for (const f of files) {
      await skillFileRepo.insert(db, {
        id: f.id, organisationId: me.organisationId, skillId: skill.id, name: f.name, contentType: f.contentType, bytes: f.bytes,
        sha256: sha256(f.bytes).toString('hex'), createdBy: me.membershipId,
      });
    }
    const version = await skillVersionRepo.insert(db, {
      id: uuidv7(), organisationId: me.organisationId, skillId: skill.id, version: 1, procedure: pkg.procedure, definition: definition as never,
      findings: findings as never, origin: 'import',
      changeNote: `Imported from version ${pkg.manifest.version} of ${pkg.manifest.name}${pkg.manifest.changeNote === null ? '' : `: ${pkg.manifest.changeNote}`}`.slice(0, 2_000),
      authoredBy: me.membershipId,
    });
    await recordEvent(db, me, ctx.correlationId, {
      event: 'skill_package_imported', resource: { type: 'skill', id: skill.id },
      detail: { source_version: pkg.manifest.version, templates: files.length, findings: findings.length },
    });
    return { skill: skillView(skill, version), version: versionView(version) };
  });
  return { ...made, templates: files.length };
}
