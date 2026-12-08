import csv
import hashlib
import hmac
import io
import os
import re
import secrets
from datetime import datetime, timezone
from functools import wraps

import click
from flask import (
    Flask, Response, abort, flash, g, redirect, render_template, request, session, url_for,
)
from werkzeug.middleware.proxy_fix import ProxyFix
from psycopg import Error, OperationalError

from db import connect, initialize, unsubscribe
from media import MEDIA_LOCK, filename, image_details, image_in_use, read_upload
from template_library import CATALOG

from sender import MAX_SENDER_NAME_LENGTH, clean_sender_name, mailbox, sender_email, sender_names

app = Flask(__name__)
password = os.getenv("ADMIN_PASSWORD", "")
if len(password) >= 16:
    app.secret_key = hashlib.sha256(b"AutoSponder session v1\0" + password.encode()).digest()
app.config.update(
    MAX_CONTENT_LENGTH=16 * 1024 * 1024,
    SESSION_COOKIE_SECURE=os.getenv("LOCAL_HTTP") != "1",
    SESSION_COOKIE_HTTPONLY=True,
    SESSION_COOKIE_SAMESITE="Lax",
)
if os.getenv("RAILWAY_ENVIRONMENT_ID"):
    app.wsgi_app = ProxyFix(app.wsgi_app, x_proto=1)

EMAIL = re.compile(r"[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+")
VIEWS = ("overview", "contacts", "campaigns", "templates", "autoresponders", "media-library", "sender-settings")
TEMPLATE_CATEGORIES = (
    "Newsletter", "Marketing", "Product Announcements", "Welcome", "Ecommerce",
    "Transactional", "Account", "Authentication", "Custom",
)
STARTER_CATEGORIES = {
    "Starter: Newsletter": "Newsletter",
    "Starter: Product Announcement": "Marketing",
    "Starter: Promotional Email": "Marketing",
}


@app.after_request
def security_headers(response):
    response.headers["Cache-Control"] = "no-store"
    response.headers["Referrer-Policy"] = "no-referrer"
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["Content-Security-Policy"] = (
        "default-src 'none'; style-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'"
    )
    section = (request.view_args or {}).get("section")
    if request.endpoint == "dashboard":
        if section in ("contacts", "templates", "campaigns", "autoresponders", "media-library"):
            response.headers["Content-Security-Policy"] += "; script-src 'self'"
        if section in ("templates", "campaigns", "autoresponders"):
            response.headers["Content-Security-Policy"] += "; frame-src 'self'"
        if section == "templates":
            response.headers["Content-Security-Policy"] += "; img-src 'self'"
            if g.get("show_email_builder"):
                response.headers["Content-Security-Policy"] = (
                    response.headers["Content-Security-Policy"]
                    .replace("style-src 'self'", "style-src 'self' 'unsafe-inline'")
                    .replace("img-src 'self'", "img-src 'self' https: data: blob:")
                    .replace("frame-src 'self'", "frame-src 'self' blob:")
                    + "; connect-src 'self'; font-src 'self' data:"
                )
            if request.args.get("picker") == "1":
                response.headers["Content-Security-Policy"] = response.headers["Content-Security-Policy"].replace(
                    "frame-ancestors 'none'", "frame-ancestors 'self'",
                )
        if section == "media-library":
            response.headers["Content-Security-Policy"] += "; img-src 'self' https:; connect-src 'self'"
    if request.endpoint == "campaign_send":
        response.headers["Content-Security-Policy"] += "; script-src 'self'; connect-src 'self'"
    if request.endpoint == "public_image" and response.status_code == 200:
        response.headers["Cache-Control"] = "public, max-age=3600"
    if request.endpoint == "template_preview" and response.status_code == 200:
        response.headers["Content-Security-Policy"] = (
            "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src https: data:; "
            "form-action 'none'; frame-ancestors 'self'; base-uri 'none'"
        )
        if os.getenv("LOCAL_HTTP") == "1":
            response.headers["Content-Security-Policy"] = response.headers["Content-Security-Policy"].replace(
                "img-src https: data:", "img-src https: http: data:",
            )
    return response


