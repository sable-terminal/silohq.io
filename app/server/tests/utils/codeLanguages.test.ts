// ENG-624: the code languages wherever code is written. Every language's starter for a pipeline's code step and for a
// code function runs as given and does what it says; a pipeline's code step takes any of them, and names a compile
// error and a missing main in its language's terms. The compiled languages need the container tier on Docker.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { after, before, describe, test } from 'node:test';
import { pipelineStep } from '../../src/contracts/workspace/pipeline.contract.ts';
import { FUNCTION_CODE_LANGUAGES } from '../../src/contracts/ontology/manifest.contract.ts';
import { runStepsWith, StepError, type Compile, type Table } from '../../src/services/workspace/pipelineEngine.service.ts';
import { BLOCK_STARTERS, CODE_LANGUAGES, COMPILED_LANGUAGES, FUNCTION_STARTERS, LANGUAGE_HINTS, LANGUAGE_NAMES, STEP_STARTERS, type CodeLanguage } from '../../src/utils/codeLanguages.util.ts';
import { stopComputeTier, useComputeTier } from '../../src/utils/computeTier.util.ts';
import { runSandboxed, stopSandboxRunner } from '../../src/utils/sandbox.util.ts';

const imageHere = (image: string): boolean => spawnSync('docker', ['image', 'inspect', image], { stdio: 'ignore' }).status === 0;
const ready = spawnSync('docker', ['version'], { stdio: 'ignore' }).status === 0 && imageHere('silo-compute-python:dev') && imageHere('silo-compute-toolchains:dev');
const runnable: readonly CodeLanguage[] = ready ? CODE_LANGUAGES : ['typescript', 'python'];

const ROWS = [{ part: 'A', total: 10 }, { part: 'B', total: 30 }];
const ITEMS = [{ object: { amount: 3 }, params: {} }, { object: { amount: 4.5 }, params: {} }];
const compile: Compile = () => () => true;
const invoices: Table = { columns: ['id', 'total'], rows: [['i1', 10], ['i2', 30], ['i3', 50]] };

test('one list of languages everywhere code is written, each with a name, a hint and two starters', () => {
  assert.deepEqual([...FUNCTION_CODE_LANGUAGES], [...CODE_LANGUAGES]);
  for (const language of CODE_LANGUAGES) {
    assert.ok(LANGUAGE_NAMES[language] && LANGUAGE_HINTS[language] && STEP_STARTERS[language] && FUNCTION_STARTERS[language] && BLOCK_STARTERS[language], language);
    assert.ok(pipelineStep.safeParse({ op: 'code', language, source: STEP_STARTERS[language], seconds: 5 }).success, language);
  }
  assert.equal(pipelineStep.safeParse({ op: 'code', language: 'ruby', source: 'def main(rows) rows end', seconds: 5 }).success, false);
});

describe('the starters run as given', () => {
  before(() => {
    if (ready) useComputeTier({ kind: 'docker', docker: 'docker', pythonImage: 'silo-compute-python:dev', toolchainImage: 'silo-compute-toolchains:dev', memoryMib: 4096, cpus: 2 });
  });
  after(() => {
    stopComputeTier();
    stopSandboxRunner();
  });

  test(`a code step's starter gives back its rows; a code function's gives each item's amount doubled (${runnable.join(', ')})`, async () => {
    for (const language of runnable) {
      const step = await runSandboxed(language, STEP_STARTERS[language], ROWS);
      assert.ok(step.ok, step.ok ? '' : `${language}: ${step.kind}: ${step.message}\n${step.log}`);
      assert.deepEqual(step.value, ROWS, language);
      const fn = await runSandboxed(language, FUNCTION_STARTERS[language], ITEMS);
      assert.ok(fn.ok, fn.ok ? '' : `${language}: ${fn.kind}: ${fn.message}\n${fn.log}`);
      assert.deepEqual(fn.value, [6, 9], language);
      const block = await runSandboxed(language, BLOCK_STARTERS[language], { table: ROWS, params: {} });
      assert.ok(block.ok, block.ok ? '' : `${language}: ${block.kind}: ${block.message}\n${block.log}`);
      assert.deepEqual(block.value, { table: ROWS }, language);
    }
  });

  test('a pipeline\'s code step runs a compiled language, and names its compile error and missing main in that language\'s terms', { skip: ready ? false : 'the container tier is not here' }, async () => {
    const rust = 'fn main(rows: Value) -> Value {\n    json!(rows.as_array().unwrap().iter().filter(|r| r["total"].as_f64().unwrap_or(0.0) > 20.0).cloned().collect::<Vec<_>>())\n}\n';
    const out = await runStepsWith(new Map([['invoices', invoices]]), 'invoices', [{ op: 'code', language: 'rust', seconds: 5, source: rust }], compile, { code: runSandboxed });
    assert.deepEqual(out.rows, [['i2', 30], ['i3', 50]]);
    await assert.rejects(runStepsWith(new Map([['invoices', invoices]]), 'invoices', [{ op: 'code', language: 'go', seconds: 5, source: 'package main\n\nfunc Main(rows any) (any, error) {\n\treturn nope, nil\n}\n' }], compile, { code: runSandboxed }),
      (e: unknown) => e instanceof StepError && /^the code does not compile at line 4: undefined: nope/.test(e.message));
    await assert.rejects(runStepsWith(new Map([['invoices', invoices]]), 'invoices', [{ op: 'code', language: 'go', seconds: 5, source: 'package main\n\nfunc Run(rows any) (any, error) {\n\treturn rows, nil\n}\n' }], compile, { code: runSandboxed }),
      (e: unknown) => e instanceof StepError && e.message === 'the code defines no function Main(rows)');
    for (const language of COMPILED_LANGUAGES) assert.ok(runnable.includes(language));
  });
});
