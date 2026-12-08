# ANANDA — operations & finance

Web and phone app for selling four canned-cocktail flavours through commissioned brokers:
approvals, payments, warehouse dispatch, purchasing, stock, collections, commissions and finance
reporting. Built from `ANANDA_Functional_PRD_v1.docx` and the ANANDA design system.

- **Backend:** NestJS 11, Drizzle ORM, PostgreSQL 17
- **Frontend:** Next.js 16 (App Router), React 19, TanStack Query, next-intl (English, Bulgarian, Hebrew with right-to-left)
- **Shared:** `packages/shared` holds the business rules both sides use (price tiers, VAT, commission, excise, roles and permissions, statuses, request schemas, money and date formatting)

## Run it with Docker (everything)

```bash
docker compose up -d --build     # db, mail, api, web
```

- App: http://localhost:3010
- API: http://localhost:4010/api
- Mail inbox (every e-mail the app sends): http://localhost:8026
- Postgres: localhost:5433 (user `ananda`, password `ananda`, database `ananda`)

The API applies migrations on start and loads the demo data once when the database is empty
(`SEED_DEMO=true`). To start over: `docker compose down -v && docker compose up -d --build`.

The compose file is for local use: it allows plain-http cookies (`COOKIE_SECURE=false`) and the demo
two-step code (`ALLOW_DEV_TWO_STEP_CODE=true`). Remove both, use real secrets and serve over HTTPS on a
real server.

## Run it for development

Requirements: Node 22+ (tested on 26), pnpm 11, Docker.

```bash
pnpm install
pnpm db:up        # only Postgres (:5433) and Mailpit (:1026 SMTP, :8026 inbox) in Docker
cp apps/api/.env.example apps/api/.env
pnpm db:reset     # empty database, run migrations, load demo data
pnpm dev          # API on http://localhost:4010, web on http://localhost:3010
```

Open http://localhost:3010. Every e-mail the app sends (sign-in links, proformas, invoices, reminders,
invitations) lands in Mailpit at http://localhost:8026.

### Sign-in

There are no passwords. People sign in with a link we e-mail them (single use, 15 minutes, at most 5
per person in 15 minutes) or with Google. Admins and Finance, who can see IBANs, then enter the code from
their authenticator app; brokers and the warehouse are never asked for one (decided 7 Dec; Settings › Bank
and sign-in can change the policy). An invited Admin or Finance person accepts the invitation from its
e-mail, which signs them in, then sets up the authenticator.
Google sign-in matches the Google account's verified e-mail to an existing or invited ANANDA account;
it never creates accounts.

### Demo sign-ins

Enter one of the e-mails below and open the link from Mailpit. Locally the "Check your e-mail" page also
offers "Open the link" (and the API returns the token), never on a real server. The two-step code
`000000` works in development (set by `DEV_TWO_STEP_CODE`; never accepted in production).

| E-mail | Role |
|---|---|
| royi@ananda.bg | System admin |
| maya@ananda.bg | Admin |
| finance@ananda.bg | Finance |
| warehouse@ananda.bg | Warehouse (phone app) |
| ivan@ananda.bg, petya@ananda.bg, dimitar@ananda.bg | Sales brokers |

## Deploy to Vercel

`vercel.json` defines one Vercel project with two services: `web` (Next.js, everything except `/api`)
and `api` (NestJS, `/api/*`). The API runs as a container service built from `api.Dockerfile`, the
same image as the Docker Compose stack. The browser calls `/api` on the same domain, so the session cookie stays
first-party and the services need no bindings. What changes on Vercel:

- **Files** go to a private Vercel Blob store (connect one to the project); without it they go to local disk.
- **Scheduled jobs** run from Vercel Cron once a day (Hobby plan): `/api/cron/orders` at 04:00 UTC and
  `/api/cron/ownership` at 06:00 UTC, authorised with `CRON_SECRET`. Expired stock holds stop counting as
  reserved the moment they expire; the daily job records the release and tells the broker.
- **Live updates** poll every 20 seconds instead of streaming, since requests can land on different instances.
- **Photos** are scaled down in the browser before upload to stay under the 4.5 MB request limit.
- **Database:** Neon from the Vercel Marketplace, with a separate database (branch) for preview
  deployments. Migrations run when the API container starts. Set `SEED_DEMO=true` on the Preview environment to
  load demo data into empty preview databases; the seed never sends e-mail.
