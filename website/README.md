# Silo website

Two parts, beside the app in `app/`:

- `server/`: the website's API, laid out as `app/server` is (config, contracts, controllers, db, infra, middleware,
  models, repos, routes, schemas, scripts, services, utils, workers; files named `fileName.layer.ts`). Express and zod,
  run by Node directly from TypeScript. `npm start` serves on `HTTP_PORT` (4300 by default; see `.env.example`),
  `npm test`, `npm run typecheck`. It answers `GET /health` so far.
- `client/`: the website itself, Next.js and TypeScript with CSS modules, no Tailwind. `npm run dev` serves it on
  port 3300, `npm run build` then `npm start` as it would run, `npm run typecheck`.

Each has its own `package.json`; run `npm install` in each.
