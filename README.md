# AutoSponder

Private email marketing dashboard for contacts, lists, HTML templates, newsletters, and day-based sequences. The app stores its records in PostgreSQL.

## Railway

Keep the existing PostgreSQL connection and Amazon SES settings. Create one additional required service variable, `ADMIN_PASSWORD`, with a unique randomly generated password of at least 16 characters. Set it in Railway Variables and redeploy. The dashboard stays locked while this variable is absent or too short. Changing it invalidates existing administrator sessions.

The app binds to Railway's `PORT` and initializes the PostgreSQL tables on startup. Initialization is repeatable and seeds T-Shirt Help Desk and Pixelnoise. The deployment health check is `GET /health`.

## Local development

From the repository root, install Python 3.12 dependencies using `python -m pip install -r requirements.txt`. Point `DATABASE_URL` at a disposable PostgreSQL 13+ database. Set a development-only `ADMIN_PASSWORD`, `LOCAL_HTTP=1` for loopback HTTP, and `PORT=3000`, then run `sh start.sh`. Visit the root route to sign in. To initialize only, run `python -m flask --app app init-db`.

CSV files can contain `email` and optional `first_name`, `last_name`, and `status` columns. Supported statuses are `subscribed` and `unsubscribed`. Course exports can use `name,email,optin`. The import splits full names at the first space and accepts yes/no, true/false, and 1/0 opt-in values. A blank opt-in is treated as unsubscribed. Choose an existing list or name a new one in the import form. Imports normalize email addresses, retain existing contact details, and preserve unsubscribes. A malformed row rolls back the import. Opt-outs apply across lists. Use campaign schedule times in UTC. Sequence Day 1 is due at enrollment, which is the later of list join and sequence activation.

## Email operations

Starting or deploying the dashboard never sends email. The existing `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_REGION`, and `SES_FROM_EMAIL` variables are used by the SES sender. When explicitly ready to enable sending, set `EMAIL_SENDING_ENABLED=true` and deliberately run `python -m flask --app app send-due --limit 100` in a process with the service environment. This processes due campaigns and active sequences. There is no scheduled runner in Phase 1. A message with an uncertain outcome remains in `sending` for reconciliation, avoiding automatic duplicate sends. Campaigns move to `sent` when all queued recipients have been processed. Check email history for individual delivery outcomes.

The default unsubscribe origin is the existing Railway URL. Override it with `APP_BASE_URL` if the public HTTPS domain changes. Every message contains an unsubscribe link and supports one-click unsubscribe. Templates may place the link using the `{{unsubscribe_url}}` placeholder.

For SES delivery, bounce and complaint events, optionally set `SES_CONFIGURATION_SET` to an existing configuration set with event publishing enabled. Process a trusted SES event JSON file, or its SNS notification envelope, with `python -m flask --app app apply-ses-event event.json`. Phase 1 uses operator-driven event ingestion. Permanent bounces and complaints suppress further email for the contact.

## Starter email templates

AutoSponder installs three editable templates on its first startup with this update: **Starter: Newsletter**, **Starter: Product Announcement**, and **Starter: Promotional Email**. Later startups preserve edits and renamed templates.

To keep a separate version for T-Shirt Help Desk, Pixelnoise, or another project, open a starter and copy its HTML, then create a template with a project-specific name. Replace the example copy, `example.com` links, and mailing address. Keep `{{unsubscribe_url}}` so AutoSponder inserts the recipient’s unsubscribe link.

The starters adapt [AI Newsletter](https://github.com/nirajrajgor/email-templates/blob/cf5c6e3/templates/ai-newsletter.html), [Product Announcements](https://github.com/nirajrajgor/email-templates/blob/cf5c6e3/templates/product-announcements.html), and [Promotional Offer](https://github.com/nirajrajgor/email-templates/blob/cf5c6e3/templates/promotional-offer.html) from Niraj Rajgor’s email-templates project. The [MIT license](starter_templates/LICENSE) is bundled with the sources and included in each installed template’s HTML.
