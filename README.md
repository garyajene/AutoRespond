# AutoSponder

Private email marketing dashboard for contacts, lists, HTML templates, newsletters, and day-based sequences. The app stores its records in PostgreSQL.

## Railway

Keep the existing PostgreSQL connection and Amazon SES settings. Create one additional required service variable, `ADMIN_PASSWORD`, with a unique randomly generated password of at least 16 characters. Set it in Railway Variables and redeploy. The dashboard stays locked while this variable is absent or too short. Changing it invalidates existing administrator sessions.

The app binds to Railway's `PORT` and initializes the PostgreSQL tables on startup. Initialization is repeatable and seeds T-Shirt Help Desk and Pixelnoise. The deployment health check is `GET /health`.

## Local development

From the repository root, install Python 3.12 dependencies using `python -m pip install -r requirements.txt`. Point `DATABASE_URL` at a disposable PostgreSQL 13+ database. Set a development-only `ADMIN_PASSWORD`, `LOCAL_HTTP=1` for loopback HTTP, and `PORT=3000`, then run `sh start.sh`. Visit the root route to sign in. To initialize only, run `python -m flask --app app init-db`.

CSV files can contain `email` and optional `first_name`, `last_name`, and `status` columns. Supported statuses are `subscribed` and `unsubscribed`. Course exports can use `name,email,optin`. The import splits full names at the first space and accepts yes/no, true/false, and 1/0 opt-in values. A blank opt-in is treated as unsubscribed. Choose an existing list or name a new one in the import form. Imports normalize email addresses, retain existing contact details, and preserve unsubscribes. A malformed row rolls back the import. Opt-outs apply across lists. Use campaign schedule times in UTC. Sequence Day 1 is due at enrollment, which is the later of list join and sequence activation.

## Email operations

Use **Sender Settings** to edit the display name for the configured SES sender email or save names for other verified addresses. Names are saved per email address in PostgreSQL. The address used for delivery comes from the existing `SES_FROM_EMAIL` setting. The default for `hello@tshirthelpdesk.com` is **Gary from T-Shirt Help Desk**. Save a blank name to display only the address.

Starting or deploying the dashboard never sends email. The existing `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_REGION`, and `SES_FROM_EMAIL` variables are used by the SES sender. When explicitly ready to enable sending, set `EMAIL_SENDING_ENABLED=true` and deliberately run `python -m flask --app app send-due --limit 100` in a process with the service environment. This processes due campaigns and active sequences. There is no scheduled runner in Phase 1. A message with an uncertain outcome remains in `sending` for reconciliation, avoiding automatic duplicate sends. Campaigns move to `sent` when all queued recipients have been processed. Check email history for individual delivery outcomes.

**Send Now** on Campaigns opens a review for the selected newsletter and email list. Confirm to send that campaign immediately, using the existing `EMAIL_SENDING_ENABLED=true` setting. Keep the review page open while it processes recipients. If you leave, open **Send progress** to continue the queued recipients. The immediate send does not enqueue other campaigns or autoresponder steps.

The default unsubscribe origin is the existing Railway URL. Override it with `APP_BASE_URL` if the public HTTPS domain changes. Every message contains an unsubscribe link and supports one-click unsubscribe. Templates may place the link using the `{{unsubscribe_url}}` placeholder.

For SES delivery, bounce and complaint events, optionally set `SES_CONFIGURATION_SET` to an existing configuration set with event publishing enabled. Process a trusted SES event JSON file, or its SNS notification envelope, with `python -m flask --app app apply-ses-event event.json`. Phase 1 uses operator-driven event ingestion. Permanent bounces and complaints suppress further email for the contact.

## Email template library

AutoSponder installs the complete 50-design catalog on startup. Existing customized templates stay available. Pristine starters with no campaign or sequence references are upgraded in place to their corresponding full designs; edited or referenced starters are kept separately.

Open **Templates** to browse, search, and preview the designs. Choose **Use This Template** to customize a copy. In a campaign or sequence step, **Browse template gallery** opens the same editor, then selects the saved copy in the form. Save the campaign or step to attach it. Give each brand's copy its own name.

Replace example content and links before using a design. Authentication and transactional layouts are reusable email designs. AutoSponder does not generate provider-specific verification links or codes; replace those example values with your own content. AutoSponder fills the unsubscribe link through its existing mail integration.

The HTML, template metadata and thumbnails come from [Niraj Rajgor’s email-templates project](https://github.com/nirajrajgor/email-templates/tree/cf5c6e34068c6282e1e4c354791d5fcce9267b21) under the [MIT license](template_library/LICENSE). Installed templates keep the source layout and image references and include the MIT notice. Full previews and delivered emails load the original remote images when their hosts and the viewer's email client allow them.

## Visual email builder and Media Library

The editor uses [GrapesJS](https://github.com/GrapesJS/grapesjs) and its [Newsletter preset](https://github.com/GrapesJS/preset-newsletter). The browser bundles and their licenses are checked into `static/vendor/email-builder/`; Railway needs no Node build step. The editor uses DOMPurify when opening saved HTML and exports email markup with inline styles. Original library templates remain unchanged. Edited copies are regenerated by the builder, so client-specific markup can render differently; preview both widths before using a copy.

Choose **Use This Template** or **Create blank email** to open the builder. Drag a block from **Blocks**, double-click text to edit it, and use **Styles** for fonts, colors and sizing. Open **Media Library** in the builder to reuse an uploaded image, or drop a file onto the email canvas to upload and insert it. Use **Desktop preview** or **Mobile preview** to see the exported email before saving.

Uploaded PNG, JPEG, WebP and GIF files are limited to 5 MB and stored in PostgreSQL `BYTEA`. The dashboard can search, preview, rename and delete unused images. Saved templates, campaign and sequence contents, and email history protect referenced images from deletion. Each image has a stable public URL so a recipient can view it without signing in. The default production origin is the existing Railway domain. Set the existing optional `APP_BASE_URL` only if you move AutoSponder to another HTTPS domain. For local HTTP testing, set `LOCAL_HTTP=1` and use your local origin for `APP_BASE_URL`.

Campaigns and autoresponder steps take an HTML snapshot when a template is attached. **Edit saved email** opens that snapshot in the builder. Save and select a new copy, then save the campaign or step to attach it. Edits to a reusable template no longer change emails already prepared from it. Startup automatically adds the media table and backfills snapshots for existing records. Email sending stays disabled by default.
