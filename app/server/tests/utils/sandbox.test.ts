// Sandboxed code (D323): TypeScript in QuickJS and Python in CPython for WASI, each run in its own
// worker thread. What the code may do (compute over its input, print), what it may not (read a
// file, the environment or the network, run past its time, take more memory than allowed, escape
// the engine), that the same input always gives the same answer, and that each fault is named.
// ENG-629: every run is in the sandbox runner, never in this process: a child holding nothing of
// this process's environment, started again if it stops, or the cell's runner pods over HTTP.

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { after, describe, test } from 'node:test';
import { capMemory } from '../../src/utils/sandboxHost.util.ts';
import { MAX_INPUT_BYTES, RUNNER_FLAGS, runSandboxed, sandboxRunnerFacts, stopSandboxRunner, useSandboxRunner, type SandboxResult } from '../../src/utils/sandbox.util.ts';

const ROWS = [{ part: 'A', qty: 3 }, { part: 'B', qty: 5 }];
const NOW = Date.UTC(2026, 10, 28, 9, 30);

const ok = (r: SandboxResult): unknown => {
  assert.ok(r.ok, `expected success: ${JSON.stringify(r)}`);
  return r.value;
};
const fails = (r: SandboxResult, kind: string, line?: number): string => {
  assert.equal(r.ok, false, `expected ${kind}: ${JSON.stringify(r)}`);
  if (r.ok) return '';
  assert.equal(r.kind, kind, r.message);
  if (line !== undefined) assert.equal(r.line, line, r.message);
  return r.message;
};

describe('TypeScript (QuickJS)', () => {
  test('main is given the input and returns JSON; types are removed; console output is its log', async () => {
    const r = await runSandboxed('typescript', [
      'interface Row { part: string; qty: number }',
      'function main(rows: Row[]): Array<Row & { double: number }> {',
      '  console.log("rows", rows.length, { first: rows[0]!.part });',
      '  return rows.map((r) => ({ ...r, double: r.qty * 2 }));',
      '}',
    ].join('\n'), ROWS, { now: NOW });
    assert.deepEqual(ok(r), [{ part: 'A', qty: 3, double: 6 }, { part: 'B', qty: 5, double: 10 }]);
    assert.equal(r.log, 'rows 2 {"first":"A"}');
  });

  test('an async main is awaited; one that never settles is named', async () => {
    assert.equal(ok(await runSandboxed('typescript', 'async function main(rows) { await null; return rows.length }', ROWS)), 2);
    fails(await runSandboxed('typescript', 'function main() { return new Promise(() => {}) }', []), 'runtime');
  });

  test('the clock is the run\'s moment and random numbers are seeded: the same input, the same answer', async () => {
    const source = 'function main() { return [Date.now(), new Date().toISOString(), Math.random(), Math.random()] }';
    const a = ok(await runSandboxed('typescript', source, null, { now: NOW })) as unknown[];
    const b = ok(await runSandboxed('typescript', source, null, { now: NOW })) as unknown[];
    assert.deepEqual(a, b);
    assert.equal(a[0], NOW);
    assert.equal(a[1], '2026-11-28T09:30:00.000Z');
    assert.notEqual(a[2], a[3]);
    const other = ok(await runSandboxed('typescript', source, null, { now: NOW, seed: 2 })) as unknown[];
    assert.notEqual(other[2], a[2], 'another seed, other numbers');
  });

  test('nothing of the host is reachable: no require, process, fetch, timers, WebAssembly or Intl', async () => {
    const r = await runSandboxed('typescript', 'function main() { return [typeof require, typeof process, typeof fetch, typeof setTimeout, typeof WebAssembly, typeof Intl, typeof globalThis.Buffer] }', null);
    assert.deepEqual(ok(r), Array(7).fill('undefined'));
    fails(await runSandboxed('typescript', 'function main() { return import("node:fs") }', null), 'runtime');
  });

  test('each fault is named, with its line where it has one', async () => {
    assert.match(fails(await runSandboxed('typescript', 'function main(rows) {\n  const x = undefined;\n  return x.y;\n}', []), 'runtime', 3), /TypeError/);
    fails(await runSandboxed('typescript', 'const a = 1;\n\nfunction main(rows: number[] {\n  return 1\n}', []), 'syntax', 3);
    assert.match(fails(await runSandboxed('typescript', 'enum E { A }\nfunction main() { return 1 }', []), 'syntax'), /enum/);
    assert.match(fails(await runSandboxed('typescript', 'export function main() { return 1 }', []), 'syntax'), /without export/);
    fails(await runSandboxed('typescript', 'const x = 1', []), 'no_main');
    fails(await runSandboxed('typescript', 'function main() {}', []), 'not_json');
    fails(await runSandboxed('typescript', 'function f(n) { return f(n + 1) + 1 }\nfunction main() { return f(0) }', []), 'runtime');
  });

  test('its time and memory are bounded', async () => {
    fails(await runSandboxed('typescript', 'function main() { while (true) {} }', null, { limits: { timeMs: 200 } }), 'timeout');
    fails(await runSandboxed('typescript', 'function main() { const a = []; while (true) a.push(new Array(100000).fill(1)); }', null, { limits: { memoryBytes: 16 << 20 } }), 'memory');
    fails(await runSandboxed('typescript', 'function main() { return "x".repeat(2000) }', null, { limits: { outputBytes: 1000 } }), 'output');
  });
});

