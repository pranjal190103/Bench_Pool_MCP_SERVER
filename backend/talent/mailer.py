"""
Emails each accepted enquiry to VE's team over SMTP (Microsoft 365: smtp.office365.com, port 587).
The buyer's address is the Reply-To, so answering the email answers the buyer.
"""

import html
import re
from datetime import datetime
from email.utils import format_datetime, formataddr

from django.core.mail import EmailMultiAlternatives

from . import conf

_PLATFORM = {"claude": "Claude", "chatgpt": "ChatGPT", "gemini": "Gemini", "preview": "Preview page"}


def email_enabled() -> bool:
    return bool(conf.email()["ENABLED"])


def _one_line(s: str, limit: int) -> str:
    return re.sub(r"\s+", " ", s).strip()[:limit]


def compose_enquiry_mail(m: dict) -> dict:
    received = m["received_at"]
    if isinstance(received, str):
        received = datetime.fromisoformat(received.replace("Z", "+00:00"))
    rows = [
        ("Reference", m["reference"]),
        ("Name", m["name"]),
        ("Email", m["work_email"]),
        ("Company", m.get("company") or "Not given"),
        ("Country", m.get("country") or "Not given"),
        ("Came from", _PLATFORM.get(m["source"], m["source"])),
        ("Received", format_datetime(received, usegmt=True)),
    ]
    people = [
        f"{p['profile_id']}{', ' + p['role_title'] if p.get('role_title') else ''} (record {p['source_id']})"
        for p in m.get("profiles_requested") or []
    ]
    text = "\n".join(
        [
            f"New hiring enquiry from {m['name']}. Reply to this email to answer them.",
            "",
            *(f"{k}: {v}" for k, v in rows),
            "",
            "What they need:",
            m["role_brief"],
            "",
            ("Profiles they asked about:\n" + "\n".join(f"- {p}" for p in people)) if people else "No profiles were shortlisted.",
            "",
            "The buyer agreed to be contacted by Virtual Employee.",
        ]
    )
    esc = html.escape
    table = "".join(f'<tr><td style="color:#59636e">{esc(k)}</td><td>{esc(str(v))}</td></tr>' for k, v in rows)
    listed = f'<ul style="margin:0">{"".join(f"<li>{esc(p)}</li>" for p in people)}</ul>' if people else '<p style="margin:0">None shortlisted.</p>'
    body = (
        '<div style="font-family:Segoe UI,Arial,sans-serif;font-size:14px;color:#1f2328;max-width:640px">\n'
        f"<p>New hiring enquiry from <b>{esc(m['name'])}</b>. Reply to this email to answer them.</p>\n"
        f'<table cellpadding="6" style="border-collapse:collapse">{table}</table>\n'
        '<h3 style="font-size:15px;margin:18px 0 6px">What they need</h3>\n'
        f'<p style="white-space:pre-wrap;margin:0">{esc(m["role_brief"])}</p>\n'
        '<h3 style="font-size:15px;margin:18px 0 6px">Profiles they asked about</h3>\n'
        f"{listed}\n"
        '<p style="color:#59636e;margin-top:18px">The buyer agreed to be contacted by Virtual Employee.</p></div>'
    )
    return {"subject": _one_line(f"Hiring enquiry {m['reference']}: {m['role_brief']}", 120), "text": text, "html": body}


def send_enquiry_mail(m: dict) -> None:
    """Sends the enquiry. Raises with the mail server's reason if it refuses."""
    e = conf.email()
    mail = compose_enquiry_mail(m)
    msg = EmailMultiAlternatives(
        subject=mail["subject"],
        body=mail["text"],
        from_email=formataddr(("VE hiring enquiries", e["FROM"])),
        to=e["TO"],
        reply_to=[formataddr((_one_line(m["name"], 100), m["work_email"]))],
    )
    msg.attach_alternative(mail["html"], "text/html")
    msg.send(fail_silently=False)
