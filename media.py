import io
import os
import warnings
from pathlib import PurePath
from urllib.parse import urlsplit

from PIL import Image, ImageOps, UnidentifiedImageError


MAX_BYTES = 5 * 1024 * 1024
MAX_PIXELS = 25_000_000
MEDIA_LOCK = 681270238
IMAGE_TYPES = {"PNG": "image/png", "JPEG": "image/jpeg", "WEBP": "image/webp", "GIF": "image/gif"}
DEFAULT_BASE = "https://autorespond-production.up.railway.app"


def image_origin():
    base = os.getenv("APP_BASE_URL", DEFAULT_BASE).rstrip("/")
    url = urlsplit(base)
    schemes = {"https", "http"} if os.getenv("LOCAL_HTTP") == "1" else {"https"}
    if url.scheme in schemes and url.netloc and not (url.path or url.query or url.fragment or url.username):
        return base
    return DEFAULT_BASE


def filename(value):
    name = PurePath(value.replace("\\", "/")).name.strip()
    if not name or len(name) > 200 or any(ord(char) < 32 for char in name):
        raise ValueError("Enter an image name of 1 to 200 characters.")
    return name


def read_upload(upload):
    if upload is None or not upload.filename:
        raise ValueError("Choose a PNG, JPEG, WebP, or GIF image.")
    name = filename(upload.filename)
    data = upload.stream.read(MAX_BYTES + 1)
    if not data or len(data) > MAX_BYTES:
        raise ValueError("Each image must be between 1 byte and 5 MB.")
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("error", Image.DecompressionBombWarning)
            with Image.open(io.BytesIO(data), formats=list(IMAGE_TYPES)) as image:
                image_format = image.format
                if image.width * image.height > MAX_PIXELS:
                    raise ValueError("Choose an image with 25 million pixels or fewer.")
                image.verify()
            with Image.open(io.BytesIO(data), formats=[image_format]) as image:
                if image_format != "GIF" and not getattr(image, "is_animated", False) and max(image.size) > 2400:
                    optimized = ImageOps.exif_transpose(image)
                    optimized.thumbnail((2400, 2400), Image.Resampling.LANCZOS)
                    output = io.BytesIO()
                    options = {"quality": 90, "optimize": True} if image_format == "JPEG" else {"lossless": True}
                    optimized.save(output, format=image_format, **options)
                    if output.tell() < len(data):
                        data = output.getvalue()
                else:
                    image.load()
    except (OSError, UnidentifiedImageError, Image.DecompressionBombError, Image.DecompressionBombWarning) as error:
        raise ValueError("This file could not be read as a valid PNG, JPEG, WebP, or GIF.") from error
    return name, data, IMAGE_TYPES[image_format]


def image_details(row):
    return {
        "id": str(row["id"]),
        "filename": row["filename"],
        "mime_type": row["mime_type"],
        "file_size": row["file_size"],
        "uploaded_at": row["uploaded_at"].isoformat(),
        "url": f"{image_origin()}/media/images/{row['id']}",
    }


def image_in_use(db, image_id):
    path = f"/media/images/{image_id}"
    return db.execute("""
        SELECT EXISTS (SELECT FROM templates WHERE strpos(html,%s) > 0)
          OR EXISTS (SELECT FROM campaigns WHERE strpos(email_html,%s) > 0)
          OR EXISTS (SELECT FROM sequence_steps WHERE strpos(email_html,%s) > 0)
          OR EXISTS (SELECT FROM email_history WHERE strpos(html,%s) > 0) AS used
        """, (path, path, path, path)).fetchone()["used"]
