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

## Consultations

The complimentary consultation (`/consultation`, 8 Dec 2026) is booked through Cal.com. Cal.com does the scheduling:
availability, round robin between the hosts, calendar conflicts, buffers, the video link, the calendar invitation, and
the confirmation and reminder emails. The website server (`server/src/infra/scheduler.infra.ts`) reads its times and
makes the booking through Cal.com's API v2. It also holds the site's own rules:

- only Monday, Tuesday and Friday in London (`CONSULTATION_DAYS`, `CONSULTATION_TIME_ZONE`), whatever Cal.com offers;
- one consultation per email address at a time, held in the database before Cal.com is asked (a cancelled one frees
  the address);
- a booking is shown as made only once Cal.com has taken it.

Each booking is kept in the `consultations` table, with its topic, description, industry, origin page and campaign
tags, and emailed to `CONSULTATION_TO`, copying the host Cal.com assigned. What the person writes about their challenge
stays with us; Cal.com receives only their name, email, time zone, organisation and topic.

Setting it up (once):

1. **Cal.com.** Create a team on the Teams plan; round robin needs it ($12 per user per month billed yearly, read
   8 Dec 2026). Add Tommy and Chris as members. Nick is not a host.
2. **Calendars.** Each host connects their Google calendar (for conflicts) and sets Google Meet, or Cal Video, as the
   default video link.
3. **Availability.** Each host's schedule: Monday, Tuesday and Friday, with their working hours in Europe/London.
4. **The event type.** A team event type, "Complimentary consultation":
   - round robin across Tommy and Chris; 30 minutes; the video link as its location;
   - a buffer before and after, minimum notice, and booking limits as you choose;
   - under Limits, "Limit number of upcoming bookings per booker" set to 1;
   - hidden from the team's public page, so bookings come through silohq.io;
   - not "requires confirmation".
   Its id is the number in its address in Cal.com (`/event-types/<id>`).
5. **Reminders.** In Workflows, an email reminder to the attendee before the event (for example 24 hours). Cal.com's
   confirmation emails are on by default.
6. **API key.** Settings → Developer → API keys: create a live key and keep it in Secret Manager as
   `silo-calcom-api-key`.
7. **Webhook.** On the team, add a webhook:
   - subscriber URL `https://silohq.io/api/v1/consultations/events`;
   - triggers `BOOKING_CANCELLED` and `BOOKING_RESCHEDULED`;
   - a secret, kept in Secret Manager as `silo-calcom-webhook-secret`.
8. **The API service.** Give `silo-website-api` these settings:
   - `CALCOM_EVENT_TYPE_ID`, and `CONSULTATION_TO` (the commercial team's address);
   - the two secrets, as `CALCOM_API_KEY` and `CALCOM_WEBHOOK_SECRET`.
   Deploy the API before the site.
9. **The first live booking.** Check three things:
   - the reschedule and cancel links on the confirmation match those in Cal.com's email (`CALCOM_APP_URL`);
   - a cancellation in Cal.com marks the booking cancelled (`npm run consultations` in `server/` lists them);
   - the team's email arrives.

Until the key and event type are set, the page says online booking is not open yet, and offers to send the details as
an enquiry instead. No times are invented.

Events: the page records how far a person gets (`consultation_cta_clicked`, `_page_viewed`, `_form_started`,
`_details_completed`, `_scheduling_reached`, `_booked`) through `client/src/utils/track.util.ts`. They go to
`window.dataLayer` if an analytics platform is ever added, and never carry personal details. None is added now: the
privacy notice says the site uses no analytics.