describe('Python (CPython for WASI)', () => {
  test('main is given the input and returns JSON, the standard library to hand; print is its log', async () => {
    const r = await runSandboxed('python', [
      'import statistics, datetime, decimal',
      'def main(rows):',
      '    print("rows", len(rows))',
      '    mean = statistics.mean(r["qty"] for r in rows)',
      '    return [dict(r, mean=mean, at=datetime.date(2026, 11, 28), price=decimal.Decimal("1.5")) for r in rows]',
    ].join('\n'), ROWS);
    assert.deepEqual(ok(r), [{ part: 'A', qty: 3, mean: 4, at: '2026-11-28', price: 1.5 }, { part: 'B', qty: 5, mean: 4, at: '2026-11-28', price: 1.5 }]);
    assert.equal(r.log, 'rows 2\n');
  });

  test('the clock is the run\'s moment, random numbers and hashes are seeded: the same input, the same answer', async () => {
    const source = 'import random, time, datetime\ndef main(_):\n    return [time.time(), datetime.datetime.now(datetime.timezone.utc).isoformat(), random.random(), hash("abc")]\n';
    const a = ok(await runSandboxed('python', source, null, { now: NOW })) as unknown[];
    const b = ok(await runSandboxed('python', source, null, { now: NOW })) as unknown[];
    assert.deepEqual(a, b);
    assert.equal(a[0], NOW / 1000);
    assert.equal(a[1], '2026-11-28T09:30:00+00:00');
  });

  test('no host file, environment, socket or wait is reachable', async () => {
    const r = await runSandboxed('python', [
      'import os, socket, time',
      'def main(_):',
      '    out = []',
      '    for p in ["/etc/passwd", "/", ".", "/proc/self/environ"]:',
      '        try:',
      '            open(p).read()',
      '            out.append(p + " read")',
      '        except Exception as e:',
      '            out.append(type(e).__name__)',
      '    try:',
      '        socket.create_connection(("example.com", 80))',
      '        out.append("connected")',
      '    except Exception as e:',
      '        out.append(type(e).__name__)',
      '    try:',
      '        time.sleep(1)',
      '        out.append("slept")',
      '    except Exception as e:',
      '        out.append(type(e).__name__)',
      '    out.append(sorted(k for k in os.environ if not k.startswith("PYTHON")))',
      '    return out',
    ].join('\n'), null);
    const value = ok(r) as unknown[];
    assert.deepEqual(value.slice(0, 4), ['FileNotFoundError', 'FileNotFoundError', 'FileNotFoundError', 'FileNotFoundError']);
    assert.ok(value[4] !== 'connected' && value[5] !== 'slept', JSON.stringify(value));
    assert.deepEqual(value[6], [], 'no host environment variable is passed in');
  });

  test('each fault is named, with its line where it has one', async () => {
    assert.match(fails(await runSandboxed('python', 'def main(rows):\n    return rows[0]["missing"]\n', ROWS), 'runtime', 2), /KeyError/);
    fails(await runSandboxed('python', 'def main(rows)\n    return 1\n', []), 'syntax', 1);
    fails(await runSandboxed('python', 'x = 1\n', []), 'no_main');
    fails(await runSandboxed('python', 'def main(rows):\n    pass\n', []), 'not_json');
    assert.match(fails(await runSandboxed('python', 'def main(rows):\n    return object()\n', []), 'not_json'), /object/);
    assert.match(fails(await runSandboxed('python', 'def main(rows):\n    return float("nan")\n', []), 'not_json'), /nan/);
    fails(await runSandboxed('python', 'import os\ndef main(rows):\n    os._exit(3)\n', []), 'runtime');
  });

  test('its time and memory are bounded', async () => {
    fails(await runSandboxed('python', 'def main(_):\n    while True:\n        pass\n', null, { limits: { timeMs: 300 } }), 'timeout');
    fails(await runSandboxed('python', 'def main(_):\n    return len(bytearray(200 * 1024 * 1024))\n', null, { limits: { memoryBytes: 64 << 20 } }), 'memory');
    fails(await runSandboxed('python', 'def main(_):\n    return "x" * 5000\n', null, { limits: { outputBytes: 1000 } }), 'output');
  });
});

