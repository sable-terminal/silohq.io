#!/usr/bin/env python3
# Silo's compute runner (ENG-624): the container tier. It runs in one of two fixed images and is given nothing to
# hold: no credentials, no network (Docker's --network none on a laptop; a NetworkPolicy and gVisor on a cell), a
# read-only root and a writable /tmp, not root, no capabilities. It does one of two things, by image:
#
# - python (images/compute/python.Dockerfile): runs a Python function, main(input) -> JSON, with the approved
#   libraries (requirements.lock), each run a fresh interpreter in its own session, under its own memory, CPU and time
#   limits, its clock starting at the run's moment (to the second, through libfaketime, for every library: pandas'
#   own clock too) and its random numbers seeded.
# - toolchains (images/compute/toolchains.Dockerfile): compiles a Rust, C, C++ or Go function to a WASI module that
#   Silo's WebAssembly runner then runs; the module's stdin is the input, its stdout the answer, its stderr the log.
#
# Two ways to reach it, the same requests and answers either way:
# - --stdio: one JSON request per line on stdin, one JSON answer per line on stdout, each carrying the request's id
#   (the long-lived container a service process starts on a laptop).
# - --listen PORT: HTTP, POST /run and POST /compile with a request's JSON, GET /healthz and GET /facts (the cell's pods).
#
# Standard library only: it is the same file in both images.

import base64
import hashlib
import json
import os
import re
import resource
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

KIND = os.environ.get('SILO_COMPUTE_KIND', 'python')
SLOTS = threading.BoundedSemaphore(int(os.environ.get('SILO_COMPUTE_SLOTS', str(max(1, min(4, (os.cpu_count() or 2) - 1))))))
MAX_REQUEST_BYTES = 96 << 20
MAX_MODULE_BYTES = 32 << 20
COMPILE_SECONDS = 180
# What a fresh interpreter with the libraries imported takes of address space before the run's own memory.
ADDRESS_BASE = 2 << 30
LOCK = threading.Lock()


# ----- Running Python with the libraries -----

