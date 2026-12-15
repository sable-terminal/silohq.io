# Runtime investigation (ENG-620): interim findings

15 December 2026. Decision 3 asks for the execution backends to be chosen on measured evidence. This records the first
measurements, made on a development machine, and what they do and do not settle. The final choice waits for the
measurements listed at the end, on the machines Silo actually runs on.

## Method

One workload, written once per language with the same arithmetic: Holt–Winters additive forecasting (weekly season,
28 days ahead) over generated daily series, at two sizes: 10 series of a year, and 200 series of five years (365,000
points). Every engine returned the same checksum, to the sixth decimal place, so each ran the same computation.

Where it ran:
- an Apple M-series laptop, 8 cores;
- Linux measurements inside Docker Desktop's virtual machine (linuxkit 6.12, arm64);
- gVisor (runsc release-20261207.4) run rootless inside that container, on its systrap platform, with cgroups ignored.
  This is nested and unlike GKE Sandbox, so its figures show the shape of the costs, not production numbers.
- Wasmtime 29.0.1; Rust 1.100.1 (wasm32-wasip1); Go 1.27.4 (wasip1); Node 22 on the laptop, Node 18 in the container;
  CPython 3.9 (laptop) and 3.11 (container).

Single runs, except where three are shown. The scripts are in the session scratchpad (runtime/), not the repository.

## Figures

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
| Go, native (laptop) | — | 6–9 | — |
| Go → WebAssembly on V8 (Node, laptop) | — | 7.9 | 23 |
| Go → WebAssembly on Wasmtime | 244 | 58.8 | 112 |

Starting:
- a trivial Wasmtime run: 25 ms, including compiling the module;
- a gVisor sandbox (runsc do /bin/true): 16–35 ms;
- a WebAssembly module on V8: compiled in 0–2 ms and instantiated in 1–7 ms (Rust and Go modules of 2.5 MB at most).

Eight large runs at once:
- today's sandbox: 2,006 ms in all. The pool runs four at a time, so the second four waited: about 1,000 ms each for the
  first four, about 2,000 ms for the rest.
- native Python: 176 ms;
- Python under gVisor: 427 ms.

Isolation under gVisor, checked:
- an outbound connection was refused (no network);
- the code saw gVisor's own kernel (4.19.0-gvisor), not the host's (6.12.54-linuxkit).

## What the figures say

1. **Today's sandbox is the ceiling for heavy work, not for small functions.** Its Python is about ten times slower than
   native CPython on this workload (about 930 ms against 84), plus about 90 ms to start. Its pool runs four at a time.
   For a function over a page of rows that is fine; for a scheduled forecast over a large estate, or the Workspace
   computing while someone waits, it is the limit. TypeScript on QuickJS is about four times faster than its Python.
2. **Compiled code in WebAssembly is where heavy computation belongs.** Rust compiled to WebAssembly ran the large case
   in 6–10 ms, about 100 times faster than the sandbox's Python and two to three times native Rust, with the same
   isolation (no file, network or host). Go compiled to WebAssembly was close to native on V8.
3. **V8 is not slower than Wasmtime here.** On these modules V8 (which the sandbox already uses) was faster: Rust 6.4
   against 10 ms, Go 7.9 against 58.8 ms. Performance gives no reason to change runtime. Wasmtime's case rests on what V8
   lacks: deterministic fuel metering, the component model (typed interfaces between generated modules and Silo, which
   the SDK needs), and running outside Node. That case is about interfaces and control, not speed.
4. **Libraries are not automatically faster.** numpy made this sequential recurrence slower (173 against 84 ms),
   because the loop stays in Python. Libraries pay off for vectorisable work (matrix algebra, model fitting), so the
   container tier's value is the ecosystem (SciPy, scikit-learn, statsmodels, OR-Tools), not raw speed.
5. **gVisor costs start time, not compute.** Compute was unchanged under it; each sandbox added 16–35 ms to start, and
   eight at once took about 2.4 times as long as eight plain processes. For jobs, services and library work that is a
   small price for kernel-level isolation.

## Provisional recommendation

Provisional, until the remaining measurements below are made:
- **WebAssembly tier:** keep V8, through the existing worker pool, and add compiled languages to it:
  - Rust, C and C++ to wasm32-wasip1;
  - Go to wasip1.
  Raise the pool's size and the limits for scheduled, non-interactive runs. Adopt Wasmtime only if the SDK's typed host
  interfaces (the component model) or fuel metering are needed, and measure it then as a sidecar.
- **Container tier:** gVisor, extending D432's hardened pods, for the library ecosystem, jobs and services.
- **Firecracker:** only where a customer requires virtual-machine isolation, on hosts with KVM.

## Still to measure before the decision

- **gVisor as GKE Sandbox, on GKE nodes.** Start time, compute and I/O overhead, and eight to sixty-four at once. This
  needs a small GKE cluster with a sandbox node pool for a few hours: an estimated cost under £10.
- **Firecracker** on a KVM host. Not possible on this laptop or inside Docker Desktop.
- **Numerical libraries in WebAssembly** (Pyodide builds of numpy, SciPy, scikit-learn), against the same libraries in
  the container tier: whether the light tier can carry them, and at what memory cost.
- **C and C++** through wasi-sdk.
- **Memory overhead per run**, for each tier.
- **A self-managed, air-gapped cell:** the container tier's images and package set mirrored, runsc as a runtime class.
- **Escape-surface review** of each candidate, from their published security models and advisories.
