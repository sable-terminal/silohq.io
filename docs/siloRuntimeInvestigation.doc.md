# Runtime investigation (ENG-620): findings so far

15 December 2026. Decision 3 asks for the execution backends to be chosen on measured evidence. This records the
measurements made so far, on a development machine, and what they do and do not settle. Two things still wait: the
measurements on GKE Sandbox nodes, and Firecracker on a KVM host (listed at the end).

## Method

One workload, written once per language with the same arithmetic: Holt–Winters additive forecasting (weekly season,
28 days ahead) over generated daily series, at two sizes: 10 series of a year, and 200 series of five years (365,000
points). Every engine returned the same checksum, to the sixth decimal place, so each ran the same computation.

A second set of workloads uses the numerical libraries (numpy, SciPy, scikit-learn, statsmodels). It ran unchanged in
native CPython and in Pyodide, CPython compiled to WebAssembly with those libraries.

Where it ran:
- an Apple M-series laptop, 8 cores;
- Linux measurements inside Docker Desktop's virtual machine (linuxkit 6.12, arm64, 8 CPUs) on the same laptop;
- gVisor (runsc release-20261207.4) run rootless inside that container, on its systrap platform, with cgroups ignored.
  This is nested and unlike GKE Sandbox, so its figures show the shape of the costs, not production numbers.

Versions:

