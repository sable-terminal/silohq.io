// Skills (8 Dec 2026; docs/siloWorkProgramme.doc.md J2, J3): how a piece of work is done, kept, versioned and run.
//
// A skill is a procedure in words (SKILL.md, for people and for Silo's AI) and a definition Silo runs exactly:
// - inputs: the tables (a spreadsheet or CSV, by its columns' headers as written), values and documents a person gives;
// - items: what the deliverable is about, one per row of one of the tables (each component in a production sheet);
// - fields: every value the deliverable holds for each item, each with where it must come from (a column of the input,
//   a property of a record in a connected system found by keys, a rule over other fields, a person, or Silo's AI reading
//   a text, which is never trusted unchecked) and the rules it must pass;
// - checks across an item's fields, and a comparison with a reference (as built against as designed);
// - deliverables: spreadsheets and documents, from the person's own templates (filled exactly: utils/officeTemplate) or
//   plain, holding the fields named.
// Every name a definition holds is the organisation's (API names of types and properties): what is found is found by
// them, as the person running it may see it. A run keeps where each value came from and why one is flagged.

import { z } from 'zod';

export const SKILL_SCHEMA_VERSION = '1';
export const FIELD_TYPES = ['text', 'number', 'date', 'boolean'] as const;
export type FieldType = (typeof FIELD_TYPES)[number];

const key = z.string().regex(/^[a-z][a-z0-9_]{0,63}$/, 'lower snake case, at most 64 characters');
const label = z.string().trim().min(1).max(120);
const cel = z.string().trim().min(1).max(2_000);
const name = z.string().trim().min(1).max(200);

export const skillInput = z.discriminatedUnion('kind', [
  /** A spreadsheet or CSV the person gives: its first sheet's header row, its rows below. */
  z.strictObject({
    kind: z.literal('table'), key, label, required: z.boolean(),
    columns: z.array(z.strictObject({ key, header: name, type: z.enum(FIELD_TYPES), required: z.boolean() })).min(1).max(100),
  }),
  /** One value the person gives when they run it (a board number, a date). */
  z.strictObject({ kind: z.literal('value'), key, label, type: z.enum(FIELD_TYPES), required: z.boolean(), options: z.array(name).max(100).optional() }),
  /** A document the person gives, read as text where a field reads it. */
  z.strictObject({ kind: z.literal('document'), key, label, required: z.boolean() }),
]);
export type SkillInput = z.infer<typeof skillInput>;

/**
 * A record each item needs from a connected system, found once by its keys and read by every field that names it, so all
 * of an item's values from one record come from the same record. Exactly one record, or the item's fields from it are
 * flagged: none found, or several (never chosen silently; latest: the one whose orderBy property is greatest, said in the
 * evidence, and flagged where two are equally latest). A person may choose among the records found.
 */
export const skillLookup = z.strictObject({
  key, label, objectType: name,
  match: z.array(z.strictObject({ property: name, field: key })).min(1).max(4),
  choose: z.enum(['only', 'latest']).default('only'), orderBy: name.optional(),
});
export type SkillLookup = z.infer<typeof skillLookup>;

/** Where a field's value must come from. AI reading text is always checked or confirmed. */
export const fieldSource = z.discriminatedUnion('kind', [
  /** A column of the items' table, this item's row. */
  z.strictObject({ kind: z.literal('column'), column: key }),
  /** One of the run's value inputs, the same for every item. */
  z.strictObject({ kind: z.literal('value'), input: key }),
  /** A property of the record one of the skill's lookups found for the item. */
  z.strictObject({ kind: z.literal('record'), lookup: key, property: name }),
  /** Worked out from the item's other fields (item.<field>) and the run's values (values.<input>): CEL. */
  z.strictObject({ kind: z.literal('rule'), cel }),
  /** Entered by a person when they review the run. */
  z.strictObject({ kind: z.literal('person') }),
  z.strictObject({ kind: z.literal('constant'), value: z.union([z.string().max(2_000), z.number(), z.boolean()]) }),
  /** Silo's AI reads it from a text field of the item, as told: marked as read by AI, confirmed by a person or a rule. */
  z.strictObject({ kind: z.literal('read'), from: key, instruction: z.string().trim().min(1).max(500) }),
]);
export type FieldSource = z.infer<typeof fieldSource>;

export const skillField = z.strictObject({
  key, label, type: z.enum(FIELD_TYPES), required: z.boolean(),
  source: fieldSource,
  /** CEL over value (this field's), item.<field> and values.<input>: each must hold, or the value is flagged. */
  rules: z.array(z.strictObject({ cel, message: z.string().trim().min(1).max(300) })).max(10).default([]),
  description: z.string().max(1_000).optional(),
});
export type SkillField = z.infer<typeof skillField>;