def admin(view):
    @wraps(view)
    def protected(*args, **kwargs):
        if not app.secret_key:
            return render_template("access.html", setup=True), 503
        if not session.get("admin"):
            return redirect(url_for("login"))
        if request.method == "POST" and not hmac.compare_digest(
            request.form.get("csrf", "").encode(), session["csrf"].encode()
        ):
            abort(400)
        return view(*args, **kwargs)
    return protected


@app.route("/login", methods=["GET", "POST"])
def login():
    if not app.secret_key:
        return render_template("access.html", setup=True), 503
    if request.method == "POST":
        if not hmac.compare_digest(
            request.form.get("csrf", "").encode(), session.get("csrf", "-").encode()
        ):
            abort(400)
        if hmac.compare_digest(request.form.get("password", "").encode(), password.encode()):
            session.clear()
            session.update(admin=True, csrf=secrets.token_urlsafe(32))
            return redirect(url_for("dashboard"))
        flash("Incorrect password.")
    session.setdefault("csrf", secrets.token_urlsafe(32))
    return render_template("access.html")


@app.post("/logout")
@admin
def logout():
    session.clear()
    return redirect(url_for("login"))


@app.get("/health")
def health():
    try:
        with connect() as db:
            db.execute("SELECT 1 FROM contacts LIMIT 1")
    except (Error, KeyError):
        return {"status": "database unavailable"}, 503
    return {"status": "ok"}


@app.route("/unsubscribe/<uuid:token>", methods=["GET", "POST"])
def opt_out(token):
    with connect() as db:
        contact = db.execute("SELECT id, status FROM contacts WHERE unsubscribe_token = %s", (token,)).fetchone()
        if contact is None:
            abort(404)
        done = contact["status"] == "unsubscribed"
        if request.method == "POST":
            unsubscribe(db, contact["id"], "Unsubscribe link")
            done = True
    return render_template("access.html", opt_out=True, done=done)


