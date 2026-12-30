# Ask regression set (ENG-838)

The use-case trial of 30 December 2026 (ENG-804) as a set to run again on every model or prompt change. It has three parts:

- **An estate.** An invented engineering group, Quellbrook (twelve systems, with Ostrey, the business it bought), and a hotel group, Larchmere (three systems). Each system is a REST API with an OpenAPI description. Problems are planted in the records.
- **Questions.** About 75 Ask questions, documents and monitors, and 20 app descriptions, each put as a person at the company would.
- **The truth.** For each question whose answer is a list of records, the records the right answer holds, worked out from the same records by a stated rule.

Everything is invented. The keys in `systems.eval.mjs` are the local test server's own, never a real system's.

What it makes (the records, their truth, people's sessions, results and pictures) goes in `tests/tryData.local/eval/`, which is not committed. Set `SILO_EVAL_DIR` to put it elsewhere.

## Running it

1. **Start a local Silo.** `npm run try`, with a model route (Vertex AI) so Ask can answer. For a second Silo: `PORT=4100 npm run try`, then set `SILO_ORIGIN=http://localhost:4100` for every command below.
2. **Serve the estate.** Run `node tests/eval/systems.eval.mjs` in its own terminal; it serves on port 4199. The first start makes the records and writes `quellbrook.json` and `truth.json`.
3. **Set the companies up as a person would.**
   - Sign each company up: `node tests/eval/signup.eval.mjs quellbrook "Quellbrook Precision Engineering Ltd"` and `node tests/eval/signup.eval.mjs larchmere "Larchmere Hotels Ltd"`.
   - Connect its systems with Connect several: `node tests/eval/several.eval.mjs <company> <batch> "<Name>=<system>" …`. The names are as a person would type them; each system's documentation is `http://127.0.0.1:4199/<system>/openapi.json`.
   - Answer each system's setup questions against the truth: `node tests/eval/answer.eval.mjs <company> "<system name>"`.
   - Optionally, check the links Silo made against the true keys: `node tests/eval/links.eval.mjs <organisation id>`.
4. **Ask everything twice.**
   ```
   RESULTS=pass-a PARALLEL=2 node tests/eval/ask.eval.mjs
   RESULTS=pass-b PARALLEL=2 ONLY_HOW=ask,watch,doc node tests/eval/ask.eval.mjs
   ```
   Keep `PARALLEL` at or below the plan's per-person limit of things running at once, or questions are refused before they are asked. A sign-in that has lapsed (after the Silo restarts) needs `node tests/eval/signin.eval.mjs <company>` again.
5. **Score.** `node tests/eval/score.eval.mjs pass-a pass-b`.

## What it reports

For each scored question:
- whether it was answered in full;
- in part (naming some of the right records);
- naming none of them;
- refused;
- or asked back;
- and whether asking it again gave the same result.

A record counts as named where the answer shows its identifier or its name (`scoring.eval.mjs`). A result whose model could not be reached is left out, not counted as a refusal. These are the figures reported for Ask. Quote the "same result when asked again" figure beside the "answered in full" one, never alone.
