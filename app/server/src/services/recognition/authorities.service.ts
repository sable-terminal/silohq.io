// Which system decides where systems disagree (ENG-831, spec 23.4): Silo proposes, a person decides. Asked for a type,
// recognition reads its objects through the executor as the person asking (their access, the engine's bounds, values
// merged as any query merges them), and for each property its systems disagree on works out the system whose value to
// use, with its evidence:
//
//   agreement  where a third system holds the property, the system that agrees with most of the others in most
//              disputes;
//   writing    otherwise, the system whose values are written the way most of the type's decided values of the
//              property are (the kinds of word they are made of, or their case), where that differs clearly;
//   home       otherwise, the system the type was first made from, which the others joined; said as the weak reason
//              it is.
//
// Arithmetic only, no model: the same objects give the same proposal. Resolution words it, leaves alone what is decided
// or already asked, and keeps the rest for someone other than the asker to approve (proposeFieldAuthorities).

import type { CallOutput } from '../../contracts/endpoint.contract.ts';
import { readResultPage, runPlan, type ResultObject } from '../../contracts/executor/result.contract.ts';
import type { ObjectTypeView } from '../../contracts/ontology/manifest.contract.ts';
import type { suggestFieldAuthorities } from '../../contracts/recognition/authority.contract.ts';
import { proposeFieldAuthorities, type AuthorityEvidence, type FieldAuthoritySuggestion } from '../../contracts/resolution/proposal.contract.ts';
import { AppError } from '../../utils/errors.util.ts';
import { demand, readManifest, typeOf, type Context, type RecognitionDeps } from './deps.service.ts';

/**
 * A writing's shape: the kinds of word it is made of, whatever their number or length. A word is
 * C (capitalised), U (capitals), L (lower case) or its runs of letters and digits ("UD" for GB703);
 * a space is ␣ and other characters stand as themselves. "Brennard Cranes Ltd" is "C ␣", "BRENNARD
 * CRANES LIMITED" is "U ␣", "GB703 5547 34" is "D UD ␣" and "GB703554734" is "UD".
 */
export function writingShape(value: string): string {
  const tokens = value.trim().split(/(\s+|[^\p{L}\p{N}\s])/u).filter((w) => w !== '').map((w) => {
    if (/^\s+$/.test(w)) return '␣';
    if (!/^[\p{L}\p{N}]+$/u.test(w)) return w;
    let shape = '';
    for (const ch of w) {
      const c = /\p{N}/u.test(ch) ? 'D' : /\p{Lu}/u.test(ch) ? 'U' : /\p{Ll}/u.test(ch) ? 'L' : 'A';
      if (!shape.endsWith(c)) shape += c;
    }
    return shape === 'UL' ? 'C' : shape;
  });
  return [...new Set(tokens)].sort().join(' ');
}

/** A writing's case alone: all capitals, all lower case, or mixed; undefined without letters. */
export function caseStyle(value: string): string | undefined {
  const letters = value.replace(/[^\p{L}]/gu, '');
  if (letters === '') return undefined;
  return letters === letters.toUpperCase() ? 'upper' : letters === letters.toLowerCase() ? 'lower' : 'mixed';
}

const textOf = (value: unknown): string | undefined =>
  typeof value === 'string' ? value : typeof value === 'number' || typeof value === 'boolean' ? String(value) : undefined;

/**
 * The proposal for one property from the objects read (pure). Undefined when there is no dispute
 * between two or more systems mapping it, or the shared objects' readings are withheld.
 */
