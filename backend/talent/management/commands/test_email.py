"""Sends one sample enquiry email with the settings in .env:  python manage.py test_email"""

import re

from django.conf import settings
from django.core.management.base import BaseCommand, CommandError
from django.utils import timezone

from talent import conf
from talent.mailer import send_enquiry_mail


class Command(BaseCommand):
    help = "Send one test enquiry email using the SMTP settings in .env."

    def handle(self, *args, **opts):
        e = conf.email()
        if not e["ENABLED"]:
            missing = [n for n, v in [("ENQUIRY_EMAIL_TO", e["TO"]), ("SMTP_HOST", settings.EMAIL_HOST), ("SMTP_USER", settings.EMAIL_HOST_USER), ("SMTP_PASS", settings.EMAIL_HOST_PASSWORD)] if not v]
            raise CommandError(f"Email is off. Fill in {', '.join(missing)} in the .env file and save it.")
        try:
            send_enquiry_mail(
                {
                    "reference": "VE-ENQ-TEST0000",
                    "received_at": timezone.now(),
                    "source": "preview",
                    "name": "Test Buyer",
                    "work_email": e["FROM"],
                    "company": "Test only",
                    "country": None,
                    "role_brief": "This is a test email from the VE connector. No buyer sent it.",
                    "profiles_requested": [],
                }
            )
        except Exception as err:
            msg = str(err)
            hint = ""
            if re.search(r"5\.7\.139|SmtpClientAuthentication is disabled", msg, re.I):
                hint = "\nMicrosoft 365 has SMTP sign-in turned off for this mailbox. IT can turn on 'Authenticated SMTP' for it in the Microsoft 365 admin centre."
            elif re.search(r"535|5\.7\.3|Authentication unsuccessful", msg, re.I):
                hint = "\nWrong email or password. If the account uses multi-factor sign-in, an app password may be needed."
            raise CommandError(f"The mail server refused it: {msg}{hint}") from None
        self.stdout.write(f"Sent a test email from {e['FROM']} to {', '.join(e['TO'])} through {settings.EMAIL_HOST}:{settings.EMAIL_PORT}. Check the inbox and the junk folder.")
