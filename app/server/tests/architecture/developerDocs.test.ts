// Developer Mode's guides (DM10, ENG-731) as Silo shows them (app/web/src/help/developerDocs.generated.ts) are the
// current docs/developer/*.guide.md: a guide changed, added or removed fails here until it is regenerated
// (node src/scripts/developerDocs.script.ts in app/server). What their runnable blocks do is checked against a cell
// by tests/services/developerDocs.test.ts.

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { DEVELOPER_DOCS_FILE, developerDocs, guides, parseGuide } from '../../src/scripts/developerDocs.script.ts';

test('the guides Silo shows are docs/developer\'s current ones', async () => {
  const current = await readFile(DEVELOPER_DOCS_FILE, 'utf8').catch(() => '');
  assert.ok(current === developerDocs(), 'regenerate them: node src/scripts/developerDocs.script.ts in app/server');
});

test('every guide has a title, and its runnable blocks are found and shown as plain code', () => {
  const all = guides();
  assert.ok(all.length >= 9);
  for (const guide of all) {
    assert.ok(guide.title.length > 0, guide.id);
    assert.ok(!/^```\S+ runnable/m.test(guide.markdown), `${guide.id}: "runnable" is taken out of what is shown`);
  }
  assert.ok(all.reduce((n, g) => n + g.runnable.length, 0) >= 10, 'the guides carry runnable examples');

  const parsed = parseGuide('x', '# A guide\n\nText.\n\n```sh runnable\necho one\n```\n\n```ts\nconst shown = 1;\n```\n');
  assert.equal(parsed.title, 'A guide');
  assert.deepEqual(parsed.runnable, [{ language: 'sh', code: 'echo one\n' }]);
  assert.equal(parsed.markdown, 'Text.\n\n```sh\necho one\n```\n\n```ts\nconst shown = 1;\n```\n');
  assert.throws(() => parseGuide('x', 'No title\n'), /first line/);
  assert.throws(() => parseGuide('x', '# T\n```go runnable\n```\n'), /runnable/);
  assert.throws(() => parseGuide('x', '# T\n```sh\nopen\n'), /not closed/);
});