export function recommend(type: ObjectTypeView, apiName: string, objects: readonly ResultObject[]): FieldAuthoritySuggestion | undefined {
  const property = type.properties.find((p) => p.apiName === apiName);
  if (property === undefined) return undefined;
  const mappers = [...new Set(property.mappings.map((m) => m.connectionId))];
  if (mappers.length < 2) return undefined;
  const home = type.contributingObjects.find((co) => mappers.includes(co.connectionId))?.connectionId ?? mappers[0]!;

  // Shared: objects more than one of the property's systems holds.
  const shared = objects.filter((o) => new Set((o.records ?? []).map((r) => r.connectionId).filter((c) => mappers.includes(c))).size > 1);
  const disputes = shared.filter((o) => o.disputed.includes(apiName) && (o.held?.[apiName]?.length ?? 0) > 1);
  if (disputes.length === 0) return undefined;

  // How the type's decided values are written: each shape's share.
  const decided = objects.filter((o) => !o.disputed.includes(apiName) && !o.masked.includes(apiName) && !o.redacted.includes(apiName))
    .map((o) => textOf(o.values[apiName])).filter((t): t is string => t !== undefined && t.trim() !== '');
  // "The way the rest are written": the finest of shape or case that most of them (three in five) share.
  const usualBy = (classify: (t: string) => string | undefined) => {
    const counts = new Map<string, number>();
    for (const t of decided) {
      const c = classify(t);
      if (c !== undefined) counts.set(c, (counts.get(c) ?? 0) + 1);
    }
    const commonest = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
    return commonest !== undefined && decided.length >= 5 && commonest[1] / decided.length >= 0.6 ? commonest[0] : undefined;
  };
  const byShape = usualBy(writingShape);
  const classify = byShape !== undefined ? writingShape : caseStyle;
  const usual = byShape ?? usualBy(caseStyle);

  const systems = new Map(mappers.map((c) => [c, { connectionId: c, holds: 0, writtenAsTheRest: 0, agreesWithOthers: 0, home: c === home }]));
  let thirds = 0;
  for (const o of disputes) {
    const held = o.held![apiName]!.filter((h) => systems.has(h.connectionId));
    const byConnection = new Map<string, string[]>();
    for (const h of held) byConnection.set(h.connectionId, [...byConnection.get(h.connectionId) ?? [], JSON.stringify(h.value)]);
    // Which values most systems hold: a system agrees with the others where its value is held by more systems than any other value.
    const support = new Map<string, number>();
    for (const values of byConnection.values()) for (const v of new Set(values)) support.set(v, (support.get(v) ?? 0) + 1);
    const top = Math.max(...support.values());
    const leaders = [...support.entries()].filter(([, n]) => n === top);
    const decisive = byConnection.size >= 3 && leaders.length === 1 && top >= 2;
    if (decisive) thirds += 1;
    for (const [connectionId, values] of byConnection) {
      const s = systems.get(connectionId)!;
      s.holds += 1;
      if (decisive && values.includes(leaders[0]![0])) s.agreesWithOthers += 1;
      const text = textOf(held.find((h) => h.connectionId === connectionId)?.value);
      if (usual !== undefined && text !== undefined && classify(text) === usual) s.writtenAsTheRest += 1;
    }
  }

  const list = [...systems.values()].filter((s) => s.holds > 0 || s.home);
  if (list.length < 2) return undefined;
  // The system scoring highest; where several do and some score less, the type's first among them (two agreeing against a third).
  const best = (score: (s: typeof list[number]) => number) => {
    const top = Math.max(...list.map(score));
    const leaders = list.filter((s) => score(s) === top);
    if (leaders.length === list.length) return undefined;
    return leaders.find((s) => s.home) ?? leaders[0]!;
  };
  const rate = (n: number, of: number) => (of === 0 ? 0 : n / of);
  let winner: typeof list[number] | undefined;
  let basis: AuthorityEvidence['basis'] = 'home';
  // Agreement: a third system settles most disputes for one of them.
  if (thirds * 2 > disputes.length) {
    winner = best((s) => s.agreesWithOthers);
    if (winner !== undefined) basis = 'agreement';
  }
  // Writing: one system writes it the usual way clearly more often (by a fifth of its disputes or more).
  if (winner === undefined && usual !== undefined) {
    const sorted = [...list].sort((a, b) => rate(b.writtenAsTheRest, b.holds) - rate(a.writtenAsTheRest, a.holds));
    if (rate(sorted[0]!.writtenAsTheRest, sorted[0]!.holds) - rate(sorted[1]!.writtenAsTheRest, sorted[1]!.holds) >= 0.2) {
      winner = sorted[0]!;
      basis = 'writing';
    }
  }
  winner ??= systems.get(home)!;
  return {
    propertyIdentityId: property.identityId, winningConnectionId: winner.connectionId,
    evidence: { shared: shared.length, disputed: disputes.length, compared: usual === undefined ? 0 : decided.length, systems: list, basis },
  };
}

/** Reads the type as the person asking and has resolution keep a proposal for each property its systems disagree on. */
export async function suggest(deps: RecognitionDeps, ctx: Context, objectTypeId: string): Promise<CallOutput<typeof suggestFieldAuthorities>> {
  await demand(deps, ctx, 'ontology.propose', { type: 'object_type', id: objectTypeId });
  const manifest = await readManifest(deps, ctx);
  const type = typeOf(manifest, objectTypeId);
  const candidates = type.properties.filter((p) => p.computedFunctionVersionId === null && new Set(p.mappings.map((m) => m.connectionId)).size > 1);
  if (candidates.length === 0 || type.contributingObjects.length < 2) return { proposals: [], skipped: [], objects: 0, shared: 0 };

  // The type's objects, merged as any query merges them, as the person asking.
  const call = { request: ctx.request, correlationId: ctx.correlationId };
  const out = await deps.services.call(runPlan, {
    body: {
      plan: {
        schemaVersion: '1', ontologyVersionId: manifest.version.id, nodes: [{ objectTypeId, filters: [] }], hops: [],
        select: candidates.map((p) => ({ node: 0, property: p.identityId })), sort: [],
      },
      parameters: {}, trigger: 'structured', references: true, useCache: false,
    },
  }, call);
  if (out.outcome === 'refusal') {
    throw new AppError('bounds', `Silo could not read the ${type.pluralName.toLowerCase()} to compare them: ${out.refusal.reason}`, {
      code: 'recognition.suggest_unreadable', details: { refusal: out.refusal.code },
    });
  }
  const objects: ResultObject[] = [...out.result.page.objects];
  for (let page = 1; page < out.result.page.count; page += 1) {
    objects.push(...(await deps.services.call(readResultPage, { params: { queryId: out.result.queryId, page } }, call)).objects);
  }
  const shared = objects.filter((o) => new Set((o.records ?? []).map((r) => r.connectionId)).size > 1).length;
  const suggestions = candidates.map((p) => recommend(type, p.apiName, objects)).filter((s): s is FieldAuthoritySuggestion => s !== undefined);
  if (suggestions.length === 0) return { proposals: [], skipped: [], objects: objects.length, shared };
  const kept = await deps.services.call(proposeFieldAuthorities, { body: { objectTypeId, suggestions } }, call);
  return { ...kept, objects: objects.length, shared };
}