@app.get("/")
@app.get("/<section>")
@admin
def dashboard(section="overview"):
    if section not in VIEWS:
        abort(404)
    if section == "media-library":
        return render_template("dashboard.html", section=section, VIEWS=VIEWS)
    if section == "sender-settings":
        email = sender_email().lower()
        with connect() as db:
            names = sender_names(db)
        if email:
            names.setdefault(email, "")
        return render_template(
            "dashboard.html", section=section, VIEWS=VIEWS, active_sender=email,
            sender_names=sorted(names.items(), key=lambda item: (item[0] != email, item[0])),
            max_sender_name_length=MAX_SENDER_NAME_LENGTH,
        )
    try:
        page = max(1, min(1000000, int(request.args.get("page", 1))))
        selected = int(request.args["edit"]) if request.args.get("edit") else None
    except ValueError:
        abort(400)
    query = request.args.get("q", "").strip()
    list_id = request.args.get("list_id", type=int) if section == "contacts" else None
    picker = section == "templates" and request.args.get("picker") == "1"
    with connect() as db:
        lists = db.execute("SELECT * FROM email_lists ORDER BY name").fetchall()
        templates = db.execute("""
            SELECT id, name, category, library_key FROM templates ORDER BY name, id
            """).fetchall()
        stats = rows = steps = history = forms = None
        contact_list = next((item for item in lists if item["id"] == list_id), None)
        more = False
        if section == "overview":
            stats = db.execute("""
                SELECT (SELECT count(*) FROM contacts) AS contacts,
                    (SELECT count(*) FROM email_lists) AS lists,
                    (SELECT count(*) FROM campaigns) AS campaigns,
                    (SELECT count(*) FROM sequences WHERE active_since IS NOT NULL) AS sequences
                """).fetchone()
            history = db.execute("""
                SELECT h.status, h.detail, h.updated_at, c.email FROM email_history h
                JOIN contacts c ON c.id = h.contact_id ORDER BY h.id DESC LIMIT 15
                """).fetchall()
        elif section == "contacts":
            if contact_list:
                list_total = db.execute(
                    "SELECT count(*) AS total FROM memberships WHERE list_id = %s", (list_id,),
                ).fetchone()["total"]
                rows = db.execute("""
                    SELECT c.*, ARRAY(SELECT m.list_id FROM memberships m WHERE m.contact_id = c.id) AS list_ids
                    FROM memberships member JOIN contacts c ON c.id = member.contact_id
                    WHERE member.list_id = %s AND strpos(c.email, lower(%s)) > 0
                    ORDER BY member.contact_id DESC LIMIT 51 OFFSET %s
                    """, (list_id, query, (page - 1) * 50)).fetchall()
                more = len(rows) > 50
                rows = rows[:50]
        elif section == "campaigns":
            rows = db.execute("SELECT * FROM campaigns ORDER BY id DESC").fetchall()
            campaign_template_id = request.args.get("template_id", type=int) if selected is None else None
            if selected is None and "template_id" in request.args and not any(
                item["id"] == campaign_template_id for item in templates
            ):
                abort(404)
        elif section == "autoresponders":
            rows = db.execute("SELECT * FROM sequences ORDER BY id DESC").fetchall()
            steps = db.execute("SELECT * FROM sequence_steps ORDER BY day").fetchall()
        else:
            category = request.args.get("category", "")
            blank = request.args.get("build") == "1"
            by_id = {item["id"]: item for item in templates}
            for template in templates:
                template["category"] = template["category"] or STARTER_CATEGORIES.get(template["name"], "Custom")
                template["library"] = CATALOG.get(template["library_key"])
            preview = by_id.get(request.args.get("preview", type=int))
            source = by_id.get(request.args.get("use", type=int))
            chosen = by_id.get(request.args.get("chosen", type=int)) if picker else None
            forms = by_id.get(selected)
            campaign_email = request.args.get("campaign_email", type=int) if picker else None
            step_email = request.args.get("step_email", type=int) if picker else None
            if campaign_email is not None:
                saved_email = db.execute("""
                    SELECT template_id, email_html, name FROM campaigns
                    WHERE id=%s AND status IN ('draft', 'scheduled')
                    """, (campaign_email,)).fetchone()
            elif step_email is not None:
                saved_email = db.execute("""
                    SELECT template_id, email_html, subject AS name FROM sequence_steps WHERE id=%s
                    """, (step_email,)).fetchone()
            else:
                saved_email = None
            if (campaign_email is not None or step_email is not None) and saved_email is None:
                abort(404)
            if saved_email:
                source = dict(by_id[saved_email["template_id"]], name=saved_email["name"], html=saved_email["email_html"])
            if forms and (forms["library_key"] or picker):
                return redirect(url_for("dashboard", section="templates", use=forms["id"], picker=1 if picker else None))
            if (editor := source or forms) and not editor.get("html"):
                editor["html"] = db.execute("SELECT html FROM templates WHERE id=%s", (editor["id"],)).fetchone()["html"]
            custom_gallery = category == "Custom" and not (query or blank or editor or preview or chosen)
            g.show_email_builder = not (preview or chosen) and bool(editor or blank or custom_gallery)
            rows = [
                item for item in templates
                if (not category or item["category"] == category)
                and query.casefold() in (
                    item["name"] + " " + item["category"] + " " + (item["library"] or {}).get("description", "")
                ).casefold()
            ]
        if section != "templates" and selected is not None and rows is not None:
            forms = next((row for row in rows if row["id"] == selected), None)
    return render_template(
        "template_picker.html" if picker else "dashboard.html",
        VIEWS=VIEWS, TEMPLATE_CATEGORIES=TEMPLATE_CATEGORIES, **locals(),
    )