describe('the boundary', () => {
  test('runs wait their turn and each answers for itself', async () => {
    const answers = await Promise.all(Array.from({ length: 6 }, (_, i) => runSandboxed(i % 2 ? 'python' : 'typescript', i % 2 ? `def main(_):\n    return ${i}\n` : `function main() { return ${i} }`, null)));
    assert.deepEqual(answers.map(ok), [0, 1, 2, 3, 4, 5]);
  });

  test('an input over the bound is refused before anything runs', async () => {
    fails(await runSandboxed('typescript', 'function main() { return 1 }', 'x'.repeat(MAX_INPUT_BYTES + 1)), 'input');
  });

  test('a module\'s memory is given its maximum; one that needs more to start is refused', async () => {
    // (module (memory 2)) and (module (memory 1 5))
    const plain = Uint8Array.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0, 5, 3, 1, 0, 2]);
    const bounded = Uint8Array.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0, 5, 4, 1, 1, 1, 5]);
    assert.deepEqual([...capMemory(plain, 300)], [0, 0x61, 0x73, 0x6d, 1, 0, 0, 0, 5, 5, 1, 1, 2, 0xac, 0x02]);
    assert.deepEqual([...capMemory(bounded, 3)], [0, 0x61, 0x73, 0x6d, 1, 0, 0, 0, 5, 4, 1, 1, 1, 3]);
    assert.throws(() => capMemory(plain, 1), /needs/);
    assert.throws(() => capMemory(Uint8Array.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]), 1), /no memory/);
  });
});