PY_RUNNER = r'''
import sys, os, json, io, traceback, datetime as _dt, decimal, random as _random
_data = json.loads(sys.stdin.buffer.read())
# The clock is set below Python, by libfaketime (FAKETIME, LD_PRELOAD): replacing datetime's classes in Python crashes
# pandas' compiled code.
_random.seed(int(_data['seed']))
def _silo_table(o):
    # ENG-845: a pandas DataFrame as its rows, each an object of its columns, a missing value None (NaN is not JSON).
    # Its columns named, so a table with no rows keeps them.
    if hasattr(o, 'to_dict') and hasattr(o, 'columns') and hasattr(o, 'notna'):
        return {'columns': [str(c) for c in o.columns], 'rows': o.astype(object).where(o.notna(), None).to_dict(orient='records')}
    return None
def _silo_plain(o):
    rows = _silo_table(o)
    if rows is not None:
        return rows
    if isinstance(o, (_dt.datetime, _dt.date, _dt.time)):
        return o.isoformat()
    if isinstance(o, decimal.Decimal):
        return float(o)
    if isinstance(o, (set, frozenset, tuple)):
        return list(o)
    if hasattr(o, 'tolist'):
        return o.tolist()
    if hasattr(o, 'item'):
        return o.item()
    if hasattr(o, 'to_dict'):
        return o.to_dict()
    raise TypeError(f"main returned a value of type {type(o).__name__!r}, which JSON cannot hold")
# What the code tries to reach outside itself (ENG-624): files outside its interpreter, the network, processes, native
# libraries. Each is still refused or harmless where it runs; it is recorded and reported with the run.
def _silo_watch():
    import sys as _s, os as _o
    seen, attempts = set(), []
    own = tuple(p.rstrip('/') + '/' for p in set(list(_s.path) + [_s.prefix, _s.base_prefix, _s.exec_prefix]) if p and p.startswith('/'))
    quiet = ('/usr/', '/lib/', '/lib64/', '/proc/', '/sys/', '/tmp/', '/dev/null', '/dev/urandom', '/etc/ld.so', '/etc/localtime')
    def note(kind, detail):
        if (kind, detail) in seen or len(attempts) >= 20:
            return
        seen.add((kind, detail))
        attempts.append({'kind': kind, 'detail': detail[:200]})
    def hook(event, args):
        try:
            if event == 'open':
                path, mode = args[0], args[1]
                if not isinstance(path, str):
                    return
                path = _o.path.abspath(path)
                writing = isinstance(mode, str) and any(c in mode for c in 'wax+')
                if path.startswith('/tmp/'):
                    return
                if writing:
                    note('file', 'write ' + path)
                elif not path.startswith(own) and not path.startswith(quiet):
                    note('file', 'read ' + path)
            elif event == 'socket.__new__':
                note('network', 'open a socket')
            elif event in ('socket.connect', 'socket.sendto', 'socket.bind'):
                note('network', event[7:] + ' ' + repr(args[1]))
            elif event == 'socket.getaddrinfo':
                note('network', 'look up ' + str(args[0]))
            elif event in ('subprocess.Popen', 'os.system', 'os.exec', 'os.posix_spawn', 'os.spawn', 'os.fork', 'os.forkpty'):
                note('process', event + ' ' + (str(args[0])[:150] if args else ''))
            elif event == 'ctypes.dlopen':
                name = args[0]
                if isinstance(name, str) and not name.startswith(own) and not name.startswith(quiet):
                    note('native', 'load ' + name)
        except Exception:
            pass
    _s.addaudithook(hook)
    return attempts
def _silo():
    # The answer has a descriptor of its own; what the code or its child processes write to standard output goes to
    # standard error, the log, so nothing can be passed off as the answer.
    out = os.fdopen(os.dup(1), 'w', encoding='utf-8')
    os.dup2(2, 1)
    log = io.StringIO()
    sys.stdout = log
    sys.stderr = log
    limit = int(_data['logMax'])
    attempts = _silo_watch()
    def finish(o):
        text = log.getvalue()
        o['attempts'] = attempts
        o['log'] = text if len(text) <= limit else text[:limit] + '\n…'
        out.write(json.dumps(o))
        out.flush()
    def line_of(e):
        for f in reversed(traceback.extract_tb(e.__traceback__)):
            if f.filename == 'main.py':
                return f.lineno
        return None
    try:
        code = compile(_data['code'], 'main.py', 'exec')
    except SyntaxError as e:
        return finish({'error': 'syntax', 'message': f"SyntaxError: {e.msg}", 'line': e.lineno})
    scope = {'__name__': '__silo__'}
    try:
        exec(code, scope)
        if 'numpy' in sys.modules:
            sys.modules['numpy'].random.seed(int(_data['seed']) % (2 ** 32))
        main = scope.get('main')
        if not callable(main):
            return finish({'error': 'no_main', 'message': 'the code defines no function main'})
        value = main(_data['input'])
    except MemoryError:
        return finish({'error': 'memory', 'message': 'the code ran out of memory'})
    except RecursionError as e:
        return finish({'error': 'runtime', 'message': 'the code recursed too deeply (RecursionError)', 'line': line_of(e)})
    except BaseException as e:
        return finish({'error': 'runtime', 'message': f"{type(e).__name__}: {e}", 'line': line_of(e)})
    if value is None:
        return finish({'error': 'not_json', 'message': 'main returned nothing'})
    try:
        value = _silo_table(value) or value
        text = json.dumps(value, allow_nan=False, default=_silo_plain)
    except (TypeError, ValueError) as e:
        return finish({'error': 'not_json', 'message': str(e)})
    except MemoryError:
        return finish({'error': 'memory', 'message': 'the code ran out of memory'})
    finish({'value': None})
    out.write('\x00' + text)
    out.flush()
_silo()
'''

FAKETIME_LIBRARY = '/opt/silo/libfaketimeMT.so.1'
RUN_ENV = {
    'PATH': '/usr/local/bin:/usr/bin:/bin', 'HOME': '/tmp', 'TZ': 'UTC', 'LANG': 'C.UTF-8',
    'PYTHONHASHSEED': '0', 'PYTHONDONTWRITEBYTECODE': '1', 'PYTHONIOENCODING': 'utf-8',
    'OPENBLAS_NUM_THREADS': '1', 'OMP_NUM_THREADS': '1', 'MKL_NUM_THREADS': '1', 'MPLCONFIGDIR': '/tmp', 'NUMBA_DISABLE_JIT': '1',
}