@app.route("/campaigns/<int:campaign_id>/send", methods=["GET", "POST"])
@admin
def campaign_send(campaign_id):
    from botocore.exceptions import BotoCoreError
    from mail import send_campaign_batch, sending_enabled

    if request.method == "POST":
        try:
            return send_campaign_batch(campaign_id, start=request.form.get("start") == "1")
        except click.ClickException as error:
            return {"error": error.message}, 409
        except BotoCoreError:
            return {"error": "Amazon SES could not be reached. Check the sending configuration and try again."}, 503
        except Error:
            app.logger.exception("Could not process campaign %s", campaign_id)
            return {"error": "Sending paused. Open the campaign again to continue processing queued recipients."}, 503
    with connect() as db:
        campaign = db.execute("""
            SELECT p.id, p.name, p.subject, p.status, l.name AS list_name,
                (SELECT count(*) FROM memberships m JOIN contacts c ON c.id=m.contact_id
                 WHERE m.list_id=p.list_id AND c.status='subscribed') AS recipients
            FROM campaigns p JOIN email_lists l ON l.id=p.list_id WHERE p.id=%s
            """, (campaign_id,)).fetchone()
    if campaign is None:
        abort(404)
    return render_template("campaign_send.html", campaign=campaign, enabled=sending_enabled())


@app.get("/templates/<int:template_id>/preview")
@app.post("/templates/preview", defaults={"template_id": None})
@admin
def template_preview(template_id):
    if template_id is None:
        html = request.form.get("html", "")
        if len(html) > 500000:
            abort(413)
    else:
        with connect() as db:
            template = db.execute("SELECT html FROM templates WHERE id=%s", (template_id,)).fetchone()
        if template is None:
            abort(404)
        html = template["html"]
    return html.replace("{{unsubscribe_url}}", "#"), 200, {"Content-Type": "text/html; charset=utf-8"}


@app.get("/media/images/<uuid:image_id>")
def public_image(image_id):
    with connect() as db:
        row = db.execute("SELECT image_data, mime_type FROM media_images WHERE id=%s", (image_id,)).fetchone()
    if row is None:
        abort(404)
    return Response(row["image_data"], mimetype=row["mime_type"])


@app.route("/media/api", methods=["GET", "POST"])
@admin
def media_collection():
    try:
        with connect() as db:
            if request.method == "GET":
                rows = db.execute("""
                    SELECT id,filename,mime_type,file_size,uploaded_at FROM media_images ORDER BY uploaded_at DESC
                    """).fetchall()
                return {"images": [image_details(row) for row in rows]}
            name, data, mime = read_upload(request.files.get("image"))
            row = db.execute("""
                INSERT INTO media_images(filename,image_data,mime_type,file_size) VALUES (%s,%s,%s,%s)
                RETURNING id,filename,mime_type,file_size,uploaded_at
                """, (name, data, mime, len(data))).fetchone()
    except ValueError as error:
        return {"error": str(error)}, 400
    except Error:
        return {"error": "The media library could not be reached. Try again."}, 503
    return {"image": image_details(row)}, 201


@app.post("/media/api/<uuid:image_id>/<action>")
@admin
def manage_image(image_id, action):
    if action not in ("rename", "delete"):
        abort(404)
    try:
        with connect() as db:
            if action == "rename":
                row = db.execute("""
                    UPDATE media_images SET filename=%s WHERE id=%s
                    RETURNING id,filename,mime_type,file_size,uploaded_at
                    """, (filename(request.form.get("filename", "")), image_id)).fetchone()
            else:
                db.execute("SELECT pg_advisory_xact_lock(%s)", (MEDIA_LOCK,))
                if image_in_use(db, image_id):
                    return {"error": "This image is used by a template, campaign, sequence step, or email history."}, 409
                row = db.execute("DELETE FROM media_images WHERE id=%s RETURNING id", (image_id,)).fetchone()
    except ValueError as error:
        return {"error": str(error)}, 400
    except Error:
        return {"error": "The image could not be saved. Try again."}, 503
    if row is None:
        return {"error": "Image not found."}, 404
    return {"image": image_details(row)} if action == "rename" else {"deleted": str(image_id)}


