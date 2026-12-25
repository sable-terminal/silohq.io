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
  - Pages (since 22 Dec 2026, ENG-704 to ENG-707): home, solution, team and privacy (`src/views/`, routed in
    `src/app/`), in Tommy's copy. The layout follows adarga.ai, in Silo's brand: ink, white paper and the violet
    #6d28d9, with Inter and JetBrains Mono.
  - The orb (`src/components/orb.component.tsx`, three.js): the home page's wire sphere, neat at the top, tangled
    through the problem and ordered through the solution; drawn in violet ink over the white section.
  - Every page ends with "Let's talk", an enquiry form (first and last name, organisation, work email, aim) sent to
    the server's enquiries API.
  - `public/documents/silo-one-pager.pdf`, Tommy's one-pager, downloads from the home page's opening with nothing
    asked. `public/team/` holds the founders' photographs, tinted violet until professional headshots.
  - No product screens.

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
keeps each service's settings, including where its traffic goes: while traffic is pinned to a revision (after going
back, or once a revision was tagged), a new revision gets none, though the deploy names the pinned one as serving. Send
it to the latest with `gcloud run services update-traffic silo-website --region europe-west2 --to-latest` and check the
page itself. To go back, send traffic to an earlier revision:
`gcloud run services update-traffic silo-website --region europe-west2 --to-revisions <revision>=100`. To read the
latest enquiries from a machine that can reach the database, run `npm run enquiries` in `server/` with
`ENQUIRIES_DATABASE_URL` set.

**Retention** (ENG-582): the privacy notice says enquiries are deleted 24 months after the last contact. The API deletes
them, and consultations whose last contact is as old, as it starts and every six hours while it runs
(`RETENTION_MONTHS`, 24 by default). Cloud Run starts an instance for the first request after it has scaled to zero, so
a sweep also runs then. It logs how many it deleted, never who.

## Consultations

Not offered by the site since 22 Dec 2026: the server's consultation endpoints remain, but no page uses them. What
follows describes them as built.

The complimentary consultation (`/consultation`, 8 Dec 2026) is booked through Cal.com, on free accounts: Tommy and
Chris each have their own (Cal.com's round robin needs its paid Teams plan, so the sharing is done here instead).

Cal.com does the scheduling for each host:
- their availability and calendar conflicts, with buffers and notice;
- the Google Meet link and the calendar invitation;
- the confirmation and reminder emails, and the reschedule and cancel pages.

The website server (`server/src/infra/scheduler.infra.ts`) reads each host's times and books through Cal.com's API v2.
It also holds the site's own rules:
- the times offered are those either host is free for, only on Monday, Tuesday and Friday in London
  (`CONSULTATION_DAYS`, `CONSULTATION_TIME_ZONE`), whatever Cal.com offers;
- a booking goes to a host free at that time who has had the fewest consultations in the last 30 days (the first
  listed, where equal); if Cal.com refuses it for one, the other is tried;
- one consultation per email address at a time, held in the database before Cal.com is asked (a cancelled one frees
  the address);
- a booking is shown as made only once Cal.com has taken it.

Each booking is kept in the `consultations` table, with its host, topic, description, industry, origin page and
campaign tags. It is emailed to `CONSULTATION_TO`, copying its host; `npm run consultations` in `server/` lists them.
What the person writes about their challenge stays with us: Cal.com receives only their name, email, time zone,
organisation and topic.

Setting it up (once, for each of Tommy and Chris; Nick is not a host):

1. **Account.** Sign up at cal.com on the free plan with your work Google account.
2. **Calendars.** Connect your Google calendar, for conflicts, and set Google Meet (or Cal Video) as the default video
   link.
3. **Availability.** A schedule for consultations: Monday, Tuesday and Friday, with your working hours in Europe/London.
4. **The event type.** "Complimentary consultation":
   - 30 minutes, with the video link as its location and the schedule above;
   - a buffer before and after, minimum notice, and booking limits as you choose;
   - under Limits, "Limit number of upcoming bookings per booker" set to 1;
   - hidden from your public page, so bookings come through silohq.io;
   - not "requires confirmation".
   Its id is the number in its address in Cal.com (`/event-types/<id>`).
5. **Reminders.** In Workflows, an email reminder to the attendee before the event (for example 24 hours). Cal.com's
   confirmation emails are on by default.
6. **API key.** Settings → Developer → API keys: create a live key.
7. **Webhook.** Settings → Developer → Webhooks:
   - subscriber URL `https://silohq.io/api/v1/consultations/events`;
   - triggers `BOOKING_CANCELLED` and `BOOKING_RESCHEDULED`;
   - the same secret on both accounts.

Then, for the API service:

8. Keep both accounts in one Secret Manager secret, `silo-calcom-hosts`, as
   `[{"key":"tommy","apiKey":"cal_live_…","eventTypeId":…},{"key":"chris","apiKey":"cal_live_…","eventTypeId":…}]`.
   Keep the webhook secret as `silo-calcom-webhook-secret`.
9. Give `silo-website-api`:
   - `CALCOM_HOSTS` and `CALCOM_WEBHOOK_SECRET` from those secrets;
   - `CONSULTATION_TO`: the commercial team's address.
   Deploy the API before the site.
10. **The first live booking.** Check four things:
    - the reschedule and cancel links on the confirmation match those in Cal.com's email (`CALCOM_APP_URL`);
    - a cancellation in Cal.com shows as cancelled in `npm run consultations`;
    - the team's email arrives;
    - the free plan's API answers. Cal.com's pricing page lists the API under no plan, but mentions "Custom APIs"
      among Teams features: if a free key is refused, say so before anything else is changed.

The free plan keeps Cal.com's name on its own pages and emails (the reschedule and cancel pages, the confirmation),
not on silohq.io.

Until the key and event type are set, the page says online booking is not open yet, and offers to send the details as
an enquiry instead. No times are invented.

Events: the old site's consultation events (`client/src/utils/track.util.ts`) went with it on 22 Dec 2026. The site records no events and uses no analytics, as the privacy notice says.

