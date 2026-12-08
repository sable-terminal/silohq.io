// Apps drafted by Silo's AI (8 Dec 2026), end to end against the stand-in model: a new app from a description, built
// in the background as the person who asked (their vocabulary only, names and never a record), corrected once where a
// name was wrong, saved as the app's first draft and named; a change asked for, made from the draft as it stood and
// undone; and refused where the draft moved since it was read. Real processes: compile (the asker's vocabulary),
// model-gateway, metering, actions, ontology, studio.

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { getApp, getAppVersion } from '../../src/contracts/studio/app.contract.ts';
import { askToChangeApp, draftApp, listAppDrafting, undoAppDrafting, type AppDraftingView } from '../../src/contracts/studio/drafting.contract.ts';
import { renderAppPiece } from '../../src/contracts/studio/piece.contract.ts';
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
async function finished(id: string): Promise<AppDraftingView> {
  for (let i = 0; i < 150; i += 1) {
    const found = (await r.gateway.call(listAppDrafting, { params: { appId } }, r.cell.as(r.root))).drafting.find((d) => d.id === id)!;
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
});
