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