def lock_media_references(db, html):
    db.execute("SELECT pg_advisory_xact_lock_shared(%s)", (MEDIA_LOCK,))
    images = set(re.findall(r"/media/images/([0-9a-fA-F-]{36})(?![0-9a-fA-F-])", html))
    for image_id in images:
        if not db.execute("SELECT id FROM media_images WHERE id::text=lower(%s)", (image_id,)).fetchone():
            raise ValueError("An image in this email was removed from the media library. Replace it and save again.")


def template_html(db, template_id):
    record = db.execute("SELECT html FROM templates WHERE id=%s", (template_id,)).fetchone()
    if record is None:
        raise ValueError("Choose an existing template.")
    lock_media_references(db, record["html"])
    return record["html"]


def required(name, limit=200):
    value = request.form.get(name, "").strip()
    if not value or len(value) > limit:
        raise ValueError(f"Enter a valid {name.replace('_', ' ')}.")
    return value


def contact_values(email, first="", last="", status="subscribed"):
    email = email.strip().lower()
    if len(email) > 254 or not EMAIL.fullmatch(email):
        raise ValueError("Invalid email address.")
    if status not in ("subscribed", "unsubscribed"):
        raise ValueError("Use subscribed or unsubscribed for status.")
    return email, first.strip()[:200], last.strip()[:200], status


def import_contacts(db, rows, list_id):
    with db.cursor().copy("COPY incoming_contacts FROM STDIN") as stream:
        for row in rows:
            stream.write_row(row)
    total = db.execute("SELECT count(DISTINCT email) AS total FROM incoming_contacts").fetchone()["total"]
    if not total:
        raise ValueError("The CSV has no contacts to import.")
    created = db.execute("""
        INSERT INTO contacts(email, first_name, last_name)
        SELECT DISTINCT ON (email) email, first_name, last_name
        FROM incoming_contacts ORDER BY email, status DESC, first_name, last_name
        ON CONFLICT(email) DO NOTHING
        """).rowcount
    db.execute("""
        WITH suppressed AS (
            UPDATE contacts c SET status = 'unsubscribed', unsubscribed_at = now()
            WHERE c.status = 'subscribed' AND EXISTS (
                SELECT 1 FROM incoming_contacts i WHERE i.email = c.email AND i.status = 'unsubscribed'
            ) RETURNING c.id
        )
        INSERT INTO email_history(contact_id, status, detail)
        SELECT id, 'unsubscribed', 'CSV import' FROM suppressed
        """)
    added = db.execute("""
        INSERT INTO memberships(contact_id, list_id)
        SELECT DISTINCT c.id, %s::bigint FROM incoming_contacts i JOIN contacts c USING (email)
        ON CONFLICT DO NOTHING
        """, (list_id,)).rowcount
    return total, created, added


@app.errorhandler(413)
def import_too_large(error):
    if request.view_args == {"section": "contacts", "action": "import"}:
        flash("The upload exceeds 16 MB. Split the CSV into smaller files and try again.", "import-error")
        return redirect(url_for("dashboard", section="contacts", _anchor="import-csv"))
    return error