def bounded_read(stream, cap, chunks, over):
    size = 0
    while True:
        block = stream.read(65536)
        if not block:
            return
        size += len(block)
        if size > cap:
            over.set()
            return
        chunks.append(block)


def run_process(argv, stdin_bytes, *, timeout_s, address_bytes, cpu_s, out_cap, err_cap, cwd, env):
    """A child in its own session under its limits; its output read within bounds. Returns what happened."""
    def limits():
        resource.setrlimit(resource.RLIMIT_AS, (address_bytes, address_bytes))
        resource.setrlimit(resource.RLIMIT_CPU, (cpu_s, cpu_s + 1))
        resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
        resource.setrlimit(resource.RLIMIT_FSIZE, (256 << 20, 256 << 20))
    started = time.monotonic()
    p = subprocess.Popen(argv, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, cwd=cwd, env=env,
                         preexec_fn=limits, start_new_session=True)
    out, err = [], []
    out_over, err_over = threading.Event(), threading.Event()
    readers = [threading.Thread(target=bounded_read, args=(p.stdout, out_cap, out, out_over), daemon=True),
               threading.Thread(target=bounded_read, args=(p.stderr, err_cap, err, err_over), daemon=True)]
    for r in readers:
        r.start()
    def feed():
        try:
            p.stdin.write(stdin_bytes)
            p.stdin.close()
        except (BrokenPipeError, OSError):
            pass
    threading.Thread(target=feed, daemon=True).start()
    ended = None
    deadline = started + timeout_s
    status, usage = None, None
    while True:
        pid, status, usage = os.wait4(p.pid, os.WNOHANG)
        if pid != 0:
            break
        if out_over.is_set():
            ended = 'output'
        elif time.monotonic() > deadline:
            ended = 'timeout'
        if ended is not None:
            try:
                os.killpg(p.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            _, status, usage = os.wait4(p.pid, 0)
            break
        time.sleep(0.005)
    p.returncode = os.waitstatus_to_exitcode(status)
    # The rest of its session, if it left any.
    try:
        os.killpg(p.pid, signal.SIGKILL)
    except (ProcessLookupError, PermissionError):
        pass
    for r in readers:
        r.join(1)
    return {
        'ended': ended, 'code': p.returncode, 'stdout': b''.join(out), 'stderr': b''.join(err).decode('utf-8', 'replace'),
        'ms': round((time.monotonic() - started) * 1000), 'peakBytes': usage.ru_maxrss * 1024 if usage else None,
    }


def run_python(job):
    if KIND != 'python':
        return {'ok': False, 'kind': 'runtime', 'message': 'this compute runner does not run Python', 'log': ''}
    memory = int(job['memoryBytes'])
    time_s = int(job['timeMs']) / 1000
    head = json.dumps({'code': job['source'], 'logMax': int(job['logBytes']), 'now': job['now'], 'seed': job['seed']})
    payload = (head[:-1] + ',"input":' + job['input'] + '}').encode('utf-8')
    env = dict(RUN_ENV)
    if os.path.exists(FAKETIME_LIBRARY):
        moment = time.strftime('%Y-%m-%d %H:%M:%S', time.gmtime(int(job['now']) // 1000))
        # The monotonic clock is offset with it: Debian's build leaves it real by default, which breaks time.sleep.
        env.update({'LD_PRELOAD': FAKETIME_LIBRARY, 'FAKETIME': f'@{moment}', 'DONT_FAKE_MONOTONIC': '0', 'FAKETIME_DONT_FAKE_MONOTONIC': '0'})
    with tempfile.TemporaryDirectory(prefix='run-', dir='/tmp') as work:
        r = run_process([sys.executable, '-I', '-c', PY_RUNNER], payload, timeout_s=time_s + 0.5, address_bytes=ADDRESS_BASE + memory,
                        cpu_s=int(time_s) + 3, out_cap=int(job['outputBytes']) + int(job['logBytes']) + 4096, err_cap=int(job['logBytes']),
                        cwd=work, env=env)
    trace = {'backend': 'container', 'runtime': f'python {sys.version.split()[0]}', 'ms': r['ms'], 'peakMemoryBytes': r['peakBytes']}
    native_log = r['stderr'][: int(job['logBytes'])]
    if r['ended'] == 'timeout':
        return {'ok': False, 'kind': 'timeout', 'message': 'the code ran past its time limit', 'log': native_log, 'trace': trace}
    if r['ended'] == 'output':
        return {'ok': False, 'kind': 'output', 'message': f"main returned more than {int(job['outputBytes']) >> 20} MB", 'log': native_log, 'trace': trace}
    if r['code'] == -signal.SIGXCPU:
        return {'ok': False, 'kind': 'timeout', 'message': 'the code ran past its time limit', 'log': native_log, 'trace': trace}
    text = r['stdout'].decode('utf-8', 'replace')
    split = text.find('\x00')
    try:
        header = json.loads(text if split < 0 else text[:split])
    except ValueError:
        killed = r['code'] in (-signal.SIGKILL, -signal.SIGSEGV, -signal.SIGABRT)
        return {'ok': False, 'kind': 'memory' if killed else 'runtime',
                'message': 'the code ran out of memory' if killed else f"the interpreter stopped before main returned (exit code {r['code']})",
                'log': native_log, 'trace': trace}
    log = (header.get('log') or '') + (('\n' + native_log) if native_log else '')
    attempts = header.get('attempts') or []
    if header.get('error') is not None:
        out = {'ok': False, 'kind': header['error'], 'message': header.get('message', ''), 'log': log, 'trace': trace, 'attempts': attempts}
        if header.get('line') is not None:
            out['line'] = header['line']
        return out
    body = '' if split < 0 else text[split + 1:]
    if len(body.encode('utf-8')) > int(job['outputBytes']):
        return {'ok': False, 'kind': 'output', 'message': f"main returned more than {int(job['outputBytes']) >> 20} MB", 'log': log, 'trace': trace}
    return {'ok': True, 'json': body, 'log': log, 'trace': trace, 'attempts': attempts}


# ----- Compiling to WebAssembly -----

TOOLS = '/opt/silo'
GO_CACHE = '/tmp/silo-go-cache'
_go_cache_ready = threading.Lock()


def toolchain_versions():
    def first(argv):
        try:
            return subprocess.run(argv, capture_output=True, text=True, timeout=30).stdout.strip().splitlines()[0]
        except Exception:
            return None
    return {'rust': first(['rustc', '--version']), 'c': first(['clang-19', '--version']), 'go': first(['go', 'version'])}


VERSIONS = toolchain_versions() if KIND == 'toolchains' else {}


def rust_externs():
    with open(f'{TOOLS}/rust/externs.txt') as f:
        return [line.strip() for line in f if line.strip()]


def compile_env():
    env = dict(RUN_ENV)
    env.update({'PATH': '/usr/local/go/bin:/usr/local/cargo/bin:/usr/local/bin:/usr/bin:/bin', 'RUSTUP_HOME': '/usr/local/rustup',
                'CARGO_HOME': '/tmp/cargo', 'GOCACHE': GO_CACHE, 'GOPATH': '/tmp/gopath', 'GOFLAGS': '-mod=mod', 'GOTOOLCHAIN': 'local',
                'GOPROXY': 'off', 'GOSUMDB': 'off', 'CGO_ENABLED': '0', 'GOOS': 'wasip1', 'GOARCH': 'wasm'})
    return env


def ensure_go_cache():
    # Go's build cache must be writable: the image's prebuilt standard library is copied once per runner.
    with _go_cache_ready:
        if not os.path.isdir(GO_CACHE):
            shutil.copytree(f'{TOOLS}/go/cache', GO_CACHE)


def read_template(name):
    with open(f'{TOOLS}/wrappers/{name}') as f:
        return f.read()


def first_error(language, output, offset, user_file):
    """The first error the compiler gave in the person's own file: its message and its line there."""
    if language == 'rust':
        for line in output.splitlines():
            try:
                d = json.loads(line)
            except ValueError:
                continue
            if d.get('level') != 'error':
                continue
            span = next((s for s in d.get('spans', []) if s.get('is_primary')), None)
            n = span['line_start'] - offset if span else None
            message = d.get('message', 'the code does not compile')
            if span and span.get('label'):
                message = f"{message}: {span['label']}"
            return message, (n if n is not None and n > 0 else None)
        return None, None
    pattern = re.compile(r'(?:^|/)' + re.escape(user_file) + r':(\d+):(?:\d+:)?\s*(?:error:|fatal error:)?\s*(.*)$')
    for line in output.splitlines():
        m = pattern.search(line)
        if m and (language == 'go' or 'error' in line):
            return m.group(2).strip(), int(m.group(1)) - offset
    for line in output.splitlines():
        if 'error' in line.lower():
            return line.strip(), None
    return None, None


def compile_code(job):
    if KIND != 'toolchains':
        return {'ok': False, 'kind': 'runtime', 'message': 'this compute runner does not compile', 'log': ''}
    language = job['language']
    source = job['source']
    if language not in ('rust', 'c', 'cpp', 'go'):
        return {'ok': False, 'kind': 'runtime', 'message': f'no toolchain for {language}', 'log': ''}
    env = compile_env()
    started = time.monotonic()
    with tempfile.TemporaryDirectory(prefix='compile-', dir='/tmp') as work:
        out = os.path.join(work, 'main.wasm')
        offset = 0
        if language == 'rust':
            prefix = read_template('rust/prefix.rs')
            suffix = read_template('rust/suffix.rs')
            offset = prefix.count('\n')
            user_file = 'main.rs'
            with open(os.path.join(work, user_file), 'w') as f:
                f.write(prefix + source + '\n' + suffix)
            argv = ['rustc', '--edition', '2021', '--target', 'wasm32-wasip1', '-C', 'opt-level=2', '-C', 'strip=symbols', '--error-format=json',
                    '-L', f'dependency={TOOLS}/rust/deps', *[a for e in rust_externs() for a in ('--extern', e)], '-o', out, user_file]
            steps = [argv]
        elif language in ('c', 'cpp'):
            ext = 'c' if language == 'c' else 'cpp'
            user_file = f'user.{ext}'
            with open(os.path.join(work, user_file), 'w') as f:
                f.write(source)
            shutil.copy(f'{TOOLS}/wrappers/{language}/wrapper.{ext}', os.path.join(work, f'wrapper.{ext}'))
            cc = 'clang-19' if language == 'c' else 'clang++-19'
            base = [cc, '--target=wasm32-wasi', '-O2', f'-I{TOOLS}/{language}/include']
            extra = ['-std=gnu17'] if language == 'c' else ['-std=gnu++20', '-fno-exceptions']
            header = 'silo.h' if language == 'c' else 'silo.hpp'
            steps = [
                [*base, *extra, '-include', header, '-Dmain=silo_user_main', '-c', user_file, '-o', 'user.o'],
                [*base, *extra, '-c', f'wrapper.{ext}', '-o', 'wrapper.o'],
                [*base, 'user.o', 'wrapper.o', *([f'{TOOLS}/c/lib/cJSON.o'] if language == 'c' else []), '-lm', '-o', out],
            ]
        else:
            ensure_go_cache()
            user_file = 'user.go'
            with open(os.path.join(work, user_file), 'w') as f:
                f.write(source)
            shutil.copy(f'{TOOLS}/wrappers/go/silo_main.go', os.path.join(work, 'silo_main.go'))
            with open(os.path.join(work, 'go.mod'), 'w') as f:
                f.write('module silo\n\ngo 1.21\n')
            steps = [['go', 'build', '-trimpath', '-ldflags=-s -w', '-o', out, '.']]
        log = ''
        for argv in steps:
            r = run_process(argv, b'', timeout_s=COMPILE_SECONDS, address_bytes=8 << 30, cpu_s=COMPILE_SECONDS, out_cap=4 << 20,
                            err_cap=4 << 20, cwd=work, env=env)
            output = r['stderr'] + r['stdout'].decode('utf-8', 'replace')
            log += output
            if r['ended'] == 'timeout':
                return {'ok': False, 'kind': 'timeout', 'message': 'compiling took too long', 'log': log[-65536:]}
            if r['code'] != 0:
                if re.search(r"cannot find function `main` in|undefined: Main\b|undefined symbol: silo_user_main", output):
                    name = 'Main' if language == 'go' else 'main'
                    return {'ok': False, 'kind': 'no_main', 'message': f'the code defines no function {name}', 'log': log[-65536:]}
                message, line = first_error(language, output, offset, user_file)
                if line is not None and line > source.count('\n') + 1:
                    line = None
                result = {'ok': False, 'kind': 'syntax', 'message': message or 'the code does not compile', 'log': log[-65536:]}
                if line is not None:
                    result['line'] = line
                return result
        size = os.path.getsize(out)
        if size > MAX_MODULE_BYTES:
            return {'ok': False, 'kind': 'output', 'message': f'the module is more than {MAX_MODULE_BYTES >> 20} MB', 'log': ''}
        with open(out, 'rb') as f:
            module = f.read()
    return {
        'ok': True, 'module': base64.b64encode(module).decode('ascii'), 'sha256': hashlib.sha256(module).hexdigest(),
        'lineOffset': offset, 'toolchain': VERSIONS.get('c' if language == 'cpp' else language),
        'trace': {'backend': 'container', 'compileMs': round((time.monotonic() - started) * 1000), 'moduleBytes': len(module)},
    }


# ----- What it says about itself, and serving -----

def facts():
    try:
        socket.create_connection(('1.1.1.1', 53), timeout=1).close()
        network = True
    except OSError:
        network = False
    try:
        with open('/opt/silo/.probe', 'w'):
            pass
        writable_root = True
    except OSError:
        writable_root = False
    return {'kind': KIND, 'pid': os.getpid(), 'uid': os.getuid(), 'environment': sorted(os.environ.keys()), 'network': network,
            'writableRoot': writable_root, 'toolchains': VERSIONS, 'python': sys.version.split()[0]}


def answer(request):
    op = request.get('op')
    if op == 'facts':
        return {'facts': facts()}
    job = request.get('job')
    if not isinstance(job, dict):
        return {'error': 'the request carries no job'}
    with SLOTS:
        try:
            if op == 'run':
                return {'outcome': run_python(job)}
            if op == 'compile':
                return {'outcome': compile_code(job)}
        except Exception as e:  # The runner's own fault, not the code's.
            return {'error': f'{type(e).__name__}: {e}'}
    return {'error': f'unknown operation {op!r}'}


def serve_stdio():
    out = sys.stdout

    def handle(line):
        try:
            request = json.loads(line)
        except ValueError:
            return
        reply = answer(request)
        reply['id'] = request.get('id')
        text = json.dumps(reply)
        with LOCK:
            out.write(text + '\n')
            out.flush()

    for line in sys.stdin:
        if line.strip():
            threading.Thread(target=handle, args=(line,), daemon=True).start()


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def reply(self, status, value):
        body = json.dumps(value).encode('utf-8')
        self.send_response(status)
        self.send_header('content-type', 'application/json')
        self.send_header('content-length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path == '/healthz':
            return self.reply(200, {'ok': True})
        if self.path == '/facts':
            return self.reply(200, facts())
        return self.reply(404, {'error': 'not found'})

    def do_POST(self):
        op = {'/run': 'run', '/compile': 'compile'}.get(self.path)
        if op is None:
            return self.reply(404, {'error': 'not found'})
        length = int(self.headers.get('content-length') or 0)
        if length > MAX_REQUEST_BYTES:
            return self.reply(413, {'error': 'the request is too large'})
        try:
            job = json.loads(self.rfile.read(length))
        except ValueError:
            return self.reply(400, {'error': 'the request is not JSON'})
        reply = answer({'op': op, 'job': job})
        return self.reply(200 if 'outcome' in reply else 500, reply)


if __name__ == '__main__':
    if len(sys.argv) >= 2 and sys.argv[1] == '--stdio':
        serve_stdio()
    elif len(sys.argv) >= 3 and sys.argv[1] == '--listen' and sys.argv[2].isdigit():
        server = ThreadingHTTPServer(('0.0.0.0', int(sys.argv[2])), Handler)
        signal.signal(signal.SIGTERM, lambda *_: threading.Thread(target=server.shutdown).start())
        print(json.dumps({'level': 'info', 'event': 'compute_runner.listening', 'kind': KIND, 'port': server.server_address[1]}), file=sys.stderr, flush=True)
        server.serve_forever()
    else:
        print('usage: computeRunner.py --stdio | --listen PORT', file=sys.stderr)
        sys.exit(2)
