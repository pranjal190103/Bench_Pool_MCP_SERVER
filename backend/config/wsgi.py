import os

from django.core.wsgi import get_wsgi_application

os.environ.setdefault("DJANGO_SETTINGS_MODULE", "config.settings")
application = get_wsgi_application()

# Bring the database up to date before the first request (see talent/startup.py).
from talent.startup import apply_pending_migrations  # noqa: E402  (needs Django set up first)

apply_pending_migrations()