@app.post("/manage/<section>/<action>")
@admin
def manage(section, action):
    actions = {
        "sender-settings": {"save"},
        "contacts": {"add", "import", "update", "create-list"},
        "campaigns": {"save"},
        "templates": {"save"},
        "autoresponders": {"save", "step", "remove-step"},
    }
    if action not in actions.get(section, set()):
        abort(404)
    importing = section == "contacts" and action == "import"
    review_send = section == "campaigns" and request.form.get("intent") == "send"
    picking = section == "templates" and request.args.get("picker") == "1"
    builder_save = section == "templates" and request.form.get("builder") == "1"
    error_category = "import-error" if importing else "message"
    save_error = "The change could not be saved. Check the selections and try again."
    try:
        with connect() as db:
            if section == "contacts":
                message = manage_contacts(db, action)
            elif section == "sender-settings":
                email = mailbox(request.form.get("sender_email", "").strip()).addr_spec.lower()
                name = clean_sender_name(request.form.get("sender_name", ""))
                db.execute("""
                    INSERT INTO sender_names(email, display_name) VALUES (%s, %s)
                    ON CONFLICT (email) DO UPDATE SET display_name=excluded.display_name
                    """, (email, name))
                message = "Sender name saved."
            else:
                message = save_content(db, section, action)
    except UnicodeError:
        flash("Save the CSV as UTF-8 and try again." if importing else save_error, error_category)
    except csv.Error as error:
        flash(f"Invalid CSV format: {error}.", error_category)
    except ValueError as error:
        if builder_save:
            return {"error": str(error)}, 400
        flash(str(error), error_category)
    except OperationalError:
        if builder_save:
            return {"error": "The database is temporarily unavailable. Your edits are still open."}, 503
        if importing:
            return render_template("import_unavailable.html"), 503
        flash(save_error, error_category)
    except Error:
        if builder_save:
            return {"error": save_error}, 503
        flash("PostgreSQL rejected the import. No contacts or lists were saved." if importing else save_error,
              error_category)
    else:
        if section == "templates":
            if picking:
                destination = url_for("dashboard", section="templates", picker=1, chosen=message)
                return {"redirect": destination} if builder_save else redirect(destination)
            flash("Template saved.")
            if builder_save:
                if request.form.get("intent") == "campaign":
                    return {"redirect": url_for("dashboard", section="campaigns", template_id=message)}
                return {"redirect": url_for("dashboard", section="templates", edit=message, category=request.form.get("category") or None)}
        elif section == "campaigns":
            if review_send:
                return redirect(url_for("campaign_send", campaign_id=message))
            flash("Saved.")
        else:
            flash(message, "import-success" if importing else "message")
    if picking:
        return redirect(url_for("dashboard", section="templates", picker=1, use=request.form.get("source_id", type=int)))
    if section == "contacts" and action == "update" and request.args.get("list_id", type=int) is not None:
        return redirect(url_for(
            "dashboard", section=section, list_id=request.args.get("list_id", type=int),
            page=request.args.get("page", type=int), q=request.args.get("q"), _anchor="contact-directory",
        ))
    return redirect(url_for("dashboard", section=section, _anchor="import-csv" if importing else None))


