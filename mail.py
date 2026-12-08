import json
import os
from urllib.parse import urlsplit

import boto3
import click
from botocore.config import Config
from botocore.exceptions import BotoCoreError, ClientError

from db import connect, unsubscribe
from media import MEDIA_LOCK
from sender import format_sender, sender_email, sender_name


def enqueue(db):
    db.execute("SELECT pg_advisory_xact_lock_shared(%s)", (MEDIA_LOCK,))
    db.execute("""
        WITH starting AS (
            UPDATE campaigns SET status='sending'
            WHERE status='scheduled' AND scheduled_at <= now() RETURNING *
        )
        INSERT INTO email_history(contact_id, campaign_id, status, subject, html)
        SELECT c.id, p.id, 'queued', p.subject, coalesce(p.email_html, t.html)
        FROM starting p JOIN templates t ON t.id=p.template_id
        JOIN memberships m ON m.list_id=p.list_id JOIN contacts c ON c.id=m.contact_id
        WHERE p.status='sending' AND c.status='subscribed'
        ON CONFLICT DO NOTHING
        """)
    db.execute("""
        INSERT INTO email_history(contact_id, step_id, status, subject, html)
        SELECT c.id, s.id, 'queued', s.subject, coalesce(s.email_html, t.html)
        FROM sequences a JOIN sequence_steps s ON s.sequence_id=a.id
        JOIN templates t ON t.id=s.template_id JOIN memberships m ON m.list_id=a.list_id
        JOIN contacts c ON c.id=m.contact_id
        WHERE a.active_since IS NOT NULL AND c.status='subscribed'
          AND greatest(m.joined_at,a.active_since) + (s.day-1)*interval '1 day' <= now()
        ON CONFLICT DO NOTHING
        """)


def sending_config():
    if not sending_enabled():
        raise click.ClickException("Email sending is disabled.")
    email = sender_email()
    region = os.environ.get("AWS_REGION")
    base = os.environ.get("APP_BASE_URL", "https://autorespond-production.up.railway.app").rstrip("/")
    url = urlsplit(base)
    if not email or not region or url.scheme != "https" or not url.hostname or url.path or url.query or url.fragment:
        raise click.ClickException("Set SES_FROM_EMAIL, AWS_REGION, and a valid HTTPS APP_BASE_URL.")
    client = boto3.client("sesv2", region_name=region, config=Config(
        connect_timeout=5, read_timeout=15, retries={"total_max_attempts": 1},
    ))
    return client, email, base


def outgoing_sender(db, email):
    try:
        return format_sender(email, sender_name(db, email))
    except ValueError as error:
        raise click.ClickException(str(error)) from error


def sending_enabled():
    return os.getenv("EMAIL_SENDING_ENABLED") == "true"


def send_due(limit):
    client, email, base = sending_config()
    with connect() as db:
        sender = outgoing_sender(db, email)
        if not db.execute("SELECT pg_try_advisory_lock(681270236) AS locked").fetchone()["locked"]:
            raise click.ClickException("A send run is already in progress.")
        enqueue(db)
        db.commit()
        messages = db.execute("""
            SELECT h.*, coalesce(p.list_id, a.list_id) AS list_id
            FROM email_history h LEFT JOIN campaigns p ON p.id=h.campaign_id
            LEFT JOIN sequence_steps s ON s.id=h.step_id LEFT JOIN sequences a ON a.id=s.sequence_id
            WHERE h.status='queued' AND (p.id IS NOT NULL OR a.active_since IS NOT NULL)
            ORDER BY h.id LIMIT %s
            """, (limit,)).fetchall()
        db.commit()
        for message in messages:
            send_one(db, client, sender, base, message)
        db.execute("""
            UPDATE campaigns p SET status='sent', sent_at=now() WHERE status='sending'
              AND NOT EXISTS (SELECT 1 FROM email_history h WHERE h.campaign_id=p.id
                              AND h.status IN ('queued', 'sending'))
            """)
    click.echo(f"Processed {len(messages)} queued messages.")


def send_campaign_batch(campaign_id, start=False):
    client, email, base = sending_config()
    with connect() as db:
        sender = outgoing_sender(db, email)
        if not db.execute("SELECT pg_try_advisory_lock(681270236) AS locked").fetchone()["locked"]:
            raise click.ClickException("A send is already in progress. Try again shortly.")
        db.execute("SELECT pg_advisory_xact_lock_shared(%s)", (MEDIA_LOCK,))
        campaign = db.execute("SELECT status FROM campaigns WHERE id=%s FOR UPDATE", (campaign_id,)).fetchone()
        if campaign is None:
            raise click.ClickException("Campaign not found.")
        if campaign["status"] in ("draft", "scheduled") and start:
            queued = db.execute("""
                INSERT INTO email_history(contact_id, campaign_id, status, subject, html)
                SELECT c.id, p.id, 'queued', p.subject, coalesce(p.email_html, t.html)
                FROM campaigns p JOIN templates t ON t.id=p.template_id
                JOIN memberships m ON m.list_id=p.list_id JOIN contacts c ON c.id=m.contact_id
                WHERE p.id=%s AND c.status='subscribed'
                ON CONFLICT DO NOTHING
                """, (campaign_id,)).rowcount
            if not queued:
                raise click.ClickException("This list has no subscribed contacts.")
            db.execute("UPDATE campaigns SET status='sending', scheduled_at=NULL WHERE id=%s", (campaign_id,))
        elif campaign["status"] in ("draft", "scheduled"):
            raise click.ClickException("Confirm Send Now to start this campaign.")
        if campaign["status"] != "sent":
            message = db.execute("""
                SELECT h.*, p.list_id FROM email_history h JOIN campaigns p ON p.id=h.campaign_id
                WHERE h.campaign_id=%s AND h.status='queued' ORDER BY h.id LIMIT 1
                """, (campaign_id,)).fetchone()
            db.commit()
            if message:
                send_one(db, client, sender, base, message)
        counts = db.execute("""
            SELECT count(*) FILTER (WHERE status='queued') AS remaining,
                   count(*) FILTER (WHERE status='sending') AS uncertain,
                   count(*) FILTER (WHERE status IN ('accepted','delivered','bounced','complained')) AS accepted,
                   count(*) FILTER (WHERE status='failed') AS failed,
                   count(*) FILTER (WHERE status='skipped') AS skipped
            FROM email_history WHERE campaign_id=%s
            """, (campaign_id,)).fetchone()
        if not counts["remaining"] and not counts["uncertain"]:
            db.execute("""
                UPDATE campaigns SET status='sent', sent_at=now() WHERE id=%s AND status='sending'
                """, (campaign_id,))
    return counts


