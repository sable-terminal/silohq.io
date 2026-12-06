# Silo website

Two parts, beside the app in `app/`:

- `server/`: the website's API, laid out as `app/server` is (config, contracts, controllers, db, infra, middleware,
  models, repos, routes, schemas, scripts, services, utils, workers; files named `fileName.layer.ts`). Express and zod,
  run by Node directly from TypeScript. `npm start` serves on `HTTP_PORT` (4300 by default; see `.env.example`),
  `npm test`, `npm run typecheck`. It answers `GET /health` so far.
- `client/`: the website itself, Next.js and TypeScript with CSS modules, no Tailwind. `npm run dev` serves it on
  port 3300, `npm run build` then `npm start` as it would run, `npm run typecheck`. One page so far (`src/views/home/`),
  its words from the commercial playbook (v1.1): what Silo is, the problem, Ask / Understand / Simulate / Act, what it
  isn't, the approach, one problem start to finish, industries, governance, the pilot, questions. Its illustrations
  are HTML, marked illustrative with synthetic data. No prices, customers, figures or certifications are claimed.
  Every "talk to us" is an email to `SITE.contactEmail` in `src/utils/site.util.ts` (to confirm before publishing).

Each has its own `package.json`; run `npm install` in each.
