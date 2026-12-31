// Apps drafted by Silo's AI (8 Dec 2026), end to end against the stand-in model: a new app from a description, built
// in the background as the person who asked (their vocabulary only, names and never a record), corrected once where a
// name was wrong, saved as the app's first draft and named; a change asked for, made from the draft as it stood and
// undone; and refused where the draft moved since it was read. An organisation that turns custom pieces off (ENG-569)
// has none drawn, none passed for review, and none written by its AI. Real processes: compile (the asker's vocabulary),
// model-gateway, metering, actions, ontology, studio.

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { approveVersion, createApp, getApp, getAppVersion, openAppBranch, saveDraft, submitForReview } from '../../src/contracts/studio/app.contract.ts';
import { createObjectViewLayout } from '../../src/contracts/studio/layout.contract.ts';
import { askToChangeApp, draftApp, listAppDrafting, undoAppDrafting, type AppDraftingView } from '../../src/contracts/studio/drafting.contract.ts';
import { renderAppPiece } from '../../src/contracts/studio/piece.contract.ts';
import { getStudioSettings, setCustomPieces } from '../../src/contracts/studio/settings.contract.ts';
import { service as compileService } from '../../src/routes/compile/index.route.ts';
import { service as studioService } from '../../src/routes/studio/index.route.ts';
import { sleep } from '../../src/utils/time.util.ts';
import { startRecognitionCell, SUPPLIERS, type RecognitionCell } from './recognition.helper.ts';

let r: RecognitionCell;
let appId: string;

before(async () => {
  r = await startRecognitionCell([{ definition: compileService, name: 'compile' }, { definition: studioService, name: 'studio' }],
    { standInRoles: ['compile', 'compile_advanced'] });
});

after(async () => {
  await r?.close();
});

/** The request once Silo has finished with it. */
async function finished(id: string, forApp = appId): Promise<AppDraftingView> {
  for (let i = 0; i < 150; i += 1) {
    const found = (await r.gateway.call(listAppDrafting, { params: { appId: forApp } }, r.cell.as(r.root))).drafting.find((d) => d.id === id)!;
    if (found.state !== 'queued' && found.state !== 'working') return found;
    await sleep(200);
  }
  throw new Error('the drafting request did not finish');
}

const board = (columns: string[]) => ({
  variables: [{ name: 'suppliers', kind: 'objectSet', objectType: 'supplier', filter: 'object.rating > 10' }],
  pages: [{ id: 'board', title: 'Suppliers', widgets: [
    { id: 'how_many', kind: 'metric', grid: [1, 1, 3, 2], title: 'Suppliers', source: 'suppliers', aggregate: 'count' },
    { id: 'table', kind: 'objectTable', grid: [1, 3, 8, 6], title: 'Suppliers rated over ten', source: 'suppliers', columns, selects: 'picked' },
    { id: 'detail', kind: 'objectViewEmbed', grid: [9, 3, 4, 6], title: 'The supplier', source: 'picked' },
  ] }],
  events: [],
});