- **Sign-in:** e-mailed links need working SMTP. The demo code `000000` and the "Open the link" shortcut
  do not work on Vercel; everyone uses an authenticator app. Add `GOOGLE_CLIENT_ID` and
  `GOOGLE_CLIENT_SECRET` to show "Continue with Google" (redirect URI `<domain>/api/auth/google/callback`).

Environment variables (Project → Settings → Environment Variables): `DATABASE_URL` (added by the Neon
integration), `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE` (`true` for port 465), `SMTP_USER`, `SMTP_PASS`,
`MAIL_FROM`, `CRON_SECRET` (a long random string), optional `ANTHROPIC_API_KEY`, optional
`GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`, optional `SMETNI_API_KEY` (with `SMETNI_API_URL` on Preview; see
Accounting below), and
`ENABLE_EXPERIMENTAL_COREPACK=1` so the build uses the pnpm version pinned in `package.json`. Do not set
`DEV_TWO_STEP_CODE`, `ALLOW_DEV_TWO_STEP_CODE` or `COOKIE_SECURE` there. Blob credentials are added when
a private Blob store is connected to the project.

## Tests

```bash
pnpm --filter @ananda/shared test   # price tiers, totals, commission, excise, runway, formatting
pnpm --filter @ananda/api test      # end-to-end against the running API: Journey 2, scope, two-step, figures
```

## Where things are

See `docs/ARCHITECTURE.md` for the conventions (permissions, record scope, money fields, audit,
realtime, documents) and the layout of each app.

## Configuration

`apps/api/.env`: `DATABASE_URL`, `PORT`, `WEB_ORIGIN`, `SMTP_*`, `MAIL_FROM`, `UPLOAD_DIR`,
`DEV_TWO_STEP_CODE` (development only), `ANTHROPIC_API_KEY` (optional: enables "Polish with AI"
on drafted e-mails, using Claude Opus 5.5 with server-side refusal fallback).

`apps/web`: `API_URL` (default `http://localhost:4010`) — the web app proxies `/api/*` to it.

## Accounting (Smetni)

Set `SMETNI_API_KEY` to issue invoices in Smetni. Without it ANANDA numbers its own invoices as before.

- **Invoices** are issued in Smetni, which gives them their number; ANANDA stores the invoice under that number
  and e-mails it as before. A send that fails or gets no answer can be repeated with "Issue commercial invoice": each
  order's invoice has one idempotency key, so Smetni never makes a second invoice for it.
- **Customers** become Smetni clients on their first invoice (they need a city, postcode and registered address).
  Smetni's API cannot update a client, so when the name, VAT number or address change, the next invoice makes a new
  client and Finance is told to archive the old one. A customer already in Smetni can be linked by its client ID
  (customer card › Smetni client › Link).
- **Credit notes** stay in ANANDA (Smetni's API makes invoices only): Finance is notified and the accounting e-mail
  is copied; tick "Entered in Smetni" on the order once done.
- Every day (`/api/cron/accounting`) Finance and the Admins hear about invoices that did not reach Smetni.
- Variables: `SMETNI_API_KEY`, `SMETNI_API_URL` (default `https://api.smetni.ai/v1`; development
  `https://api.dev.smetni.ai/v1`), optional `SMETNI_SERIES_ID` and `SMETNI_BANK_ACCOUNT_ID`. See `apps/api/.env.example`.

## Client decisions (22 Nov 2026)

- **Sign-in:** an e-mailed link or Google, then the two-step code; no passwords. Since 7 Dec the code is
  only for Admins and Finance (migration 0008); brokers and the warehouse are never asked for one.
- **Confirming a payment** (and every other action that needs a code: commission payouts, supplier
  payments, rule changes) takes two steps: confirm the form, then enter the two-step code.
- **Phone:** every tab page has the same top: the logo bar (ANANDA, inbox, profile picture), then the page
  title and the day, then the page's buttons. Overview follows it like the others.
- **Proformas** and every customer document and e-mail that follows the proforma language come in
  English, Bulgarian or Hebrew (right to left). New customers in Israel default to Hebrew.

## Open decisions

The defaults from PRD section 11 are implemented (A4 Send to pay e-mails the accountant, A5 credit
after paid commission offsets the next payout, A6 admin decides part deliveries, A7 manual
allocation with oldest preselected, A8 stock hold released after 7 unpaid days, A9 reason lists,
A12 expired proforma reminds the broker, A14 two-step code for supplier payments, B2 "Sales this
year" = fully paid excl. VAT). VAT is rounded once per document until the accountant confirms;
"late" uses each customer's payment terms.
