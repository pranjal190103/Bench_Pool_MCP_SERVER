"""
Brings the database up to date when the web server starts.

Then an update needs only "git pull" and a restart, which is all some servers let the deploy account do.
A file lock in DATA_DIR stops two worker processes migrating at once. Turn off with AUTO_MIGRATE=false.
"""

import logging
from contextlib import contextmanager

from django.conf import settings
from django.core.management import call_command
from django.db import connection
from django.db.migrations.executor import MigrationExecutor

from . import conf

log = logging.getLogger("talent")


@contextmanager
def _lock():
    try:
        import fcntl
    except ImportError:  # Windows: a single development server, nothing to race with
        fcntl = None
    with open(settings.DATA_DIR / ".migrate.lock", "a") as f:
        if fcntl:
            fcntl.flock(f, fcntl.LOCK_EX)
        try:
            yield
        finally:
            if fcntl:
                fcntl.flock(f, fcntl.LOCK_UN)


def pending_migrations() -> list[str]:
    executor = MigrationExecutor(connection)
    return [f"{m.app_label}.{m.name}" for m, _ in executor.migration_plan(executor.loader.graph.leaf_nodes())]


def apply_pending_migrations() -> list[str]:
    """Applies what's pending and returns its names. Logs a failure instead of stopping the server."""
    if not conf.ve().get("AUTO_MIGRATE", True):
        return []
    try:
        with _lock():
            todo = pending_migrations()  # checked again inside the lock: another worker may have just done it
            if not todo:
                return []
            log.warning("Applying database updates: %s", ", ".join(todo))
            call_command("migrate", interactive=False, verbosity=0)
            # Rows saved before the update lack any new fields: refresh from the Bench Pool on the next request.
            from .models import SyncState

            SyncState.objects.filter(key="bench").update(last_attempt=None)
            log.warning("Database updated")
            return todo
    except Exception:
        log.exception("Database update on start failed. Run: python manage.py migrate")
        return []
