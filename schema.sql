CREATE TABLE IF NOT EXISTS sender_names (
    email text PRIMARY KEY CHECK (email = lower(email)),
    display_name text NOT NULL CHECK (char_length(display_name) <= 100)
);
CREATE TABLE IF NOT EXISTS contacts (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    email text NOT NULL UNIQUE CHECK (email = lower(email)),
    first_name text NOT NULL DEFAULT '',
    last_name text NOT NULL DEFAULT '',
    signed_up_at timestamptz NOT NULL DEFAULT now(),
    status text NOT NULL DEFAULT 'subscribed' CHECK (status IN ('subscribed', 'unsubscribed')),
    unsubscribed_at timestamptz,
    unsubscribe_token uuid NOT NULL UNIQUE DEFAULT gen_random_uuid()
);
CREATE TABLE IF NOT EXISTS email_lists (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name text NOT NULL UNIQUE
);
CREATE TABLE IF NOT EXISTS memberships (
    contact_id bigint REFERENCES contacts(id),
    list_id bigint REFERENCES email_lists(id),
    joined_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (list_id, contact_id)
);
CREATE TABLE IF NOT EXISTS templates (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name text NOT NULL,
    html text NOT NULL
);
ALTER TABLE templates ADD COLUMN IF NOT EXISTS category text;
ALTER TABLE templates ADD COLUMN IF NOT EXISTS library_key text;
CREATE UNIQUE INDEX IF NOT EXISTS templates_library_key ON templates(library_key);
CREATE TABLE IF NOT EXISTS template_seed_batches (
    name text PRIMARY KEY
);
CREATE TABLE IF NOT EXISTS campaigns (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name text NOT NULL,
    subject text NOT NULL,
    list_id bigint NOT NULL REFERENCES email_lists(id),
    template_id bigint NOT NULL REFERENCES templates(id),
    status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'scheduled', 'sending', 'sent')),
    scheduled_at timestamptz,
    sent_at timestamptz
);
CREATE TABLE IF NOT EXISTS sequences (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name text NOT NULL,
    list_id bigint NOT NULL REFERENCES email_lists(id),
    active_since timestamptz
);
CREATE TABLE IF NOT EXISTS sequence_steps (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    sequence_id bigint NOT NULL REFERENCES sequences(id),
    day integer NOT NULL CHECK (day >= 1),
    subject text NOT NULL,
    template_id bigint NOT NULL REFERENCES templates(id),
    UNIQUE (sequence_id, day)
);
CREATE TABLE IF NOT EXISTS email_history (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    contact_id bigint NOT NULL REFERENCES contacts(id),
    campaign_id bigint REFERENCES campaigns(id),
    step_id bigint REFERENCES sequence_steps(id),
    status text NOT NULL CHECK (status IN ('queued', 'sending', 'accepted', 'failed', 'delivered', 'bounced', 'complained', 'unsubscribed', 'skipped')),
    subject text,
    html text,
    message_id text UNIQUE,
    detail text,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (campaign_id, contact_id),
    UNIQUE (step_id, contact_id),
    CHECK (num_nonnulls(campaign_id, step_id) <= 1)
);
CREATE INDEX IF NOT EXISTS email_history_queue ON email_history(id) WHERE status = 'queued';
CREATE INDEX IF NOT EXISTS memberships_contact ON memberships(contact_id);
INSERT INTO email_lists(name) VALUES ('T-Shirt Help Desk'), ('Pixelnoise') ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS media_images (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    filename text NOT NULL,
    image_data bytea NOT NULL,
    mime_type text NOT NULL CHECK (mime_type IN ('image/png', 'image/jpeg', 'image/webp', 'image/gif')),
    file_size integer NOT NULL CHECK (file_size BETWEEN 1 AND 5242880),
    uploaded_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS email_html text;
ALTER TABLE sequence_steps ADD COLUMN IF NOT EXISTS email_html text;