| Component | Version |
|---|---|
| Node on the laptop | 25.2.1 (V8 14.1) |
| Node in the containers | 18 (Debian's, for the first measurements); 24.24.0 for Pyodide |
| CPython | 3.9 (laptop); 3.11 (container); 3.12.16 with the libraries |
| Wasmtime | 29.0.1 |
| Rust | 1.100.1, wasm32-wasip1 |
| Go | 1.27.4, wasip1 |
| C and C++ | Debian's clang 19.1.7 with Debian's WASI C library (a 2022 snapshot) and libc++ 19, wasm32-wasi |
| Native libraries | numpy 2.5.5, SciPy 1.18.1, scikit-learn 1.10.0, statsmodels 0.15.0 |
| Pyodide | 314.0.8 (CPython 3.14), with numpy 2.4.6, SciPy 1.18.0, scikit-learn 1.8.0, statsmodels 0.14.6 |

Single runs, except where a range or three runs are shown. The scripts are in the session scratchpad (runtime/), not the
repository.

The wasi-sdk release (35) was not used: running its downloaded compiler on the laptop was refused. Debian's packaged
clang, inside the benchmark container, compiled the same C and C++ instead.

## Speed

Milliseconds. "Compute" is the workload's own timing; "end to end" includes starting the engine or process.

| Engine | Small, end to end | Large, compute | Large, end to end |
|---|---|---|---|
| **Today's sandbox, Python** (CPython for WASI on V8, a worker thread) | 99–204 | — | 928–951 |
| **Today's sandbox, TypeScript** (QuickJS on V8) | 56–65 | — | 215–268 |
| Python 3.11, native (container) | 8 | 84 | 92 |
| Python 3.11 under gVisor | 32 | 84 | 118 |
| Python 3.11 with numpy (naive: the recurrence stays a loop) | 60 | 173 | 212 |
| Rust, native | 3 | 3.0 | 3 |
| Rust → WebAssembly on Wasmtime | 44 | 10.0 | 33 |
| Rust → WebAssembly on V8 (Node, laptop) | — | 6.4 | 8 |
| C, native (container) | — | 3.0 | — |
| C → WebAssembly on Wasmtime | — | 7.4–7.7 | — |
| C → WebAssembly on V8 (Node, laptop) | — | 5.9–6.1 | 55, of which Node's own start is 45 |
| C++ → WebAssembly on Wasmtime | — | 7.9–12.0 | — |
| C++ → WebAssembly on V8 (Node, laptop) | — | 6.0–6.1 | 56 |
| Go, native (laptop) | — | 6–9 | — |
| Go → WebAssembly on V8 (Node, laptop) | — | 7.9 | 23 |
| Go → WebAssembly on Wasmtime | 244 | 58.8 | 112 |

Starting:
- a trivial Wasmtime run: 25 ms, including compiling the module;
- a gVisor sandbox (runsc do /bin/true): 16–35 ms;
- a WebAssembly module on V8: compiled in 0–2 ms and instantiated in 1–8 ms (C, C++, Rust and Go modules of 0.13 to
  2.5 MB).

Eight large runs at once:
- today's sandbox: 2,006 ms in all. The pool runs four at a time, so the second four waited: about 1,000 ms each for the
  first four, about 2,000 ms for the rest.
- native Python: 176 ms;
- Python under gVisor: 427 ms.

## Memory per run

Peak resident memory. On Linux it was measured with GNU time; for gVisor also from the container's own memory account
(cgroup). On the laptop, Node's own resource usage was used.

| Engine | Peak resident memory | What it adds |
|---|---|---|
| An empty process (/bin/true, Linux) | 0.7 MB | — |
| Python 3.11, idle / running the large forecast | 6.9 / 8.9 MB | — |
| Python 3.11 with numpy, large forecast | 29 MB | — |
| Rust, native, large | 1.9 MB | — |
| Python 3.11 under gVisor, large | 33 MB (largest process); 18–20 MB (container account) | 13–24 MB a sandbox, against 5 MB for the plain container |
| gVisor starting /bin/true | 28 MB (largest process); 13–16 MB (container account) | |
| Wasmtime running C / Rust / Go, large | 31 / 35 / 123 MB | |
| Node, doing nothing (laptop) | 43 MB | — |
| Node running a C, C++ or Rust module, large | 48 MB | 5 MB (the module's own memory: 128 KB to 1 MB) |
| Node running the Go module, large | 63 MB | 20 MB (its own memory: 6.5 MB) |
| Silo's server code loaded, no run | 75.5 MB | — |
| Today's sandbox, one Python run | 237 MB | 162 MB, including compiling the CPython module once (kept for later runs) |
| Today's sandbox, four Python runs at once | 345 MB | about 36 MB for each run after the first |
| Today's sandbox, eight Python runs at once | 349 MB | the same as four: the pool runs four at a time |
| Today's sandbox, one / four TypeScript runs | 114 / 186 MB | 38 MB, then about 24 MB for each further run |

The two gVisor figures bound it: the largest single process overstates what a sandbox adds, and the container's account
understates it, because shared file pages are charged to whichever container first read them.

## Numerical libraries in WebAssembly

The same script in native CPython 3.12 (Linux container, 8 CPUs) and in Pyodide on Node 24 (the same container
machine). Milliseconds; Pyodide's figures are its second and third runs, with its packages already cached.

| Case | Native, 8 threads | Native, one thread | Pyodide (one thread) | Pyodide against one native thread |
|---|---|---|---|---|
| Starting the interpreter | — | — | 1,013–1,081 | |
| Loading the four packages | — | — | 2,078–2,189 | |
| Importing them | 218–561 | 136–183 | 3,469–3,604 | about 20× |
| numpy least squares, 100,000 × 20 | 48–75 | 19–21 | 50–51 | 2.6× |
| numpy matrix product, 500 × 500 | 3.5–7.6 | 4.9–5.2 | 80–83 | 16× |
| SciPy minimise, Rosenbrock in 20 dimensions | 44–75 | 21–32 | 83–87 | 3–4× |
| scikit-learn k-means, 50,000 × 8, k = 8 | 64–77 | 110–159 | 138 | about 1× |
| scikit-learn random forest, 50 trees, 10,000 × 10 | 1,809–1,977 | 1,833–1,934 | 2,876–3,012 | 1.6× |
| statsmodels Holt–Winters fitted, 20 series × 1,825 | 3,721–3,736 | 2,899–3,191 | 4,586–4,607 | 1.5× |
| Peak resident memory, whole process | 235–263 MB | 218–220 MB | 930–935 MB (WebAssembly heap 269 MB) | about 4× |

Every case gave the same answer in both, except the random forest (−86.084 against −88.369). The two scikit-learn
versions differ (1.8.0 against 1.10.0), so the trees were not built the same way.

The first Pyodide run fetched its packages from a public CDN (jsdelivr) and cached them. An air-gapped cell would serve
them from its own mirror.

## Size of the container tier's library image

Python 3.12 (slim) with numpy, SciPy, scikit-learn, statsmodels, pandas and OR-Tools, for arm64:
- about 200 MB to transfer;
- 935 MB unpacked.

The base image alone is 45 MB to transfer and 213 MB unpacked.

## Escape surface

What each candidate's published security model says, and what was disclosed against it in 2026. The sources are listed
after this section. Where only secondary reporting was found, it says so.

**Today's sandbox (WebAssembly on V8, in a worker thread of Silo's server process).**
- The boundary is V8's WebAssembly isolation alone.
- There is no operating-system sandbox around the worker thread: it shares the server process, which holds the
  database connections and secrets.
- Node is built without V8's own sandbox, V8's in-process layer against heap corruption. This was checked on both
  versions used: v8_enable_sandbox is 0 on Node 25.2.1 and on Node 24.24.0.
- In 2026, several V8 bugs were exploited in the wild in Chrome, including CVE-2026-11645 (June) and CVE-2026-87491
  (September), both reported as out-of-bounds memory flaws in V8's JavaScript and WebAssembly engine. In Chrome these
  gave code execution inside the renderer's sandbox. Node has no such sandbox, so the same class of bug in Node gives
  the server process.
- Node's documentation says its own WASI module is not a sandbox: "do not rely on it to run untrusted code". Silo does
  not use that module. Its Python runs against an in-memory WASI implementation with no host files, so that warning
  does not apply to Silo.
- What limits the exposure today: the code Silo runs is interpreted by engines Silo ships (CPython, QuickJS). Generated
  code never reaches V8's WebAssembly compilers as WebAssembly. An attacker would first need a bug in CPython or QuickJS,
  then one in V8.

**Compiled languages on the same V8.**
- This changes the exposure. The WebAssembly module itself would be generated, by the AI FDE or a person.
- V8's WebAssembly compilers become directly reachable by it: the class of bug exploited in Chrome this year.
- So compiled modules should not run in Silo's server process.

**Wasmtime.**
- Its model:
  - guard regions around linear memory, 2 GB before it by default;
  - Spectre mitigations on table accesses and br_table;
  - a capability model for files;
  - its own Rust implementation.
- 2026 disclosures:
  - April: CVE-2026-34971, critical, published by the Bytecode Alliance. A Cranelift miscompilation on aarch64 let a
    guest module escape the sandbox. It was fixed in 36.0.7, 42.0.2 and 43.0.1. One report says hosts with Spectre
    mitigations on (the default) were not affected.
  - October: two further critical Cranelift escapes (CVE-2026-115889 and CVE-2026-115893), found only in secondary
    reporting. They have not been checked against the primary advisory.
- The version measured here (29.0.1) is old; any adoption would use a current release.

**gVisor.**
- Two layers:
  - The Sentry, a kernel written in Go, answers every system call itself; none is passed through to the host.
  - The Sentry itself is held by a seccomp filter to a small set of host calls.
  - Its policy treats an exploit of the Sentry alone as insufficient for an escape.
- 2026 disclosures:
  - September: CVE-2026-96812, a host-root escape through a /dev/cuse device passed through on hosts with CUSE enabled.
  - December: researchers published four chained flaws that reach host root from a malicious image, in the default
    configuration (systrap, DirectFS on). The chain affects release-20261019.0 to release-20261109.0 and is fixed in
    release-20261130.0. A further DirectFS bypass is reported as still under review.
- The runsc measured here (release-20261207.4) is after that fix.

**Firecracker.**
- Its design treats every guest vCPU as running malicious code from the moment it starts.
- The main barrier is hardware virtualisation (KVM) with a deliberately small device model.
- Seccomp filters on each thread and the jailer (chroot, cgroups, dropped privileges) are further layers.
- Of the three, it is the strongest boundary, and the only one that needs KVM.

**What follows.**
- No boundary here is free of escapes. Each tier needs a second, independent layer, and nothing inside any tier may
  hold Silo's credentials or reach its network.
- The WebAssembly tier moves out of the server process into a runner process (ENG-629). The runner holds no credentials and no
  network, runs under a seccomp filter, and in hosted cells runs inside gVisor.
  - Instantiating a module took 1–8 ms here, so a warm runner keeps the speed measured above.
  - Today's Python and TypeScript runs should move to the same runner. The exposure is lower for them, as above, but
    the server process is the most valuable target in a cell.
- gVisor pods:
  - run on their own node pool, away from Silo's services;
  - carry no credentials or network;
  - have runsc kept current. GKE Sandbox does this in hosted cells; a self-managed cell must do it itself.
  - Running with DirectFS off is measured on GKE before the decision (below).
- Firecracker stays the option for customers who require virtual-machine isolation.

Sources:
- [Wasmtime security](https://docs.wasmtime.dev/security.html)
- [Wasmtime's April 9, 2026 security advisories](https://bytecodealliance.org/articles/wasmtime-security-advisories)
- [NVD: CVE-2026-34971](https://nvd.nist.gov/vuln/detail/CVE-2026-34971)
- [The Hacker News: two critical Wasmtime flaws (October 2026)](https://thehackernews.com/2026/10/two-critical-wasmtime-flaws-could-let.html)
- [gVisor security model](https://gvisor.dev/docs/architecture_guide/security/)
- [gVisor security and vulnerability reporting](https://gvisor.dev/security/)
- [Corgea: gVisor systrap and DirectFS escape (December 2026)](https://corgea.com/research/gvisor-systrap-directfs-sandbox-escape-host-root-december-2026/)
- [Cloud Security Alliance: gVisor sandbox escape research note](https://labs.cloudsecurityalliance.org/research/csa-research-note-gvisor-sandbox-escape-agent-isolation-2026/)
- [The Hacker News: four chained gVisor flaws](https://thehackernews.com/2026/12/researchers-chain-four-gvisor-flaws-to.html)
- [Firecracker design](https://github.com/firecracker-microvm/firecracker/blob/main/docs/design.md)
- [Cloud Security Alliance: Chrome V8 zero-day research note (September 2026)](https://labs.cloudsecurityalliance.org/research/csa-research-note-chrome-v8-zeroday-2026-20260915-csa-styled/)
- [SecurityWeek: fifth Chrome zero-day exploited in 2026](https://securityweek.com/google-patches-5th-chrome-zero-day-exploited-in-2026)
- [Node.js WASI documentation](https://nodejs.org/download/release/latest-v24.x/docs/api/wasi.html)
- [The V8 sandbox](https://v8.dev/blog/sandbox)

## A self-managed, air-gapped cell

What each tier needs to run with no outside connection. This is worked out from how each tier is built; it has not
been tried on an air-gapped install.

- **WebAssembly tier.**
  - The engines it runs today (CPython for WASI, QuickJS) ship inside Silo's own packages, so it already works offline.
  - Compiled languages need their toolchains in the cell: Rust with its WebAssembly target, a C and C++ toolchain with
    the WASI libraries, and Go. They ship as an image and compile inside the container tier, not in the server.
- **Container tier.**
  - runsc is one static binary, installed as a containerd runtime with a RuntimeClass. GKE Sandbox is not available
    off Google Cloud, so a self-managed cell installs and updates runsc itself.
  - The library image is mirrored into the cell's registry: about 200 MB to transfer for the set above.
  - Its package set is fixed at release. Nothing is installed at run time, and the pods have no network anyway.
  - D432's hardened pods are different: they are never air-gapped, because the command-line tools they run need their
    providers.
- **Pyodide, if used.** Its packages come from a public CDN by default; a cell would serve them from its own mirror.

## What the figures say

1. **Today's sandbox is the ceiling for heavy work, not for small functions.**
   - Its Python is about ten times slower than native CPython on this workload (about 930 ms against 84), plus about
     90 ms to start, and its pool runs four at a time.
   - Each Python run holds about 36 MB, plus about 125 MB once for the compiled engine.
   - For a function over a page of rows that is fine. For a scheduled forecast over a large estate, or the Workspace
     computing while someone waits, it is the limit.
   - TypeScript on QuickJS is about four times faster than its Python.
2. **Compiled code in WebAssembly is where heavy computation belongs.**
   - C, C++ and Rust compiled to WebAssembly ran the large case in 6–12 ms: about 100 times faster than the sandbox's
     Python, and two to four times native.
   - Each needed about 5 MB beyond Node's own.
   - Go compiled to WebAssembly was close to native on V8, but needed four times the memory.
3. **V8 is not slower than Wasmtime here.**
   - On these modules V8 was as fast or faster: C 6.0 against 7.5 ms, Rust 6.4 against 10, Go 7.9 against 58.8.
   - Performance gives no reason to change engine.
   - Wasmtime's case rests on what V8 lacks: deterministic fuel metering, the component model (typed interfaces
     between generated modules and Silo, which the SDK needs), and running without Node. That case is about interfaces
     and control, not speed.
4. **The libraries belong in the container tier, not in WebAssembly.**
   - Pyodide carried numpy, SciPy, scikit-learn and statsmodels, with the same answers, at one to three times native
     compute (16 times for matrix products).
   - But each process took 6.6–6.9 s to start with those packages and about 930 MB of memory, against about
     220 MB natively.
   - Libraries are also not automatically faster: numpy made the sequential forecast slower (173 against 84 ms). They
     pay off for vectorisable work and for what they already implement: fitted models, optimisation, clustering.
5. **gVisor costs start time and some memory, not compute.**
   - Compute was unchanged under it.
   - Each sandbox added 16–35 ms to start and roughly 13–24 MB.
   - Eight at once took about 2.4 times as long as eight plain processes.
   - For jobs, services and library work that is a small price for kernel-level isolation.
6. **Where code runs matters as much as how fast.**
   - Today's sandbox runs inside the server process, with V8's sandbox not built in.
   - Running generated WebAssembly there would expose the class of V8 bug exploited this year.
   - The WebAssembly tier needs its own process, without credentials.

## Provisional recommendation

Provisional, until the remaining measurements below are made:
- **WebAssembly tier**: a separate runner process, out of the server (ENG-629).
  - It holds no credentials and no network, and runs under a seccomp filter.
  - In hosted cells it runs inside gVisor.
  - It runs on V8, kept warm.
  - It carries today's Python and TypeScript, plus compiled languages: Rust, C and C++ to wasm32-wasip1, and Go to
    wasip1. Go is the most memory-hungry, about 20 MB a run.
  - Its pool size and limits are raised for scheduled, non-interactive runs.
  - Wasmtime is adopted in the runner only if the SDK's typed host interfaces (the component model) or fuel metering
    are needed. It is measured then, at a current release.
- **Container tier**: gVisor, extending D432's hardened pods.
  - It carries the library ecosystem, jobs and services, from a fixed, mirrored image.
  - It runs on its own node pool, without credentials or network.
- **Pyodide**: not adopted. The container tier carries the same libraries in a quarter of the memory and a fraction of
  the start time, and runsc works air-gapped.
- **Firecracker**: only where a customer requires virtual-machine isolation, on hosts with KVM.

## Still to measure before the decision

- **gVisor as GKE Sandbox, on GKE nodes**, for a few hours on a small cluster with a sandbox node pool, at an estimated
  cost under £10. Not done yet: the Google Cloud sign-ins on the development machine have expired. To measure:
  - start time and compute;
  - I/O overhead;
  - eight to sixty-four pods at once;
  - memory per pod;
  - the library image's start;
  - the cost of DirectFS off.
- **Firecracker** on a KVM host. Not possible on this laptop or inside Docker Desktop. A Google Cloud VM with nested
  virtualisation would do, once signed in.
- **An air-gapped install**, to confirm the list above in practice.