def update_status(db, message_id, status, detail=None, ses_id=None):
    db.execute("""
        UPDATE email_history SET status=%s, detail=%s, message_id=coalesce(%s,message_id),
            updated_at=now() WHERE id=%s
        """, (status, detail, ses_id, message_id))


def send_one(db, client, sender, base, message):
    message_id = message["id"]
    update_status(db, message_id, "sending", "Awaiting SES result. Reconcile before retrying.")
    db.commit()
    with db.transaction():
        contact = db.execute("SELECT * FROM contacts WHERE id=%s FOR UPDATE",
                             (message["contact_id"],)).fetchone()
        membership = db.execute("""
            SELECT 1 FROM memberships WHERE contact_id=%s AND list_id=%s
            """, (contact["id"], message["list_id"])).fetchone()
        if contact["status"] != "subscribed" or not membership:
            update_status(db, message_id, "skipped", "Contact unsubscribed or removed from list.")
            return
        link = f"{base}/unsubscribe/{contact['unsubscribe_token']}"
        html = message["html"].replace("{{unsubscribe_url}}", link)
        if "{{unsubscribe_url}}" not in message["html"]:
            html += f'<p><a href="{link}">Unsubscribe</a></p>'
        options = {}
        if configuration := os.environ.get("SES_CONFIGURATION_SET"):
            options["ConfigurationSetName"] = configuration
        try:
            result = client.send_email(
                FromEmailAddress=sender,
                Destination={"ToAddresses": [contact["email"]]},
                Content={"Simple": {
                    "Subject": {"Data": message["subject"], "Charset": "UTF-8"},
                    "Body": {"Html": {"Data": html, "Charset": "UTF-8"}},
                    "Headers": [
                        {"Name": "List-Unsubscribe", "Value": f"<{link}>"},
                        {"Name": "List-Unsubscribe-Post", "Value": "List-Unsubscribe=One-Click"},
                    ],
                }},
                EmailTags=[{"Name": "autosponder_history_id", "Value": str(message_id)}],
                **options,
            )
        except ClientError as error:
            response = error.response
            code = response.get("ResponseMetadata", {}).get("HTTPStatusCode", 0)
            status = "failed" if 400 <= code < 500 and code != 408 else "sending"
            update_status(db, message_id, status, response["Error"]["Code"])
        except BotoCoreError as error:
            update_status(db, message_id, "sending", type(error).__name__)
        else:
            update_status(db, message_id, "accepted", ses_id=result["MessageId"])


def apply_feedback(event):
    if isinstance(event.get("Message"), str):
        event = json.loads(event["Message"])
    kind = event.get("eventType") or event.get("notificationType")
    if kind not in ("Delivery", "Bounce", "Complaint", "Reject", "Send", "DeliveryDelay"):
        raise click.ClickException("Unsupported SES event type.")
    mail = event.get("mail", {})
    message_id = mail.get("messageId")
    if not message_id:
        raise click.ClickException("Missing SES message ID.")
    tag = mail.get("tags", {}).get("autosponder_history_id", [])
    history_id = int(tag[0]) if tag and str(tag[0]).isdigit() else None
    statuses = {"Delivery": "delivered", "Bounce": "bounced", "Complaint": "complained",
                "Reject": "failed", "Send": "accepted", "DeliveryDelay": "accepted"}
    with connect() as db:
        row = db.execute("""
            SELECT * FROM email_history WHERE message_id=%s OR
                (id=%s AND status='sending' AND message_id IS NULL)
            ORDER BY (message_id IS NOT NULL) DESC LIMIT 1
            """, (message_id, history_id)).fetchone()
        if not row:
            raise click.ClickException("No matching message in email history.")
        db.execute("SELECT id FROM contacts WHERE id=%s FOR UPDATE", (row["contact_id"],))
        row = db.execute("SELECT * FROM email_history WHERE id=%s FOR UPDATE", (row["id"],)).fetchone()
        if row["message_id"] not in (None, message_id):
            raise click.ClickException("Event message ID does not match the recorded message.")
        status = statuses[kind]
        if row["status"] not in ("complained", "bounced", "delivered", "failed") or (
            status == "complained" or status == "bounced" and row["status"] != "complained"
        ):
            update_status(db, row["id"], status, kind, message_id)
        if kind == "Complaint" or kind == "Bounce" and event.get("bounce", {}).get("bounceType") == "Permanent":
            unsubscribe(db, row["contact_id"], f"SES {kind.lower()}")
    return f"Processed SES {kind} event."