def manage_contacts(db, action):
    if action == "create-list":
        name = request.form.get("name", "").strip()
        if not name or len(name) > 200:
            raise ValueError("Enter a list name of 1 to 200 characters.")
        # Serialize standalone requests for the same name, regardless of capitalization.
        db.execute("SELECT pg_advisory_xact_lock(681270237, hashtext(lower(%s)))", (name,))
        created = db.execute("""
            INSERT INTO email_lists(name)
            SELECT %s WHERE NOT EXISTS (SELECT 1 FROM email_lists WHERE lower(name) = lower(%s))
            ON CONFLICT(name) DO NOTHING
            RETURNING id
            """, (name, name)).fetchone()
        if created is None:
            raise ValueError("An email list with that name already exists.")
        return f'Email list "{name}" created.'
    if action == "update":
        contact_id = int(required("id"))
        db.execute("SELECT id FROM contacts WHERE id = %s FOR UPDATE", (contact_id,))
        if request.form.get("unsubscribe"):
            unsubscribe(db, contact_id, "Administrator")
        db.execute("UPDATE contacts SET first_name=%s, last_name=%s WHERE id=%s",
                   (request.form.get("first_name", "")[:200], request.form.get("last_name", "")[:200], contact_id))
        list_ids = [int(value) for value in request.form.getlist("lists")]
        db.execute("DELETE FROM memberships WHERE contact_id=%s AND NOT (list_id = ANY(%s))",
                   (contact_id, list_ids))
        db.execute("""
            INSERT INTO memberships(contact_id, list_id) SELECT %s, unnest(%s::bigint[])
            ON CONFLICT DO NOTHING
            """, (contact_id, list_ids))
        return "Contact updated."
    list_id = request.form.get("list_id") or None
    if action == "add":
        values = contact_values(required("email", 254), request.form.get("first_name", ""), request.form.get("last_name", ""))
        contact = db.execute("""
            INSERT INTO contacts(email, first_name, last_name) VALUES (%s, %s, %s)
            ON CONFLICT(email) DO NOTHING RETURNING id
            """, values[:3]).fetchone()
        if list_id:
            db.execute("""
                INSERT INTO memberships(contact_id, list_id)
                SELECT id, %s FROM contacts WHERE email=%s ON CONFLICT DO NOTHING
                """, (list_id, values[0]))
        return "Contact saved." if contact else "That email already exists. Subscription status was preserved."
    upload = request.files.get("csv")
    if not upload:
        raise ValueError("Choose a CSV file.")
    reader = csv.DictReader(io.TextIOWrapper(upload.stream, encoding="utf-8-sig", newline=""), strict=True)
    headers = [field.strip().lower() for field in reader.fieldnames or ()]
    if "email" not in headers or len(headers) != len(set(headers)):
        raise ValueError("The CSV needs a unique email column.")
    reader.fieldnames = headers
    if list_id == "new":
        list_name = required("new_list_name")
        db.execute("INSERT INTO email_lists(name) VALUES (%s) ON CONFLICT DO NOTHING", (list_name,))
        list_id = db.execute("SELECT id FROM email_lists WHERE name=%s", (list_name,)).fetchone()["id"]
    elif not list_id or not list_id.isdecimal():
        raise ValueError("Choose an existing email list or create a new one.")
    else:
        email_list = db.execute("SELECT name FROM email_lists WHERE id=%s", (list_id,)).fetchone()
        if email_list is None:
            raise ValueError("That email list no longer exists. Choose another list.")
        list_name = email_list["name"]

    def rows():
        for record in reader:
            try:
                if None in record or None in record.values():
                    raise ValueError("Column count does not match the header.")
                if any("\x00" in value for value in record.values()):
                    raise ValueError("Remove the embedded null character.")
                name = record.get("name", "").split(maxsplit=1)
                first = record.get("first_name", "").strip() or (name[0] if name else "")
                last = record.get("last_name", "").strip() or (name[1] if len(name) > 1 else "")
                status = record.get("status", "").strip().lower() or "subscribed"
                if "optin" in record:
                    optin = record["optin"].strip().lower()
                    if optin in {"", "0", "false", "no", "n", "off", "unsubscribed", "opted out"}:
                        status = "unsubscribed"
                    elif optin not in {"1", "true", "yes", "y", "on", "subscribed", "opted in", "single", "double"}:
                        raise ValueError("Use single/double, yes/no, true/false, or 1/0 for optin.")
                yield contact_values(record["email"], first, last, status)
            except ValueError as error:
                raise ValueError(f"CSV line {reader.line_num}: {error}") from error

    db.execute("""
        CREATE TEMP TABLE incoming_contacts(email text, first_name text, last_name text, status text)
        ON COMMIT DROP
        """)
    total, created, added = import_contacts(db, rows(), list_id)
    noun = "contact" if total == 1 else "contacts"
    return f"Imported {total:,} unique {noun} into {list_name}. New contacts: {created:,}. Added to list: {added:,}."


