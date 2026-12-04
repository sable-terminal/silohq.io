# Background work

On 4 December 2026 Tommy asked for chat responses, connectors and everything else that takes time to run as background
jobs, "so long waiting times don't hold up a user's day".

This document is the programme's record.

## Where it starts

About 30 routes hold the browser's request open while the work is done, for up to four and a half minutes (the client's
timeout for each). The person watches a spinner. If they leave, nothing on the page says the work is still going.

| Group | Routes | What the person waits for |
|---|---|---|
| Ask | askQuestion, narrateResult, listAskBehind, runAskChecks | An answer: planning, reading the systems, the web, recording |
| Connections | draftConnector, inferConnection, findTextTables, keepTextFinding, listConnectionSetupQuestions | A connector written, a schema inferred, text read |
| Analysis | runRecognitionScan, investigateRecognition, computeRecognitionAssociations, runSimulationScenario, openSimulationBranch, measureOntologyMetrics | A scan, a simulation, metrics |
| Building | previewPipeline, trainMlModel, runFunctionEval, predictMlModel, runMediaSyncNow, registerAssetModel, registerSpatialPlan, exportToFiles | A preview, a model trained, an export filed |
| Writes | proposeMutation | A change previewed against the systems |

What happens today:
- **Leaving does not stop the work.** The gateway does not cancel the call to the service when the browser goes, so the
  service finishes and records what it made. But nothing on the page shows it is still running, and nothing appears
  until it is done.
- **Simulation runs are half there.** A run is recorded as running first, and a notification is raised when it
  completes. The browser still waits for the run.
- **A long request is fragile.** A laptop that sleeps, a proxy or load balancer that closes connections it thinks are
  idle, or a redeploy of the service ends the request. A redeploy also ends the work, because a service waits only a
  short time for requests in flight before it stops.

Interactive reads stay as requests: readObjectView, readSeries, resolveActionTargets, runOntologyObjectSet and
runAppVariable. They read live systems and are usually quick; their long timeouts are ceilings, not the expected wait.

## The design

One mechanism, used by every long operation.

**A job is recorded, and the request returns at once.** The route checks what it can check straight away
(permissions, input, limits). It records the work's own record in a visible "working" state: an Ask turn, a connector
build, a scan run, a simulation run. It queues a job that names that record, and answers 202 with both.

**Jobs live in one table**, `platform.background_jobs`, under row-level security by organisation as every table is. A
job holds:
- references only, never values: the kind, who asked (membership and session), the record it fills, and the stage it
  has reached;
- its status: queued, running, succeeded, failed, cancelled or interrupted;
- when it was queued, started, last heard from and finished, and why it failed.

The values stay where they already live: an Ask question sealed in the question vault, a connector's documentation on
its build.

**The owning service runs its own jobs.** Each service that owns a kind of job runs a worker:
- It claims queued jobs with `for update skip locked`, so replicas share the queue and no job runs twice.
- It reports in every few seconds while it works.
- When the service is stopped, the worker stops claiming and lets work in flight finish within the drain time.
- A job whose worker stops reporting is claimed again, once. A second loss marks it interrupted, and the person is told
  plainly to run it again. Charges are keyed (an Ask question is charged once however often it is tried), so a retry is
  never charged twice.

**A job runs as the person who asked.** It carries their organisation, membership, user and session, as a request
does. The permission checks a service makes on every request (the policy service decides, deny wins) are made again
when the job runs, against the person's access then, not when they asked.
- If the session has ended (signed out, expired, or revoked by an administrator or a security response), the job stops
  and says why.
- An AI agent's or an API client's limits apply as they do to a request.

**The person sees it, and can leave.**
- The page shows the record as working, with the stage it has reached. It survives a reload, because the record exists
  from the start.
- A "Working on" indicator in the header lists the person's jobs that are still running, each linking to where its
  result will appear.
