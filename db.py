import os
from pathlib import Path

import psycopg
from psycopg.rows import dict_row


STARTER_TEMPLATES = {
    "Starter: Newsletter": "newsletter.html",
    "Starter: Product Announcement": "product-announcement.html",
    "Starter: Promotional Email": "promotional-email.html",
}


def connect():
    return psycopg.connect(
        os.environ["DATABASE_URL"], row_factory=dict_row, connect_timeout=5, options="-c timezone=UTC",
    )


def initialize():
    with connect() as db:
        db.execute("SELECT pg_advisory_xact_lock(681270235)")
        db.execute(Path(__file__).with_name("schema.sql").read_text())
        installed = db.execute("""
            INSERT INTO template_seed_batches(name) VALUES ('starter-templates-v1')
            ON CONFLICT DO NOTHING RETURNING name
            """).fetchone()
        if installed:
            directory = Path(__file__).with_name("starter_templates")
            license_notice = directory.joinpath("LICENSE").read_text(encoding="utf-8").strip()
            for name, filename in STARTER_TEMPLATES.items():
                html = directory.joinpath(filename).read_text(encoding="utf-8")
                html = html.replace("<!DOCTYPE html>", f"<!DOCTYPE html>\n<!--\n{license_notice}\n-->", 1)
                db.execute("INSERT INTO templates(name, html) VALUES (%s, %s)", (name, html))


def unsubscribe(db, contact_id, reason):
    row = db.execute("""
        UPDATE contacts SET status = 'unsubscribed', unsubscribed_at = now()
        WHERE id = %s AND status = 'subscribed' RETURNING id
        """, (contact_id,)).fetchone()
    if row:
        db.execute("""
            INSERT INTO email_history(contact_id, status, detail)
            VALUES (%s, 'unsubscribed', %s)
            """, (contact_id, reason))
