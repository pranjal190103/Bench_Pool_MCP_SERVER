"""submit_hiring_enquiry: checks the enquiry, emails it to VE's team and saves it."""

import hashlib
import logging
import re
import secrets
from datetime import timedelta

from django.utils import timezone

from . import conf
from .guards import find_sensitive
from .mailer import email_enabled, send_enquiry_mail
from .models import Enquiry
from .pool import get_pool, resolve_profiles
from .ratelimit import RateLimiter

log = logging.getLogger("talent")

DISPOSABLE = {"mailinator.com", "guerrillamail.com", "10minutemail.com", "tempmail.com", "temp-mail.org", "yopmail.com", "trashmail.com", "sharklasers.com", "getnada.com", "dispostable.com"}
PERSONAL = {"gmail.com", "googlemail.com", "yahoo.com", "hotmail.com", "outlook.com", "live.com", "icloud.com", "aol.com", "proton.me", "protonmail.com", "gmx.com", "rediffmail.com"}
DUPLICATE_WINDOW = timedelta(hours=24)


def _fingerprint(email: str, brief: str) -> str:
    norm_brief = re.sub(r"[^a-z0-9]+", " ", brief.lower()).strip()
    return hashlib.sha256((email.strip().lower() + "\n" + norm_brief).encode("utf-8")).hexdigest()


def _fail(code: str, message: str) -> dict:
    return {"ok": False, "error_code": code, "message": message}


def submit_enquiry(a: dict, ip: str, source: str) -> dict:
    if a.get("consent_to_contact") is not True:
        return _fail("consent_required", "Not sent. The user must agree to be contacted by Virtual Employee before the enquiry can be sent.")

    email = a["work_email"].strip().lower()
    domain = email.split("@")[1] if "@" in email else ""
    if domain in DISPOSABLE:
        return _fail("email_rejected", "Not sent. Disposable email addresses are not accepted. Ask the user for their work email.")

    brief = a["role_brief"].strip()
    if len(brief) < 30:
        return _fail("brief_too_short", "Not sent. The role brief is too short for VE to act on. Include the role, the skills and what the person will do.")
    if len(re.findall(r"https?://", brief, re.I)) > 3:
        return _fail("looks_like_spam", "Not sent. The brief contains too many links. Keep it to a description of the role.")

    sensitive = find_sensitive(a["name"], a.get("company"), brief)
    if sensitive:
        return _fail("sensitive_data", f"Not sent. Remove this from the enquiry and try again: {' '.join(s['message'] for s in sensitive)}")

    asked = sorted(dict.fromkeys(a.get("profile_ids") or []))
    profiles = resolve_profiles(asked) if asked else []
    if len(profiles) != len(asked):
        unknown = [i for i in asked if not any(p["profile_id"] == i for p in profiles)]
        return _fail("unknown_profile", f"Not sent. These profile codes are not available: {', '.join(unknown)}. Use profile_id values from find_experts.")

    # A repeat send of the same brief returns the first reference instead of creating a second lead.
    fp = _fingerprint(email, f"{brief} {' '.join(asked)}")
    prior = Enquiry.objects.filter(fingerprint=fp, received_at__gte=timezone.now() - DUPLICATE_WINDOW).order_by("received_at").first()
    if prior:
        return {
            "ok": True,
            "reference": prior.reference,
            "duplicate": True,
            "test_mode": not email_enabled(),
            "warnings": [],
            "message": f"This enquiry was already sent (reference {prior.reference}). It was not sent again.",
            "next_steps": ["Tell the user their earlier enquiry is already with VE."],
        }

    lim = conf.limits()
    if not RateLimiter("enq-ip", lim["ENQUIRIES_PER_HOUR_PER_IP"], 3600).hit(ip) or not RateLimiter("enq-email", lim["ENQUIRIES_PER_DAY_PER_EMAIL"], 86400).hit(email):
        return _fail("rate_limited", "Not sent. Too many enquiries from this user recently. Ask them to try again later or contact VE directly.")

    reference = "VE-ENQ-" + secrets.token_hex(4).upper()
    titles = {p.id: p.role_title for p in get_pool().profiles}
    record = {
        "reference": reference,
        "received_at": timezone.now(),
        "source": source,
        "name": a["name"].strip(),
        "work_email": email,
        "company": (a.get("company") or "").strip() or None,
        "country": (a.get("country") or "").strip() or None,
        "role_brief": brief,
        # source_id is VE's own record ID, so sales can find the person. It is never returned to the assistant.
        "profiles_requested": [{**p, "role_title": titles.get(p["profile_id"])} for p in profiles],
        "consent_to_contact": True,
    }
    # Emailed first, then saved with the outcome, so the record also shows any email that did not go.
    emailed = None
    if email_enabled():
        try:
            send_enquiry_mail(record)
            emailed = True
        except Exception as err:  # the mail server refused or could not be reached
            emailed = False
            log.error("Enquiry %s was saved but the email failed: %s", reference, err)
    Enquiry.objects.create(**record, emailed=emailed, fingerprint=fp)

    warnings = ["This is a personal email address. VE's team may ask for a work email."] if domain in PERSONAL else []
    if emailed:
        message = f"Sent to Virtual Employee with reference {reference}."
    elif emailed is False:
        message = f"Recorded with reference {reference}, but the email to VE's team did not go through. VE has the record and will follow up; the user can also quote the reference when contacting VE."
    else:
        message = f"TEST MODE: the enquiry was recorded with reference {reference} but has not been sent to VE's sales team."
    return {
        "ok": True,
        "reference": reference,
        "duplicate": False,
        "test_mode": emailed is not True,
        "warnings": warnings,
        "message": message,
        "next_steps": [
            "Give the user the reference.",
            "Explain that a VE account manager will reply by email to confirm the brief and share screened résumés.",
        ],
    }
