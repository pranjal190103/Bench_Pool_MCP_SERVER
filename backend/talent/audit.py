"""Tool-call log. It records what happened, never what was said: no brief text, names or raw email addresses."""

import hashlib
import logging

from . import conf
from .models import AuditEvent

log = logging.getLogger("talent")


def hash_email(email: str) -> str:
    return hashlib.sha256(email.strip().lower().encode("utf-8")).hexdigest()[:16]


def audit(tool: str, source: str, ok: bool, ms: int, error_code: str | None = None, reference: str | None = None, email_hash: str | None = None) -> None:
    if not conf.ve()["AUDIT_LOG"]:
        return
    try:
        AuditEvent.objects.create(tool=tool, source=source, ok=ok, ms=ms, error_code=error_code, reference=reference, email_hash=email_hash)
    except Exception:
        log.exception("audit log write failed")
