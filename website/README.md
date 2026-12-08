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

## Hosting (since 8 Dec 2026)

Google Cloud, project `silo-507520`, London (europe-west2), behind the load balancer `silo-lb`: `silohq.io` and
`www.silohq.io` go to the Cloud Run service `silo-website`, and their `/api/*` (and `weapi.silohq.io`) to
`silo-website-api`. Enquiries are kept in the Cloud SQL instance `silo-pg`, database `website` (its address in the
secret `silo-website-database-url`), and emailed to hello@silohq.io through Resend's SMTP (`silo-resend-api-key`).

To deploy a commit (from `website/`, tagged with its short hash):

    T=$(git rev-parse --short HEAD); R=europe-west2-docker.pkg.dev/silo-507520/silo
    (cd server && gcloud builds submit --tag $R/website-api:$T .) && gcloud run deploy silo-website-api --region europe-west2 --image $R/website-api:$T
    (cd client && gcloud builds submit --tag $R/website:$T .) && gcloud run deploy silo-website --region europe-west2 --image $R/website:$T

Deploy the API first, as above: the server accepts what the previous site sends, but a new site may send what only
the new server accepts (the industry field, 8 Dec 2026). The API applies its new migrations as it starts. A deploy
keeps each service's settings. To go back, send traffic to an earlier revision:
`gcloud run services update-traffic silo-website --region europe-west2 --to-revisions <revision>=100`. To read the
latest enquiries from a machine that can reach the database, run `npm run enquiries` in `server/` with
`ENQUIRIES_DATABASE_URL` set.