- When a job finishes, the person is told: in the page if they are on it, and otherwise by a notification (the bell,
  and Home's "What needs you").
- A queued or running job can be cancelled where cancelling is safe. A run that has started writing is not cancelled
  half way.

**API clients choose.** The routes API clients and the SDK call (runStructuredPlan, runNamedPlan, compileQuestion) keep
answering in the request by default, as their callers expect. They gain a way to ask for a job instead.

## Order

1. **The foundation**: the table, its model and repo; the worker in the service runtime; routes to list, read and cancel
   one's own jobs; the header indicator, the page hook and notifications; tests for claiming, losing a worker, an ended
   session and a cancelled job.
2. **Ask**: a question becomes a turn that is working, then answered. The composer says Silo is still working on the
   last question; another thread can be started meanwhile. The thread rail marks threads with an answer coming.
3. **Connections**: drafting a connector, inferring a schema, reading text, setup questions.
4. **Analysis**: scans, investigations, associations, simulation runs and branches, metrics.
5. **Building**: pipeline previews, training, evaluations, predictions, media syncs, asset models, spatial plans,
   exports.
6. **Writes**: a change's preview.

Each step ships with its browser tests updated: the work is asked for, the page shows it working, the person leaves,
comes back and finds the result, and a notification says it finished.

## Done

### 1. The foundation (4 December 2026)

**What a job is.**
- Jobs are rows in `platform.background_jobs`, under row-level security by organisation.
- The model, schema and repo are generated as for every table; the runtime is `src/services/jobs/jobs.service.ts`.

**How a job runs.**
- Each owning service runs a worker (`jobWorker`).
- The worker claims jobs through `platform.claim_background_jobs`, which returns identifiers only. It then loads and
  runs each job under that job's organisation.
- While it works, it reports in every few seconds. A route that enqueues can wake the worker, so a job starts at once.

**As whom it runs.**
- A job runs with its asker's organisation, membership, user and session, and every permission is checked again when
  it runs.
- `iam.session_live` answers only yes or no. It is checked when a job starts and each time the job reports in; once the
  session has been revoked or has expired, the job stops and says so.

**How a job ends.**
- A job cancelled before it starts never runs. One cancelled while running stops at its next safe point.
- A job whose worker goes quiet is claimed again once. Lost twice, it is interrupted with "Silo stopped while working on
  it. Ask for it again."
- A failure shows Silo's own words where the asker can act on them, and "Something went wrong while Silo worked on it"
  otherwise. It never shows an internal error's text.
- The asker is told when a job ends: a `job_finished` notification, which opens where the result is.

**In the web client.**
- "Working on" in the header lists what Silo is working on for the person, with a Cancel button for each.
- When a job finishes while the person is in Silo, a toast says so, with an Open button.

**Tests:** `tests/services/backgroundJobs.test.ts` covers running as the asker, stages, a single ending, cancelling
before and during, an ended session, failures, a lost worker and another member's job.

### 2. Ask (4 December 2026)

**Asking.**
- In the web client a question is asked with `startAskTurn`. The question is checked, sealed under the id its turn will
  take, and recorded in `workspace.ask_pending_turns` with its job. The request returns at once.
- Ask's worker answers the question as its asker, through the same code as before. The turn is written, and the waiting
  row removed, in one transaction.
- Turns stay as they always were: never changed once written.

**While it works.**
- The question shows at once, and after a reload, with Ask's stages as they happen and the plan in words. The job keeps
  its stages under the waiting question's id.
- The page says the person can leave or start another thread.
- The thread rail marks threads with a question being answered.

**One question at a time.**
- One question waits in a thread at a time; another thread is free meanwhile.
- A question that failed, was interrupted or was cancelled stays, saying why, with "Ask again" and "Remove it". Asked
  again, it is charged once, because its charge is keyed on the waiting question.

**What an answer says only once** (why it was narrowed, which systems did not answer in time, a drafted change, an
explanation, the passages from the person's documents) is kept with the result, under the result keys, for as long as
the result is: 15 minutes. That is longer than before: until now these parts were lost when the page reloaded.

**Unchanged routes.**
- `askQuestion` still answers in the request, for API clients and the SDK. The web client no longer calls it.
- `readAskProgress` is how the page reads a question's stages.

**Tests:** three tests in `tests/services/ask.test.ts`:
- answered in the background as the asker, under the id the question waited with, and a retried start replays the
  question;
- one question at a time in a thread;
- a failure: asked again and charged once, or removed.

The browser tests for Ask pass through the new path.

### 3. Connections, part one: drafts, probes, rebuilds (4 December 2026)

Until now the builder replied first and then left its work running loose in the service. A restart lost the work and
left the draft saying "writing", or the build looking busy, until it went stale. Nobody was told when it finished. Now
each is a job:
- **A draft from documentation the model reads** (an address, or pasted text):
  - What was asked for is kept in `connect.connector_draft_requests`. It is structure only, as an engagement system's
    documentation is.
  - Email samples are whole messages, so they are never kept for a job (62.5). They are drafted in the request, with no
    model.
  - The draft's step-by-step lines are kept where its page reads them. Once those have expired, the page says how the
    draft ended from its request and its job.
  - Interrupted or cancelled, the draft says so instead of hanging on "writing".
- **A probe** (probe, reconcile, conform, propose), **a connection read again** (D378), and **a build carried on once
  its tests have passed**.
- **"Is this build running?"** is read from the jobs and the stage rows, not from one process's memory, so it is right
  on every replica and after a restart. A second probe while one is still to finish is refused.
- **Jobs may be asked for by a service principal.** An AI FDE's Integration principal probes as itself: no person, no
  session, nobody told. `platform.background_jobs` records either a member or a principal, never both.
- **In the web client**, "Working on" names each kind of job and opens its connection. The pages say the person can
  leave.

**Tests:** the builder tests check that a background draft is a job of the member's that finished with its connection,
that its request is kept, and that email is refused. They check that a second probe is refused while one runs. The AI
FDE's test checks that its probe job is the principal's, with no person and no session.

**Still to move** (part two): inferring a schema, reading what a system's text holds, keeping a table found there, and
setup questions.

### 3. Connections, part two: text and schema (4 December 2026)

These answered in the request before; each is now a job the page asks for and follows.
- **Reading what a system's text holds** (`startTextFindings`):
  - What is found is listed as before (`listTextFindings`).
  - One already under way for the connection is returned, not started twice.
- **Keeping a table found there** (`startKeepTextFinding`): the pipeline, its table and its first run. Asking to keep one
  already kept is refused before any job starts.
- **Working out what a test connection holds** (`startConnectionInference`): the probe runs as its asker, and the page
  reads what it found with `readConnectionInference` once it is done. Only someone who may probe the connection may read
  it.
- **In the web client**, each page follows its job through the same list as the header (`useJobFor`). It says the
  person can leave, and reads again what the job changed once it has ended (`useWhenDone`).
- **Unchanged routes.** `findTextTables`, `keepTextFinding` and `inferConnection` still answer in the request, for the
  builder's own steps and for API clients. The web client no longer calls them.

**Tests:**
- A background probe runs as its asker, is read once done, and is refused to someone who may not probe.
- Background text reading runs as its asker and finds nothing new where a table is already kept.

No browser test yet clicks through these two pages; they are to be checked by hand on the test Silo.

Checked by hand on the test Silo (port 4100, Benchmark 33) on 4 December: "Look at what its text holds" said it was
reading and that the person could leave, showed "Working on 1" in the header, told them when it had finished, and listed what
it found per type; "Work it out" in the connector builder told them when it was done, and its fields, identifiers and
confidence were there when the page was opened again.

**Not moved yet: setup questions.** Their AI suggestions are cached in one process's memory for an hour, and they carry
a column's codes, which are record values. Moving them needs those suggestions kept where values may be kept (the
result keys), so that any replica can read them. That is its own step.

### 4. Analysis (4 December 2026)

- **A scenario run.**
  - The run is recorded and charged in the request. A run past the allowance is still refused at once, and recorded as
    failed, as before.
  - The walk (what is reached, and how) is done after the request returns, as a job, and its runner is told as before
    (`scenario_run_complete`).
  - A run the job could not finish is recorded as failed.
- **Silo's scan** (`startRecognitionScan`) and **the associations** (`startRecognitionAssociations`):
  - Each is checked when it is asked for (the permissions it needs) and run as a job.
  - What each finds is listed as before.
  - One already under way for the organisation is returned to its asker, and refused to anyone else until it is done.
- **In the web client**, the scenario page, a scenario in an Ask thread, and the canvas's scenario overlay follow the
  run's job, and read the run again once it has ended. The scan and association buttons follow theirs. Each says the
  person can leave.

**A fault found and fixed.** "When done" first fired only for a job its page had seen working. A quick job ended
before the page read the job list again, so its page never updated. Now:
- anything that starts a job reloads the job list;
- "when done" fires for any job that ended while the page was open.

**Stays in the request:**
- **Investigating a type and measuring metrics** are reads: they feed what is on the screen, as opening an object does.
- **Opening a simulation branch** answers with each staged change checked against the records' current values. Those
  are record values, never kept. Opening it in the background would need them kept as a result's pages are, for as long
  as a result is kept.

**Tests:**
- The simulation tests read a run until it has ended. Charging at the re-run rate, and refusal past the allowance, are
  unchanged.
- A background scan and background associations each run as their asker.
- The scenario browser tests run, run again and compare through the new path.

**Found while doing this: more work left running loose in a process.** The audit above listed routes that hold the
browser. A search for work started and left running inside one process (`void (async () => …)()`, or a map of what is
running) finds four more. Each is lost on a restart, and each will move onto jobs:
- Ask's checks (`runChecks`), whose results arrive one by one; a run not finished in an hour is said to have stopped;
- conformance test runs (`conformance.service.ts`);
- a connector's re-checks (`connector-maintenance/recheck.service.ts`);
- discovery scans through an on-site agent (`connect-runtime/agentScans.service.ts`).

Of these, an agent's discovery scan stays as it is, and that is right. It streams from the agent through the tunnel one
replica holds, so no other replica could pick it up. It is never queued: an agent not connected now is refused at once.
When its replica stops, the scan stops and discovery is told, so nothing is left looking busy.

### 5. Work left running loose, part one (4 December 2026)

- **Ask's checks.**
  - A run is recorded with its job, and its results still arrive one by one.
  - Each question's compile is keyed on the run and the check, so a run picked up again is charged once.
  - A run its job could not finish ends with what it had. One ended with fewer results than checks is said to have
    stopped, and no longer looks busy for an hour.
- **Conformance test runs.**
  - The suite is recorded with its job, and the job runs it as whoever started it: a person, the builder's principal,
    or connector maintenance itself.
  - A person who started it by hand is told when it finishes. A build's or maintenance's run is followed where it was
    started.
  - Unfinished, the run is closed as abandoned.
  - The change-stream test stays in its process: it writes test records whose values cannot be kept as a job's
    references.
- **A connector's re-checks** (by a person, weekly, or a self-heal) and **an accepted repair's test and apply**.
  - One re-check at a time per connection: one still to finish refuses another, and the per-connection lock is now
    taken inside the job.
  - The weekly pass queues them, and this service's worker runs a few at a time.
  - A repair not finished goes back to the review queue for a person to decide again.
- **Work the service itself asks for.** A job may now be asked for by the service itself, in an organisation. Connector
  maintenance's weekly runs are the first. The service has checked what it may do, as it does for its own work. The job
  runs in the organisation as the service, and nobody is told.

**Tests:**
- every test file that runs a suite (212 tests), with no changes;
- connector maintenance (a person's re-check is their job);
- Ask's checks (a check run is its asker's job);
- the jobs runtime (a job the service asks for runs as the service, and tells nobody).

### 6. Building (4 December 2026)

Each of these writes its record only once it is done: a model version, an evaluation run, a sync's outcome, a site plan
or 3D model, a file in Files. So nothing new is kept. The job stands for "in progress", and the page follows it.
- **Training a model** (`startMlTraining`). One training at a time per model.
- **Checking an AI function against its cases** (`startFunctionEvalRun`). One run at a time per evaluation.
- **Running a media sync now** (`startMediaSyncRun`). It runs as its schedule runs it, and its outcome is kept on the
  sync as before.
- **Registering a site plan or a 3D model** (`startSpatialPlanRegistration`, `startAssetModelRegistration`). The file
  and markings are checked in the request; reading and drawing a drawing, or converting a model, is the job.
- **Exporting to Files** (`startExportToFiles`).
  - The workspace service's worker asks the render service to make the file, as the person who asked. The render
    service has no database, so it cannot run jobs itself.
  - The export is keyed on its job, so a job picked up again makes one file.
  - A plan that cannot run for the person now fails the job with render's own words for why.

**What a job may name is now 8,000 characters**, up from 2,000; the job list's view allowed 200 a reference. A plan's
control points and a model's markings needed the room. So, it turned out, did an inference naming many objects.

**The request-answering routes stay** for API clients and the SDK. The web client no longer calls them.

**Tests:**
- training, an evaluation run and an export, each a job of its asker that ends with its record;
- the existing tests for syncs and spatial assets, unchanged;
- the Studio browser tests, through the new training path.

One existing training test fails now and then (accuracy just under 0.8). Its held-out fifth follows the order of object
ids, which differ each run. That is not from this work.