describe('the runner (ENG-629)', () => {
  // What macOS gives every process, whatever its parent passes.
  const PLATFORM_ONLY = new Set(['__CF_USER_TEXT_ENCODING']);
  after(() => stopSandboxRunner());

  test('runs happen in another process, given nothing of this one\'s environment, with no network or child processes', async () => {
    process.env['SILO_TEST_SECRET'] = 'not for the runner';
    try {
      assert.equal(ok(await runSandboxed('typescript', 'function main(x) { return x + 1 }', 41)), 42);
      const facts = await sandboxRunnerFacts();
      assert.notEqual(facts.pid, process.pid);
      assert.deepEqual(facts.environment.filter((name) => !PLATFORM_ONLY.has(name)), []);
      assert.equal(facts.permissionModel, true);
      assert.notEqual(facts.childProcesses, true);
      assert.notEqual(facts.network, true);
    } finally {
      delete process.env['SILO_TEST_SECRET'];
    }
  });

  test('a runner stopped mid-run answers that the sandbox stopped, and the next run starts a fresh one', async () => {
    const before = (await sandboxRunnerFacts()).pid;
    const spinning = runSandboxed('python', 'def main(_):\n    while True:\n        pass\n', null, { limits: { timeMs: 30_000 } });
    await new Promise((resolve) => setTimeout(resolve, 500));
    stopSandboxRunner();
    const stopped = fails(await spinning, 'runtime');
    assert.match(stopped, /sandbox stopped/);
    assert.equal(ok(await runSandboxed('python', 'def main(x):\n    return x * 2\n', 21)), 42);
    assert.notEqual((await sandboxRunnerFacts()).pid, before);
  });

  test('the cell\'s runner pods answer the same runs over HTTP, and refuse what is not a run', async () => {
    const entry = fileURLToPath(new URL('../../sandboxRunner.ts', import.meta.url));
    const pod = spawn(process.execPath, [...RUNNER_FLAGS, '--allow-net', entry, '--listen', '0'], { env: {}, stdio: ['ignore', 'ignore', 'pipe'] });
    try {
      const [line] = await once(pod.stderr!, 'data') as [Buffer];
      const port = (JSON.parse(line.toString().split('\n')[0]!) as { port: number }).port;
      const url = `http://127.0.0.1:${port}`;
      useSandboxRunner(`${url}/`);
      assert.equal(ok(await runSandboxed('typescript', 'function main(rows: { qty: number }[]) { return rows.length }', ROWS)), 2);
      assert.equal(ok(await runSandboxed('python', 'def main(rows):\n    return sum(r["qty"] for r in rows)\n', ROWS)), 8);
      fails(await runSandboxed('python', 'def main(_):\n    return 1 +\n', null), 'syntax', 2);
      const facts = await sandboxRunnerFacts();
      assert.equal(facts.pid, pod.pid);
      assert.deepEqual(facts.environment.filter((name) => !PLATFORM_ONLY.has(name)), []);
      assert.equal((await fetch(`${url}/run`, { method: 'POST', body: '{"language":"ruby"}' })).status, 400);
      assert.equal((await fetch(`${url}/run`, { method: 'POST', body: 'not json' })).status, 400);
      assert.equal((await fetch(`${url}/elsewhere`)).status, 404);
      assert.equal((await fetch(`${url}/healthz`)).status, 200);
    } finally {
      useSandboxRunner(undefined);
      pod.kill('SIGKILL');
    }
  });

  test('in production a run with no runner configured is refused, never started in a child of the service', async () => {
    stopSandboxRunner();
    useSandboxRunner(undefined, { childAllowed: false });
    try {
      await assert.rejects(runSandboxed('typescript', 'function main() { return 1 }', null), /no sandbox runner is configured/);
    } finally {
      useSandboxRunner(undefined);
    }
  });

  test('what Python tries to reach outside itself is recorded with the run, though nothing is there to reach', async () => {
    const r = await runSandboxed('python', 'import socket\ndef main(x):\n    for f in (lambda: open("/etc/passwd"), lambda: open("/opt/x", "w"), lambda: socket.socket()):\n        try:\n            f()\n        except Exception:\n            pass\n    return 1\n', null);
    assert.equal(ok(r), 1);
    assert.equal(r.trace?.backend, 'webassembly');
    assert.deepEqual(r.trace?.attempts, [{ kind: 'file', detail: 'read /etc/passwd' }, { kind: 'file', detail: 'write /opt/x' }, { kind: 'network', detail: 'open a socket' }]);
    const plain = await runSandboxed('python', 'import json, statistics, datetime\ndef main(x):\n    return statistics.mean([1, 2, 3])\n', null);
    assert.deepEqual(plain.trace?.attempts, [], 'the standard library loading is not reaching out');
  });

  test('a runner pod that cannot be reached is the platform\'s failure: it is thrown, not blamed on the code', async () => {
    useSandboxRunner('http://127.0.0.1:9');
    try {
      await assert.rejects(runSandboxed('typescript', 'function main() { return 1 }', null), /could not be reached/);
    } finally {
      useSandboxRunner(undefined);
    }
  });
});
