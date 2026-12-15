// ENG-629: sandboxed code never runs in a service process. Only the sandbox runner (sandboxRunner.ts, through
// utils/sandboxRunner.util.ts) loads the module that runs code (utils/sandboxHost.util.ts); everything else reaches
// it through utils/sandbox.util.ts, which hands each run to a runner. And the runner loads only what its child's
// permission flags let it read (RUNNER_FLAGS), so the two cannot drift apart.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { RUNNER_FLAGS } from '../../src/utils/sandbox.util.ts';
import { all, resolveImport, SRC } from './source.helper.ts';

const HOST = 'utils/sandboxHost.util.ts';
const RUNNER = 'utils/sandboxRunner.util.ts';
const WORKER = 'utils/sandboxWorker.util.ts';

/** The relative modules a file loads at run time: `import type` is erased, so it loads nothing. */
const valueImports = (file: string, source: string): string[] =>
  [...source.matchAll(/^(?:import|export)\s+(type\s+)?[^'";]*?from\s+'(\.[^']+)'|import\(\s*'(\.[^']+)'\s*\)/gm)]
    .filter((m) => m[1] === undefined)
    .map((m) => resolveImport(file, m[2] ?? m[3]!));

test('only the runner loads the code that runs sandboxed code; services reach it through sandbox.util', () => {
  const loaders = (target: string): string[] => all.filter(({ file, source }) => valueImports(file, source).includes(target)).map(({ file }) => file);
  assert.deepEqual(loaders(HOST), [RUNNER]);
  assert.deepEqual(loaders(RUNNER), []);
  // The worker is started by the host from its file, never imported.
  assert.deepEqual(loaders(WORKER), []);
});

test('the runner loads only what its permission flags let it read', () => {
  const entry = readFileSync(path.join(SRC, '..', 'sandboxRunner.ts'), 'utf8');
  assert.deepEqual(valueImports('../sandboxRunner.ts', entry).map((f) => f.replace(/^\.\.\/src\//, '')), [RUNNER]);
  const loaded = new Set<string>();
  const visit = (file: string): void => {
    if (loaded.has(file)) return;
    loaded.add(file);
    const source = all.find((f) => f.file === file)?.source;
    assert.ok(source !== undefined, `${file} is not under src`);
    for (const next of valueImports(file, source)) visit(next);
  };
  visit(RUNNER);
  visit(WORKER);
  const readable = RUNNER_FLAGS.filter((f) => f.startsWith('--allow-fs-read=')).map((f) => f.slice('--allow-fs-read='.length));
  for (const file of loaded) assert.ok(readable.includes(path.join(SRC, file)), `the runner loads ${file}, which its flags do not let it read`);
  // And it is granted nothing else that reaches out.
  assert.deepEqual(RUNNER_FLAGS.filter((f) => /^--allow-(net|child-process|addons|wasi|inspector|fs-write)/.test(f)), []);
});