def save_content(db, section, action):
    record_id = request.form.get("id", type=int)
    if section == "templates":
        category = request.form.get("category") or None
        if category and category not in TEMPLATE_CATEGORIES:
            raise ValueError("Choose a template category.")
        values = required("name"), required("html", 500000), category
        lock_media_references(db, values[1])
        if record_id:
            template = db.execute("""
                UPDATE templates SET name=%s, html=%s, category=coalesce(%s, category)
                WHERE id=%s AND library_key IS NULL RETURNING id
                """, (*values, record_id)).fetchone()
            if template is None:
                raise ValueError("Choose Use This Template to save a copy of a library original.")
        else:
            template = db.execute("""
                INSERT INTO templates(name, html, category) VALUES (%s, %s, %s) RETURNING id
                """, values).fetchone()
        return template["id"]
    elif section == "campaigns":
        schedule = request.form.get("schedule") if record_id or request.form.get("intent") != "send" else None
        scheduled_at = datetime.fromisoformat(schedule).replace(tzinfo=timezone.utc) if schedule else None
        template_id = int(required("template_id"))
        attached = db.execute("SELECT template_id, email_html FROM campaigns WHERE id=%s", (record_id,)).fetchone() if record_id else None
        html = attached["email_html"] if attached and attached["template_id"] == template_id else None
        if html is None:
            html = template_html(db, template_id)
        else:
            lock_media_references(db, html)
        values = (required("name"), required("subject"), int(required("list_id")),
                  template_id, "scheduled" if schedule else "draft", scheduled_at, html)
        if record_id:
            result = db.execute("""
                UPDATE campaigns SET name=%s, subject=%s, list_id=%s, template_id=%s, status=%s, scheduled_at=%s, email_html=%s
                WHERE id=%s AND status IN ('draft', 'scheduled') RETURNING id
                """, (*values, record_id)).fetchone()
            if result is None:
                raise ValueError("Only draft or scheduled campaigns can be edited.")
        else:
            result = db.execute("""
                INSERT INTO campaigns(name, subject, list_id, template_id, status, scheduled_at, email_html)
                VALUES (%s,%s,%s,%s,%s,%s,%s) RETURNING id
                """, values).fetchone()
        return result["id"]
    elif action == "step":
        template_id = int(required("template_id"))
        sequence_id = int(required("sequence_id"))
        attached = db.execute(
            "SELECT template_id, email_html FROM sequence_steps WHERE id=%s AND sequence_id=%s", (record_id, sequence_id),
        ).fetchone() if record_id else None
        html = attached["email_html"] if attached and attached["template_id"] == template_id else None
        if html is None:
            html = template_html(db, template_id)
        else:
            lock_media_references(db, html)
        values = int(required("day")), required("subject"), template_id, html
        if record_id:
            db.execute("""
                UPDATE sequence_steps SET day=%s, subject=%s, template_id=%s, email_html=%s WHERE id=%s AND sequence_id=%s
                """, (*values, record_id, sequence_id))
        else:
            db.execute("""
                INSERT INTO sequence_steps(day, subject, template_id, email_html, sequence_id) VALUES (%s,%s,%s,%s,%s)
                """, (*values, sequence_id))
    elif action == "remove-step":
        db.execute("DELETE FROM sequence_steps WHERE id=%s AND sequence_id=%s",
                   (record_id, int(required("sequence_id"))))
    else:
        values = required("name"), int(required("list_id"))
        active = bool(request.form.get("active"))
        if record_id:
            db.execute("""
                UPDATE sequences SET name=%s, list_id=%s,
                    active_since=CASE WHEN %s THEN coalesce(active_since, now()) ELSE NULL END WHERE id=%s
                """, (*values, active, record_id))
        else:
            db.execute("""
                INSERT INTO sequences(name, list_id, active_since) VALUES (%s,%s,CASE WHEN %s THEN now() END)
                """, (*values, active))
    return "Saved."


@app.cli.command("init-db")
def init_db_command():
    initialize()


@app.cli.command("send-due")
@click.option("--limit", type=click.IntRange(1, 1000), default=100)
def send_due_command(limit):
    from mail import send_due
    send_due(limit)


@app.cli.command("apply-ses-event")
@click.argument("event", type=click.File("r"))
def apply_ses_event(event):
    import json
    from mail import apply_feedback
    click.echo(apply_feedback(json.load(event)))


if __name__ == "__main__":
    initialize()
    app.run(host="0.0.0.0", port=int(os.getenv("PORT", "8080")))
