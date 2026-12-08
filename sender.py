import os
import unicodedata
from email.errors import HeaderParseError
from email.header import Header
from email.headerregistry import Address

DEFAULT_SENDER_EMAIL = "hello@tshirthelpdesk.com"
DEFAULT_SENDER_NAME = "Gary from T-Shirt Help Desk"
MAX_SENDER_NAME_LENGTH = 100


def sender_email():
    return os.getenv("SES_FROM_EMAIL", "").strip()


def mailbox(email):
    try:
        address = Address(addr_spec=email)
    except (HeaderParseError, ValueError, IndexError) as error:
        raise ValueError("Enter a valid sender email address.") from error
    if (not email.isascii() or len(email) > 254 or not address.username or not address.domain
            or address.addr_spec != email or any(ord(char) < 33 or ord(char) == 127 for char in email)):
        raise ValueError("Enter a valid sender email address.")
    return address


def clean_sender_name(name):
    if any(unicodedata.category(char) in {"Cc", "Cs", "Zl", "Zp"} for char in name):
        raise ValueError("Sender Name cannot contain line breaks or control characters.")
    name = name.strip()
    if len(name) > MAX_SENDER_NAME_LENGTH:
        raise ValueError(f"Sender Name must be at most {MAX_SENDER_NAME_LENGTH} characters.")
    return name


def sender_names(db):
    names = {DEFAULT_SENDER_EMAIL: DEFAULT_SENDER_NAME}
    names.update(
        (row["email"], row["display_name"])
        for row in db.execute("SELECT email, display_name FROM sender_names").fetchall()
    )
    return names


def sender_name(db, email):
    email = email.lower()
    row = db.execute("SELECT display_name FROM sender_names WHERE email=%s", (email,)).fetchone()
    if row is not None:
        return row["display_name"]
    return DEFAULT_SENDER_NAME if email == DEFAULT_SENDER_EMAIL else ""


def format_sender(email, name):
    address = mailbox(email)
    name = clean_sender_name(name)
    if not name:
        return address.addr_spec
    if name.isascii():
        return str(Address(display_name=name, username=address.username, domain=address.domain))
    encoded_name = " ".join(Header(name, charset="utf-8", maxlinelen=76).encode().split())
    return f"{encoded_name} <{address.addr_spec}>"
