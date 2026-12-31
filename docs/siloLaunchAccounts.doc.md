# What the first cell needs from other companies' accounts (ENG-757, GC6)

For Tommy: each account only the company can open or hold, what to make there, and where Silo reads it. Secrets go
into the cell's Secret Manager under the names below (`silo-uk-lon-1-<name>`, made empty by `deploy/gcp/cell`), never
into a file or a message. Settings that are not secret go into the cell's configuration (`deploy/k8s/shared/cell.yaml`).
Written 31 December 2026.

| Account | What to make there | Secret Manager | Configuration |
| --- | --- | --- | --- |
| **Google Cloud (Vertex AI)** | In the cell's project: Gemini and Claude on Vertex enabled, quotas raised for launch. Where a UK cell's AI calls go is ENG-577 (Claude is not offered in London; the recommendation is an EU region). | none (Workload Identity) | `MODEL_ROUTES_FILE` (the release's model routing) |
| **Email: sending** | A sending domain on silohq.io with SPF, DKIM and DMARC, at the mail service notify sends through (SMTP). | `smtp-password` | `SMTP_HOST`, `SMTP_PORT`, `SMTP_USERNAME`, `SMTP_TLS` |
| **Email: receiving** | An inbound domain whose mail is posted to the cell, and its shared secret. | `inbound-email-secret` (made by Terraform) | `INBOUND_EMAIL_DOMAIN` |
| **Stripe** | Live keys, and a webhook to `https://app.uk-lon-1.silohq.io/…/payments/webhook` (the gateway's payments route). | `payments-api-key`, `payments-webhook-secret` | `PAYMENTS_VAT_TAX_RATE` (the tax rate's id) |
| **Xero** (contract invoices, ENG-714) | Silo's Xero app (decisionsNeeded D-48), its redirect to the cell, and its webhook key. | `ledger-client-secret`, `ledger-webhook-key` | `LEDGER_CLIENT_ID`, `LEDGER_REDIRECT_URI`, `LEDGER_SALES_ACCOUNT_CODE`, `LEDGER_TAX_TYPE` |
| **Google Workspace** (staff sign-in, ENG-750) | An OIDC client for the staff console, with staff groups in its claims. | `admin-portal-idp-secret` | `ADMIN_PORTAL_IDP_ISSUER`, `ADMIN_PORTAL_IDP_CLIENT_ID`, `ADMIN_PORTAL_IDP_REDIRECT_URI`, `ADMIN_PORTAL_IDP_GROUPS_CLAIM` |
| **Web push** | A VAPID key pair (made once, offline). | `web-push-vapid-private-key` | `WEB_PUSH_SUBJECT` |
| **Apple push** (the mobile app) | An APNs key in Silo's Apple Developer account (the same account ENG-740 needs). | `apns-private-key` | `APNS_KEY_ID`, `APNS_TEAM_ID`, `APNS_TOPIC` |
| **Firebase** (Android push) | A service account for Firebase Cloud Messaging. | `fcm-service-account-key` | `FCM_PROJECT_ID` |
| **Web search** (Ask reading the public web, off unless an organisation allows it) | An API key with the chosen search provider. | `web-search-api-key` | `WEB_SEARCH_PROVIDER`, `WEB_SEARCH_ENDPOINT` |
| **DNS** | NS records in silohq.io for the cell's zone (`deploy/gcp/cell` output `dns_name_servers`), and A records for the global tier (`deploy/gcp/global` output `edge_address`). | none | none |

**When it is done:** each value is in Secret Manager or the configuration, and the cell's processes start. A process
that lacks one refuses to start with `config.refused`, naming the missing setting and never its value (GC1).
