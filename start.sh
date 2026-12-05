#!/bin/sh
set -eu
python -m flask --app app init-db
exec gunicorn --bind "0.0.0.0:${PORT:-8080}" --threads 4 --timeout 90 app:app