/** A check across an item's fields (CEL over item.<field>, values.<input>): where it does not hold, the item is flagged. */
export const skillCheck = z.strictObject({
  key, label, cel, message: z.string().trim().min(1).max(300),
  /** block: the item cannot be approved as it is; review: a person decides. */
  severity: z.enum(['block', 'review']),
});

/**
 * The items compared with a reference table (as built against as designed): each item matched to the reference's row
 * whose columns equal its fields on every key; each compared field that differs, each item with no reference row and
 * each reference row with no item, flagged.
 */
export const skillComparison = z.strictObject({
  label, against: key,
  on: z.array(z.strictObject({ field: key, column: key })).min(1).max(4),
  compare: z.array(z.strictObject({ field: key, column: key })).min(1).max(60),
  /** Text compared ignoring case and surrounding spaces. */
  ignoreCase: z.boolean().default(true),
});

/** What a deliverable's one-value placeholders are filled with: a value input, a person at review, a run fact or a constant. */
export const deliverableValue = z.strictObject({
  key,
  from: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('value'), input: key }),
    z.strictObject({ kind: z.literal('person'), label }),
    /** today; items, flagged and decided: counts; prepared_by: the person who ran it; skill and version. */
    z.strictObject({ kind: z.literal('fact'), fact: z.enum(['today', 'items', 'flagged', 'decided', 'prepared_by', 'skill', 'version']) }),
    z.strictObject({ kind: z.literal('constant'), value: z.string().max(2_000) }),
  ]),
});

export const skillDeliverable = z.strictObject({
  key, name: label, kind: z.enum(['spreadsheet', 'document']),
  /**
   * The person's own Word or Excel template (one of the skill's own files): {{items.<field>}} in a repeated row,
   * {{flags.<item_label|field|message|decision>}} for what was flagged, {{<value>}} for a one-value placeholder, and
   * {{markings}} where what it holds is marked (a template with no place for them is refused when it would be). Absent, a
   * spreadsheet of the columns named, one row per item.
   */
  template: z.uuid().optional(),
  columns: z.array(key).max(100).optional(),
  values: z.array(deliverableValue).max(100).default([]),
});
export type SkillDeliverable = z.infer<typeof skillDeliverable>;

/**
 * Where a published Action's parameter comes from: a field of the item, a value the person gave, a constant, or a
 * deliverable produced (its name, or its bytes as base64 for an Action type that sends a document to a system).
 */
export const publishParameter = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('field'), field: key }),
  z.strictObject({ kind: z.literal('value'), input: key }),
  z.strictObject({ kind: z.literal('constant'), value: z.union([z.string().max(2_000), z.number(), z.boolean()]) }),
  z.strictObject({ kind: z.literal('deliverable'), deliverable: key, part: z.enum(['content', 'name']) }),
]);

/**
 * Results published to a system through one of the organisation's Action types, once the work is produced: proposed as
 * the person, each governed as any Action is (its policy, approvals, verification and undo). Never run unapproved.
 */
export const skillPublish = z.strictObject({
  key, label,
  /** The Action type by its API name: confirmed in the organisation. */
  actionType: z.string().regex(/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)*$/).max(120),
  /** item: one Action for each item kept; work: one for the whole piece of work. */
  per: z.enum(['item', 'work']).default('item'),
  /** The record the Action changes: the one this lookup found for the item. Absent: the Action creates. */
  target: key.optional(),
  parameters: z.record(z.string().regex(/^[a-z][a-z0-9_]{0,62}$/), publishParameter).default({}),
});
export type SkillPublish = z.infer<typeof skillPublish>;

export const skillDefinition = z.strictObject({
  schemaVersion: z.literal(SKILL_SCHEMA_VERSION),
  inputs: z.array(skillInput).min(1).max(20),
  /** The table whose rows are the items, and the field that names each item to a person (a component number). */
  items: z.strictObject({ from: key, label: key }),
  lookups: z.array(skillLookup).max(30).default([]),
  fields: z.array(skillField).min(1).max(150),
  checks: z.array(skillCheck).max(50).default([]),
  comparison: skillComparison.optional(),
  deliverables: z.array(skillDeliverable).min(1).max(10),
  publish: z.array(skillPublish).max(10).default([]),
});
export type SkillDefinition = z.infer<typeof skillDefinition>;
export type SkillDefinitionInput = z.input<typeof skillDefinition>;

export const skillFinding = z.object({ path: z.string(), message: z.string() });
export type SkillFinding = z.infer<typeof skillFinding>;
