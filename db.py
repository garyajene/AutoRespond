import os
from pathlib import Path

import psycopg
from psycopg.rows import dict_row

from template_library import install_library


def connect():
    return psycopg.connect(
        os.environ["DATABASE_URL"], row_factory=dict_row, connect_timeout=5, options="-c timezone=UTC",
    )


def initialize():
    with connect() as db:
        db.execute("SELECT pg_advisory_xact_lock(681270235)")
        db.execute(Path(__file__).with_name("schema.sql").read_text())
        install_library(db)
        db.execute("""
            UPDATE campaigns c SET email_html=t.html FROM templates t
            WHERE c.template_id=t.id AND c.email_html IS NULL
            """)
        db.execute("""
            UPDATE sequence_steps s SET email_html=t.html FROM templates t
            WHERE s.template_id=t.id AND s.email_html IS NULL
            """)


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
