// ENG-624: the execution backends behind runSandboxed. Rust, C, C++ and Go are compiled by the container tier's
// toolchains and run in the WebAssembly runner; Python importing an approved library runs in the container tier. Each
// gives the same answer as the rest, under the same limits, clock and seed; each fault is named, at the person's own
// line where it has one; the tier holds nothing and reaches nothing; and without the tier such code is refused,
// saying why. The container tier runs on Docker here (npm run compute:images builds its images).

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { after, before, describe, test } from 'node:test';
import { computeFacts, dockerArgs, stopComputeTier, useComputeTier, type ComputeTier } from '../../src/utils/computeTier.util.ts';
import { runSandboxed, stopSandboxRunner, usesLibraries, type CodeLanguage, type SandboxResult } from '../../src/utils/sandbox.util.ts';

const fixture = (name: string): string => readFileSync(new URL(`../fixtures/compute/${name}`, import.meta.url), 'utf8');
const FORECAST = { series: 200, length: 1825 };
const CHECKSUM = 1108695.816267;
const NOW = Date.UTC(2026, 11, 15, 12, 0);

const DOCKER: Extract<ComputeTier, { kind: 'docker' }> = {
  kind: 'docker', docker: 'docker', pythonImage: 'silo-compute-python:dev', toolchainImage: 'silo-compute-toolchains:dev', memoryMib: 4096, cpus: 2,
};
const imageHere = (image: string): boolean => spawnSync('docker', ['image', 'inspect', image], { stdio: 'ignore' }).status === 0;
const dockerHere = spawnSync('docker', ['version', '--format', '{{.Server.Version}}'], { stdio: 'ignore' }).status === 0;
const ready = dockerHere && imageHere(DOCKER.pythonImage) && imageHere(DOCKER.toolchainImage);
const skip = ready ? false : dockerHere ? 'the compute images are not built (npm run compute:images)' : 'Docker is not here';

const ok = (r: SandboxResult): unknown => {
  assert.ok(r.ok, r.ok ? '' : `${r.kind}: ${r.message}\n${r.log}`);
  return r.value;
};
const fails = (r: SandboxResult, kind: string): Extract<SandboxResult, { ok: false }> => {
  assert.equal(r.ok, false, 'the run should have failed');
  assert.equal((r as Extract<SandboxResult, { ok: false }>).kind, kind, (r as Extract<SandboxResult, { ok: false }>).message);
  return r as Extract<SandboxResult, { ok: false }>;
};

test('Python runs in the container tier exactly when it imports an approved library', () => {
  for (const source of ['import numpy as np', 'from scipy import optimize', 'import os, pandas as pd', 'import json\nfrom sklearn.cluster import KMeans', '  import networkx']) {
    assert.equal(usesLibraries(source), true, source);
  }
  for (const source of ['import json', 'import numpyish', '# import numpy', 'x = "import numpy"', 'from statistics import mean']) {
    assert.equal(usesLibraries(source), false, source);
  }
});

