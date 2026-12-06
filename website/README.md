# Silo website

Two parts, beside the app in `app/`. Each has its own `package.json`; run `npm install` in each.

- `server/`: the website's API, laid out as `app/server` is (config, contracts, controllers, db, infra, middleware,
  models, repos, routes, schemas, scripts, services, utils, workers; files named `fileName.layer.ts`). Express and zod,
  run by Node directly from TypeScript. `npm start` serves on `HTTP_PORT` (4300 by default; see `.env.example`),
  `npm test`, `npm run typecheck`, `npm run enquiries` (the latest enquiries, and whether the team was emailed).
  - `POST /api/v1/enquiries`: the contact form. Each enquiry is kept in SQLite (`ENQUIRIES_DB_PATH`, which must be on
    storage that survives a restart and a redeploy) before the person is thanked, then the team is emailed (SMTP_*,
    ENQUIRY_FROM, ENQUIRY_TO); a failed email is retried each minute until it works. With no email set up, enquiries
    are still kept and `npm run enquiries` lists them.
- `client/`: the website, Next.js and TypeScript with CSS modules, no Tailwind. `npm run dev` serves it on port 3300,
  `npm run build` then `npm start` as it would run, `npm run typecheck`. It passes `/api/*` to the server
  (`WEBSITE_API_ORIGIN`, by default `http://127.0.0.1:4300`). `NEXT_PUBLIC_SITE_URL` is the address it is published at
  (canonical links, the sitemap and share images; `https://silohq.io` until set).
  - Pages: home, platform, solutions, security, company, contact, privacy (`src/views/`, routed in `src/app/`).
  - The product screens in `public/product/` are real Silo screens, captured from a running Silo connected to a
    synthetic company (Harbour Fabrication) and its synthetic systems; each is captioned so.

Positioning, the claims the site makes and what the founders must confirm before it is published are in
`docs/siloWebsite.doc.md`.