describe('an app from a description', () => {
  test('drafted in the background from the asker\'s names, corrected once, saved as the first draft and named', async () => {
    // The first answer names a property suppliers do not have; the second is right.
    r.modelReplies.push({ name: 'x', description: '', app: board(['name', 'colour']), assumptions: [], notDone: [] });
    r.modelReplies.push({
      name: 'Supplier ratings', description: 'Suppliers rated over ten, with each one\'s record beside the list.', app: board(['name', 'region', 'rating']),
      assumptions: ['Rated over ten means a rating above 10.'], notDone: [],
    });
    const before = r.modelRequests.length;
    const made = await r.gateway.call(draftApp, { body: { description: 'A board of our best-rated suppliers, where they are, with the record beside it', effort: 'high' } }, r.keyed(r.root));
    appId = made.app.id;
    assert.deepEqual([made.app.name, made.app.generatedBy, made.drafting.mode, made.drafting.state], ['New app', 'ai_builder', 'create', 'queued']);
    const done = await finished(made.drafting.id);
    assert.equal(done.state, 'done', done.failureMessage ?? '');
    assert.deepEqual([done.findings, done.assumptions, done.notDone], [0, ['Rated over ten means a rating above 10.'], []]);

    // Asked twice: the second time told what was wrong, in names.
    const asked = r.modelRequests.slice(before);
    assert.equal(asked.length, 2);
    const system = (n: number) => String(asked[n]!.body.messages[0].content);
    const user = (n: number) => String(asked[n]!.body.messages[1].content);
    assert.match(system(0), /Silo's app builder/);
    assert.match(system(1), /supplier has no property called colour/);
    assert.match(user(0), /best-rated suppliers/);
    assert.match(user(0), /"name":"supplier","properties"/);
    // Names, never a record: no supplier's name, email or registration reached the model.
    for (const s of SUPPLIERS) for (const value of [s.name, s.email, s.reg_no]) if (value !== null) assert.equal(user(0).includes(value), false, value);

    const app = await r.gateway.call(getApp, { params: { appId } }, r.cell.as(r.root));
    assert.deepEqual([app.app.name, app.app.description], ['Supplier ratings', 'Suppliers rated over ten, with each one\'s record beside the list.']);
    const draft = await r.gateway.call(getAppVersion, { params: { appId, version: 1 } }, r.cell.as(r.root));
    assert.deepEqual(draft.findings, []);
    const def = draft.definition as unknown as { variables: Record<string, unknown>; pages: { widgets: { id: string; columns?: string[] }[] }[] };
    assert.deepEqual(def.variables['picked'], { kind: 'selection', objectTypeId: r.type('supplier').id });
    assert.deepEqual(def.pages[0]!.widgets.find((w) => w.id === 'table')!.columns, [r.prop('supplier', 'name'), r.prop('supplier', 'region'), r.prop('supplier', 'rating')]);
  });

  test('a change asked for is made from the draft as it stood, and undone', async () => {
    const draft = await r.gateway.call(getAppVersion, { params: { appId, version: 1 } }, r.cell.as(r.root));
    const changed = board(['name', 'region', 'rating']);
    changed.pages[0]!.widgets.push({ id: 'intro', kind: 'markdown', grid: [4, 1, 9, 2], title: 'About', text: '## {{count:suppliers}} {{label:supplier}} rated over ten' } as never);
    r.modelReplies.push({ name: 'Supplier ratings', description: '', app: changed, assumptions: [], notDone: [] });
    const before = r.modelRequests.length;
    const asked = await r.gateway.call(askToChangeApp, { params: { appId }, body: { request: 'Add a heading saying how many there are', effort: 'medium', lockVersion: draft.lockVersion } }, r.cell.as(r.root));
    const done = await finished(asked.id);
    assert.equal(done.state, 'done', done.failureMessage ?? '');
    assert.equal(done.undoable, true);
    // It read the app as it stood, in names.
    const user = String(r.modelRequests[before]!.body.messages[1].content);
    assert.match(user, /The app as it stands/);
    assert.match(user, /Suppliers rated over ten/);
    const now = await r.gateway.call(getAppVersion, { params: { appId, version: 1 } }, r.cell.as(r.root));
    const intro = (now.definition as unknown as { pages: { widgets: { id: string; text?: string }[] }[] }).pages[0]!.widgets.find((w) => w.id === 'intro');
    assert.equal(intro?.text, `## {{count:suppliers}} {{label:${r.type('supplier').id}}} rated over ten`);

    const undone = await r.gateway.call(undoAppDrafting, { params: { appId, draftingId: asked.id }, body: {} }, r.cell.as(r.root));
    assert.deepEqual(undone.draft.definition, draft.definition);
    assert.equal(undone.drafting.undoable, false);
    await assert.rejects(r.gateway.call(undoAppDrafting, { params: { appId, draftingId: asked.id }, body: {} }, r.cell.as(r.root)), { code: 'studio.drafting_not_undoable' });
  });

  test('a change over a draft that moved since it was read is refused, and no one else asks for one', async () => {
    const draft = await r.gateway.call(getAppVersion, { params: { appId, version: 1 } }, r.cell.as(r.root));
    await assert.rejects(r.gateway.call(askToChangeApp, { params: { appId }, body: { request: 'Make it a map', effort: 'low', lockVersion: draft.lockVersion + 5 } }, r.cell.as(r.root)),
      { code: 'studio.version_stale' });
    await assert.rejects(r.gateway.call(askToChangeApp, { params: { appId }, body: { request: 'Make it a map', effort: 'low', lockVersion: draft.lockVersion } }, r.cell.as(r.viewer)),
      { code: 'studio.app_not_found' });
  });

  test('ENG-841: an answer out of the app\'s shape is asked for again, told where; a custom piece reads object sets only', async () => {
    // The first answer is no app at all; asked again, it is one.
    r.modelReplies.push({ name: 'Suppliers' }, { name: 'Suppliers by rating', description: '', app: board(['name', 'rating']), assumptions: [], notDone: [] });
    const before = r.modelRequests.length;
    const made = await r.gateway.call(draftApp, { body: { description: 'A board of our suppliers by their rating', effort: 'medium' } }, r.keyed(r.root));
    const done = await finished(made.drafting.id, made.app.id);
    assert.equal(done.state, 'done', done.failureMessage ?? '');
    const asked = r.modelRequests.slice(before);
    assert.equal(asked.length, 2, 'asked again once');
    assert.match(String(asked[1]!.body.messages[0].content), /did not match the required structure/);

    // A custom piece reading a selection (what is picked) is found: rows are read of an object set only; the pick reaches it as data.selection.
    const draft = await r.gateway.call(getAppVersion, { params: { appId: made.app.id, version: 1 } }, r.cell.as(r.root));
    const def = structuredClone(draft.definition) as unknown as { pages: { widgets: unknown[] }[] };
    def.pages[0]!.widgets.push({ id: 'cards', kind: 'custom', grid: [1, 9, 6, 4], title: 'Picked', sources: [{ variable: 'picked', properties: [r.prop('supplier', 'name')] }],
      actions: [], code: 'function main(data: unknown) { return { html: \'\', css: \'\' }; }' });
    const saved = await r.gateway.call(saveDraft, { params: { appId: made.app.id }, body: { definition: def as never, lockVersion: draft.lockVersion } }, r.cell.as(r.root));
    assert.ok(saved.findings.some((f) => f.code === 'variable_kind' && f.path.endsWith('.sources.0.variable')), JSON.stringify(saved.findings));

    // ENG-843: a filter is checked as it runs: one reading what a person picked is found, saying what to use instead.
    const def2 = structuredClone(saved.definition) as unknown as { variables: Record<string, Record<string, unknown>> };
    def2.variables['sameRegion'] = { kind: 'objectSet', objectTypeId: r.type('supplier').id,
      filter: { cel: 'picked != null && object.region == picked.region', properties: [r.prop('supplier', 'region')] } };
    const again = await r.gateway.call(saveDraft, { params: { appId: made.app.id }, body: { definition: def2 as never, lockVersion: saved.lockVersion } }, r.cell.as(r.root));
    const filterFinding = again.findings.find((f) => f.path === 'variables.sameRegion.filter.cel');
    assert.match(filterFinding?.message ?? '', /reads picked, which a filter cannot.*objectViewEmbed/, JSON.stringify(again.findings));
  });

  test('a custom piece is drawn in the sandbox for an editor previewing its draft, said where it fails, and for no one else', async () => {
    const input = {
      sources: { suppliers: { columns: [{ name: 'name', label: 'Name', type: 'string' }], rows: [{ id: 's1', values: { name: 'One' } }], total: 1 } },
      selection: {}, actions: [], size: { width: 400, height: 200 }, theme: 'dark' as const,
    };
    const code = 'function main(data: any) { return { html: `<ul>${data.sources.suppliers.rows.map((r: any) => `<li data-select="${r.id}">${data.theme}</li>`).join("")}</ul>`, css: "li { color: var(--accent); }" }; }';
    const drawn = await r.gateway.call(renderAppPiece, { params: { appId, widgetId: 'cards' }, body: { version: 1, code, input } }, r.cell.as(r.root));
    assert.deepEqual(drawn, { outcome: 'drawn', html: '<ul><li data-select="s1">dark</li></ul>', css: 'li { color: var(--accent); }', log: '' });
    const wrong = await r.gateway.call(renderAppPiece, { params: { appId, widgetId: 'cards' }, body: { version: 1, code: 'function main() { return 4; }', input } }, r.cell.as(r.root));
    assert.equal(wrong.outcome, 'failed');
    assert.match((wrong as { message: string }).message, /must return \{ html, css \}/);
    // The saved draft has no piece of that id; and someone who may not edit it previews nothing.
    await assert.rejects(r.gateway.call(renderAppPiece, { params: { appId, widgetId: 'cards' }, body: { version: 1, input } }, r.cell.as(r.root)), { code: 'studio.piece_not_found' });
    await assert.rejects(r.gateway.call(renderAppPiece, { params: { appId, widgetId: 'cards' }, body: { version: 1, code, input } }, r.cell.as(r.viewer)), { code: 'studio.app_not_found' });
  });

  test('custom pieces turned off (ENG-569): none drawn, a draft holding one not passed for review, Silo\'s AI told to write none; on again, drawn', async () => {
    const input = {
      sources: { suppliers: { columns: [{ name: 'name', label: 'Name', type: 'string' }], rows: [{ id: 's1', values: { name: 'One' } }], total: 1 } },
      selection: {}, actions: [], size: { width: 400, height: 200 }, theme: 'light' as const,
    };
    const code = 'function main(data: any) { return { html: `<p>${data.sources.suppliers.total}</p>`, css: "" }; }';
    // Any member reads it; only app.manage across the organisation sets it.
    assert.deepEqual(await r.gateway.call(getStudioSettings, {}, r.cell.as(r.viewer)), { customPieces: true, canChange: false });
    await assert.rejects(r.gateway.call(setCustomPieces, { body: { enabled: false } }, r.cell.as(r.viewer)), { code: 'studio.not_permitted' });
    assert.deepEqual(await r.gateway.call(setCustomPieces, { body: { enabled: false } }, r.cell.as(r.root)), { customPieces: false, canChange: true });
    assert.deepEqual(await r.gateway.call(setCustomPieces, { body: { enabled: false } }, r.cell.as(r.root)), { customPieces: false, canChange: true }, 'set as it is: nothing changes');
    assert.deepEqual(await r.gateway.call(getStudioSettings, {}, r.cell.as(r.viewer)), { customPieces: false, canChange: false });

    // Nothing is drawn, an editor's preview included.
    await assert.rejects(r.gateway.call(renderAppPiece, { params: { appId, widgetId: 'cards' }, body: { version: 1, code, input } }, r.cell.as(r.root)),
      { code: 'studio.custom_pieces_off' });

    // A draft holding one saves, with a finding for it, and is not passed for review.
    const draft = await r.gateway.call(getAppVersion, { params: { appId, version: 1 } }, r.cell.as(r.root));
    const def = structuredClone(draft.definition) as unknown as { variables: Record<string, { kind: string }>; pages: { widgets: unknown[] }[] };
    const set = Object.entries(def.variables).find(([, v]) => v.kind === 'objectSet')![0];
    def.pages[0]!.widgets.push({ id: 'cards', kind: 'custom', grid: [1, 9, 6, 4], title: 'How many', sources: [{ variable: set, properties: [r.prop('supplier', 'name')] }], actions: [], code });
    const saved = await r.gateway.call(saveDraft, { params: { appId }, body: { definition: def as never, lockVersion: draft.lockVersion } }, r.cell.as(r.root));
    assert.deepEqual(saved.findings.map((f) => [f.code, f.path]), [['custom_pieces_off', `pages.0.widgets.${def.pages[0]!.widgets.length - 1}`]]);
    await assert.rejects(r.gateway.call(submitForReview, { params: { appId, version: saved.version }, body: { lockVersion: saved.lockVersion } }, r.cell.as(r.root)),
      { code: 'studio.draft_invalid' });

    // Silo's AI is told to write none, and to say what it could not show without one.
    r.modelReplies.push({ name: 'Supplier ratings', description: '', app: board(['name', 'region', 'rating']), assumptions: [], notDone: ['A gauge needs a custom piece.'] });
    const before = r.modelRequests.length;
    const asked = await r.gateway.call(askToChangeApp, { params: { appId }, body: { request: 'Show how many as a gauge', effort: 'medium', lockVersion: saved.lockVersion } }, r.cell.as(r.root));
    const done = await finished(asked.id);
    assert.equal(done.state, 'done', done.failureMessage ?? '');
    assert.match(String(r.modelRequests[before]!.body.messages[0].content), /Custom pieces are turned off in this organisation: use no widget of the custom kind/);
    const changed = await r.gateway.call(getAppVersion, { params: { appId, version: saved.version } }, r.cell.as(r.root));
    assert.deepEqual(changed.findings, [], 'the piece it was told to replace is gone');

    // On again: drawn, and both changes audited.
    assert.deepEqual(await r.gateway.call(setCustomPieces, { body: { enabled: true } }, r.cell.as(r.root)), { customPieces: true, canChange: true });
    const drawn = await r.gateway.call(renderAppPiece, { params: { appId, widgetId: 'cards' }, body: { version: saved.version, code, input } }, r.cell.as(r.root));
    assert.deepEqual(drawn, { outcome: 'drawn', html: '<p>1</p>', css: '', log: '' });
    const events = await r.cell.migrate.query(
      `select payload->'detail'->>'enabled' as enabled from platform.outbox where organisation_id = $1 and payload->>'event' = 'app_custom_pieces_set' order by seq`, [r.cell.org]);
    assert.deepEqual(events.rows.map((e) => e.enabled), ['false', 'true']);
  });

  describe('changed by asking beyond main\'s draft (ENG-568)', () => {
    const doneFor = async (forApp: string, id: string): Promise<AppDraftingView> => {
      for (let i = 0; i < 150; i += 1) {
        const found = (await r.gateway.call(listAppDrafting, { params: { appId: forApp } }, r.cell.as(r.root))).drafting.find((d) => d.id === id)!;
        if (found.state !== 'queued' && found.state !== 'working') return found;
        await sleep(200);
      }
      throw new Error('the drafting request did not finish');
    };

    test('a branch\'s draft: changed and saved on the branch, main as it was, and undone on the branch', async () => {
      const made = await r.gateway.call(createApp, { body: { name: 'Branch board' } }, r.keyed(r.root));
      const branchApp = made.app.id;
      const first = await r.gateway.call(getAppVersion, { params: { appId: branchApp, version: 1 } }, r.cell.as(r.root));
      r.modelReplies.push({ name: 'Branch board', description: '', app: board(['name', 'rating']), assumptions: [], notDone: [] });
      const named = await r.gateway.call(askToChangeApp, { params: { appId: branchApp }, body: { request: 'Show suppliers rated over ten', effort: 'low', lockVersion: first.lockVersion } }, r.cell.as(r.root));
      assert.equal((await doneFor(branchApp, named.id)).state, 'done');
      const draft = await r.gateway.call(getAppVersion, { params: { appId: branchApp, version: 1 } }, r.cell.as(r.root));
      const review = await r.gateway.call(submitForReview, { params: { appId: branchApp, version: 1 }, body: { lockVersion: draft.lockVersion } }, r.cell.as(r.root));
      await r.gateway.call(approveVersion, { params: { appId: branchApp, version: 1 }, body: { lockVersion: review.lockVersion } }, r.cell.as(r.editor));
      const opened = await r.gateway.call(openAppBranch, { params: { appId: branchApp }, body: { name: 'regions' } }, r.cell.as(r.root));
      const branch = opened.branch;
      const onBranch = opened.draft;
      const branchDraft = await r.gateway.call(getAppVersion, { params: { appId: branchApp, version: onBranch.version } }, r.cell.as(r.root));

      r.modelReplies.push({ name: 'Branch board', description: '', app: board(['name', 'rating', 'region']), assumptions: [], notDone: [] });
      const asked = await r.gateway.call(askToChangeApp, { params: { appId: branchApp }, body: { request: 'Add the region', effort: 'low', lockVersion: branchDraft.lockVersion, branchId: branch.id } }, r.cell.as(r.root));
      assert.equal(asked.branchId, branch.id);
      const done = await doneFor(branchApp, asked.id);
      assert.equal(done.state, 'done', done.failureMessage ?? '');
      assert.equal(done.undoable, true);
      const columnsOf = (def: unknown) => ((def as { pages: { widgets: { id: string; columns?: string[] }[] }[] }).pages[0]!.widgets.find((w) => w.id === 'table')!.columns ?? []).length;
      const changed = await r.gateway.call(getAppVersion, { params: { appId: branchApp, version: onBranch.version } }, r.cell.as(r.root));
      assert.equal(columnsOf(changed.definition), 3, 'the branch\'s draft has the region');
      const published = await r.gateway.call(getAppVersion, { params: { appId: branchApp, version: 1 } }, r.cell.as(r.root));
      assert.equal(columnsOf(published.definition), 2, 'main as it was');

      const undone = await r.gateway.call(undoAppDrafting, { params: { appId: branchApp, draftingId: asked.id }, body: {} }, r.cell.as(r.root));
      assert.equal(columnsOf(undone.draft.definition), 2, 'put back on the branch');
      await assert.rejects(r.gateway.call(askToChangeApp, { params: { appId: branchApp }, body: { request: 'Again', effort: 'low', lockVersion: 1, branchId: branch.id } }, r.cell.as(r.root)),
        { code: 'studio.version_stale' });
    });

    test('an object view layout: changed by asking, the AI told it is one page about the object being viewed', async () => {
      const made = await r.gateway.call(createObjectViewLayout, { body: { objectTypeId: r.type('supplier').id, name: 'Supplier page' } }, r.keyed(r.root));
      r.modelReplies.push({
        name: 'Supplier page', description: '', assumptions: [], notDone: [],
        app: {
          variables: [{ name: 'object', kind: 'selection', objectType: 'supplier' }],
          pages: [{ id: (made.draft.definition as unknown as { pages: { id: string }[] }).pages[0]!.id, title: 'Supplier', widgets: [
            { id: 'facts', kind: 'propertyList', grid: [1, 1, 12, 4], title: 'At a glance', source: 'object', properties: ['name', 'region'] },
          ] }],
          events: [],
        },
      });
      const before = r.modelRequests.length;
      const asked = await r.gateway.call(askToChangeApp, { params: { appId: made.app.id }, body: { request: 'Just the name and region at a glance', effort: 'low', lockVersion: made.draft.lockVersion } }, r.cell.as(r.root));
      const done = await doneFor(made.app.id, asked.id);
      assert.equal(done.state, 'done', done.failureMessage ?? '');
      assert.match(String(r.modelRequests[before]!.body.messages[1].content), /This is an object view layout/);
      const now = await r.gateway.call(getAppVersion, { params: { appId: made.app.id, version: made.draft.version } }, r.cell.as(r.root));
      assert.ok((now.definition as unknown as { pages: { widgets: { id: string }[] }[] }).pages[0]!.widgets.some((w) => w.id === 'facts'));
    });
  });
});