describe('without the container tier', () => {
  before(() => useComputeTier(undefined));
  after(() => stopSandboxRunner());

  test('compiled languages and library Python are refused, saying why; plain Python still runs', async () => {
    const rust = fails(await runSandboxed('rust', fixture('forecast.rs'), FORECAST), 'runtime');
    assert.match(rust.message, /Code in Rust needs Silo's container tier/);
    const numpy = fails(await runSandboxed('python', 'import numpy\ndef main(x):\n    return 1\n', null), 'runtime');
    assert.match(numpy.message, /Python with libraries needs Silo's container tier/);
    const plain = await runSandboxed('python', fixture('forecast.py'), FORECAST);
    assert.equal((ok(plain) as { checksum: number }).checksum, CHECKSUM);
    assert.equal(plain.trace?.backend, 'webassembly');
  });
});

describe('the container tier on Docker', { skip }, () => {
  before(() => useComputeTier(DOCKER));
  after(() => {
    stopComputeTier();
    stopSandboxRunner();
  });

  test('every language gives the same answer to the same forecast, each saying where it ran', async () => {
    const cases: [CodeLanguage, string, 'webassembly' | 'container'][] = [
      ['typescript', 'forecast.ts.txt', 'webassembly'],
      ['python', 'forecast.py', 'webassembly'],
      ['rust', 'forecast.rs', 'webassembly'],
      ['c', 'forecast.c', 'webassembly'],
      ['cpp', 'forecast.cpp', 'webassembly'],
      ['go', 'forecast.go', 'webassembly'],
    ];
    for (const [language, file, backend] of cases) {
      const r = await runSandboxed(language, fixture(file), FORECAST, { now: NOW });
      assert.equal((ok(r) as { checksum: number }).checksum, CHECKSUM, language);
      assert.equal(r.trace?.backend, backend, language);
      assert.equal(r.trace?.language, language);
    }
    const library = await runSandboxed('python', `import numpy as np\n${fixture('forecast.py')}`, FORECAST);
    assert.equal((ok(library) as { checksum: number }).checksum, CHECKSUM);
    assert.equal(library.trace?.backend, 'container');
    assert.match(library.trace?.runtime ?? '', /with the approved libraries/);
  });

  test('a compiled function is compiled once: its next run reuses the module', async () => {
    const source = `${fixture('forecast.c')}\n/* once */\n`;
    const first = await runSandboxed('c', source, FORECAST);
    const second = await runSandboxed('c', source, FORECAST);
    assert.ok(first.trace?.compileMs !== undefined, 'the first run compiled it');
    assert.equal(second.trace?.compileMs, undefined);
    assert.equal(second.trace?.moduleSha256, first.trace?.moduleSha256);
    assert.match(first.trace?.moduleSha256 ?? '', /^[0-9a-f]{64}$/);
  });

  test('a compile error is named at the person\'s own line; a function with no main is told so', async () => {
    const errors: [CodeLanguage, string, number, RegExp][] = [
      ['rust', 'fn main(input: Value) -> Value {\n    let x: u32 = "no";\n    input\n}\n', 2, /mismatched types/],
      ['go', 'package main\n\nfunc Main(input any) (any, error) {\n\treturn undefinedThing, nil\n}\n', 4, /undefined: undefinedThing/],
      ['c', 'cJSON *main(const cJSON *input) {\n  return nope;\n}\n', 2, /undeclared identifier 'nope'/],
      ['cpp', 'json main(const json &input) {\n  return input +;\n}\n', 2, /expected expression/],
    ];
    for (const [language, source, line, message] of errors) {
      const r = fails(await runSandboxed(language, source, null), 'syntax');
      assert.equal(r.line, line, language);
      assert.match(r.message, message);
    }
    const noMain: [CodeLanguage, string, RegExp][] = [
      ['rust', 'fn run(input: Value) -> Value { input }\n', /no function main/],
      ['go', 'package main\n\nfunc Run(input any) (any, error) { return input, nil }\n', /no function Main/],
      ['c', 'cJSON *run(const cJSON *input) { return NULL; }\n', /no function main/],
    ];
    for (const [language, source, message] of noMain) assert.match(fails(await runSandboxed(language, source, null), 'no_main').message, message);
  });

  test('a compiled function\'s own failures are named: its error, its panic at its line, nothing returned', async () => {
    assert.equal(fails(await runSandboxed('rust', 'fn main(input: Value) -> Result<Value, String> {\n    Err(format!("no rows in {}", input))\n}\n', 'march'), 'runtime').message, 'no rows in "march"');
    const panic = fails(await runSandboxed('rust', 'fn main(input: Value) -> Value {\n    let v: Vec<u8> = vec![];\n    json!(v[3])\n}\n', null), 'runtime');
    assert.match(panic.message, /^panic: index out of bounds/);
    assert.equal(panic.line, 3);
    const goPanic = fails(await runSandboxed('go', 'package main\n\nfunc Main(input any) (any, error) {\n\tvar m map[string]int\n\tm["x"] = 1\n\treturn m, nil\n}\n', null), 'runtime');
    assert.match(goPanic.message, /^panic: assignment to entry in nil map/);
    assert.equal(goPanic.line, 5);
    assert.equal(fails(await runSandboxed('c', 'cJSON *main(const cJSON *input) {\n  silo_fail("the plant is missing");\n  return NULL;\n}\n', null), 'runtime').message, 'the plant is missing');
    assert.equal(fails(await runSandboxed('cpp', 'json main(const json &input) {\n  return nullptr;\n}\n', null), 'not_json').message, 'main returned nothing');
    assert.equal(fails(await runSandboxed('go', 'package main\n\nimport "errors"\n\nfunc Main(input any) (any, error) {\n\treturn nil, errors.New("not today")\n}\n', null), 'runtime').message, 'not today');
  });

  test('a compiled function is held to its time and memory, and reads the run\'s clock and seed', async () => {
    fails(await runSandboxed('c', 'cJSON *main(const cJSON *input) {\n  volatile unsigned long n = 0;\n  for (;;) n++;\n}\n', null, { limits: { timeMs: 500 } }), 'timeout');
    // black_box: otherwise the compiler may drop an allocation nothing reads.
    const big = 'fn main(input: Value) -> Value {\n    let v: Vec<u8> = std::hint::black_box(vec![1; 512 << 20]);\n    json!(v[v.len() - 1])\n}\n';
    assert.match(fails(await runSandboxed('rust', big, null, { limits: { memoryBytes: 64 << 20 } }), 'memory').log, /memory allocation of 536870912 bytes failed/);
    assert.equal(ok(await runSandboxed('rust', big, null, { limits: { memoryBytes: 1 << 30 } })), 1, 'within a larger limit it runs');
    const clock = 'package main\n\nimport (\n\t"math/rand"\n\t"time"\n)\n\nfunc Main(input any) (any, error) {\n\treturn map[string]any{"now": time.Now().UTC().Format(time.RFC3339), "r": rand.Int63()}, nil\n}\n';
    const a = ok(await runSandboxed('go', clock, null, { now: NOW, seed: 7 })) as { now: string; r: number };
    const b = ok(await runSandboxed('go', clock, null, { now: NOW, seed: 7 })) as { now: string; r: number };
    assert.equal(a.now, '2026-12-15T12:00:00Z');
    assert.deepEqual(a, b, 'the same clock and seed give the same answer');
    const printed = await runSandboxed('rust', 'fn main(input: Value) -> Value {\n    eprintln!("checked {} rows", 3);\n    json!(1)\n}\n', null);
    assert.equal(ok(printed), 1);
    assert.equal(printed.log, 'checked 3 rows\n');
  });

  test('Python with libraries: the run\'s clock and seed, its log, and its time and memory bounded', async () => {
    const source = 'import numpy as np, datetime, time, random\nfrom scipy import optimize\ndef main(x):\n    print("solving")\n'
      + '    r = optimize.minimize(lambda v: float(((v - 3) ** 2).sum()), np.zeros(3))\n'
      + '    return {"x": r.x.round(3), "now": datetime.datetime.now().isoformat(), "t": time.time(), "r": random.random(), "n": float(np.random.rand())}\n';
    const a = await runSandboxed('python', source, null, { now: NOW, seed: 3 });
    const b = await runSandboxed('python', source, null, { now: NOW, seed: 3 });
    const value = ok(a) as { x: number[]; now: string; t: number };
    assert.deepEqual(value.x, [3, 3, 3]);
    assert.equal(value.now, '2026-12-15T12:00:00');
    assert.equal(value.t, NOW / 1000);
    assert.deepEqual(ok(b), value);
    assert.equal(a.log, 'solving\n');
    const line = fails(await runSandboxed('python', 'import numpy as np\ndef main(x):\n    return np.zeros(2) / undefined_name\n', null), 'runtime');
    assert.equal(line.line, 3);
    fails(await runSandboxed('python', 'import numpy\ndef main(x):\n    while True:\n        pass\n', null, { limits: { timeMs: 500 } }), 'timeout');
    fails(await runSandboxed('python', 'import numpy as np\ndef main(x):\n    return float(np.ones((1024, 1024, 512)).sum())\n', null), 'memory');
  });

  test('the tier holds nothing and reaches nothing: no network, a read-only root, not root, none of this process\'s environment', async () => {
    process.env['SILO_TEST_SECRET'] = 'not for the tier';
    try {
      for (const kind of ['python', 'toolchains'] as const) {
        const facts = await computeFacts(kind) as { network: boolean; writableRoot: boolean; uid: number; environment: string[] };
        assert.equal(facts.network, false, kind);
        assert.equal(facts.writableRoot, false, kind);
        assert.equal(facts.uid, 1000, kind);
        assert.ok(!facts.environment.some((name) => name.startsWith('SILO_') && name !== 'SILO_COMPUTE_KIND'), kind);
      }
    } finally {
      delete process.env['SILO_TEST_SECRET'];
    }
    const reach = fails(await runSandboxed('python', 'import numpy, urllib.request\ndef main(x):\n    return urllib.request.urlopen("http://example.com", timeout=3).status\n', null), 'runtime');
    assert.match(reach.message, /URLError/);
    const write = fails(await runSandboxed('python', 'import numpy\ndef main(x):\n    open("/opt/silo/planted.py", "w")\n', null), 'runtime');
    assert.match(write.message, /Read-only file system/);
    const args = dockerArgs(DOCKER, 'python', 'name');
    for (const flag of ['--network', 'none', '--read-only', '--cap-drop', 'ALL', 'no-new-privileges', '--user', '1000:1000', '--pids-limit']) assert.ok(args.includes(flag), flag);
  });
});
