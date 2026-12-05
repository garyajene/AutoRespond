import json
import re
from pathlib import Path


DIRECTORY = Path(__file__).with_name("template_library")
CATALOG = json.loads((DIRECTORY / "catalog.json").read_text(encoding="utf-8"))
LEGACY_STARTERS = {
    "ai-newsletter": ("Starter: Newsletter", "newsletter.html"),
    "product-announcements": ("Starter: Product Announcement", "product-announcement.html"),
    "promotional-offer": ("Starter: Promotional Email", "promotional-email.html"),
}
UNSUBSCRIBE = "{{unsubscribe_url}}"
ANCHOR = re.compile(r"(<a\b[^>]*>)(.*?)(</a\s*>)", re.IGNORECASE | re.DOTALL)
HREF = re.compile(r"""(\bhref\s*=\s*)(["'])(.*?)\2""", re.IGNORECASE | re.DOTALL)


def licensed_html(html, notice):
    return re.sub(r"<!DOCTYPE html>", lambda match: f"{match[0]}\n<!--\n{notice}\n-->",
                  html, count=1, flags=re.IGNORECASE)


def prepare_html(html, notice):
    def use_app_unsubscribe(match):
        label = re.sub(r"<[^>]*>", "", match[2]).casefold()
        before = html[max(0, match.start() - 40):match.start()]
        if "unsubscribe" not in label and not re.search(r"\bunsubscribe\s*$", before, re.IGNORECASE):
            return match[0]
        opening = HREF.sub(lambda attr: f"{attr[1]}{attr[2]}{UNSUBSCRIBE}{attr[2]}", match[1], count=1)
        return opening + match[2] + match[3]

    html = ANCHOR.sub(use_app_unsubscribe, html).replace("{{unsubscribeUrl}}", UNSUBSCRIBE)
    if UNSUBSCRIBE not in html:
        footer = f'<p style="text-align:center;font:13px Arial,sans-serif"><a href="{UNSUBSCRIBE}">Unsubscribe</a></p>'
        html = re.sub(r"</body\s*>", lambda match: footer + "\n" + match[0], html, count=1, flags=re.IGNORECASE)
    return licensed_html(html, notice)


def install_library(db):
    installed = db.execute("""
        INSERT INTO template_seed_batches(name) VALUES ('upstream-library-v1')
        ON CONFLICT DO NOTHING RETURNING name
        """).fetchone()
    if not installed:
        return

    notice = (DIRECTORY / "LICENSE").read_text(encoding="utf-8").strip()
    legacy = DIRECTORY.with_name("starter_templates")
    old_notice = (legacy / "LICENSE").read_text(encoding="utf-8").strip()
    for key, info in CATALOG.items():
        raw = (DIRECTORY / "html" / f"{key}.html").read_text(encoding="utf-8")
        html = prepare_html(raw, notice)
        # Recognize a previously imported original by its contents, independently of its name.
        existing = db.execute("""
            SELECT id FROM templates WHERE library_key IS NULL AND html IN (%s, %s)
            ORDER BY id LIMIT 1
            """, (raw, html)).fetchone()
        if existing:
            db.execute("""
                UPDATE templates SET library_key=%s, category=coalesce(category,%s), html=%s WHERE id=%s
                """, (key, info["category"], html, existing["id"]))
            continue
        if key in LEGACY_STARTERS:
            old_name, old_file = LEGACY_STARTERS[key]
            # Only replace stock starters with no campaign or sequence references.
            old_html = licensed_html((legacy / old_file).read_text(encoding="utf-8"), old_notice)
            replaced = db.execute("""
                UPDATE templates t SET name=%s, html=%s, category=%s, library_key=%s
                WHERE t.id = (
                    SELECT id FROM templates WHERE name=%s AND html=%s AND library_key IS NULL
                    ORDER BY id LIMIT 1
                ) AND NOT EXISTS (SELECT FROM campaigns WHERE template_id=t.id)
                  AND NOT EXISTS (SELECT FROM sequence_steps WHERE template_id=t.id)
                """, (info["name"], html, info["category"], key, old_name, old_html)).rowcount
            if replaced:
                continue
        db.execute("""
            INSERT INTO templates(name, html, category, library_key) VALUES (%s, %s, %s, %s)
            """, (info["name"], html, info["category"], key))
