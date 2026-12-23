import smtplib
from unittest import mock

from django.core import mail
from django.test import TestCase, override_settings

from talent.enquiry import submit_enquiry
from talent.find import find_experts
from talent.models import Enquiry
from talent.pool import clear_cache

from .helpers import ve_settings

BRIEF = "Python developer for a FastAPI backend, <b>UK hours</b>, full time from next month."


@override_settings(VE=ve_settings(EMAIL={"ENABLED": True, "TO": ["sales@ve.test"], "FROM": "bot@ve.test"}))
class EnquiryEmailTests(TestCase):
    def setUp(self):
        clear_cache()

    def test_sends_each_enquiry_to_ves_team_with_the_buyer_as_reply_to(self):
        picked = [m["profile_id"] for m in find_experts({"request": "python developer"})["matches"][:2]]
        r = submit_enquiry({"name": "Dana Buyer", "work_email": "dana@acme.test", "company": "Acme", "country": "UK", "role_brief": BRIEF, "profile_ids": picked, "consent_to_contact": True}, ip="203.0.113.9", source="claude")
        self.assertTrue(r["ok"])
        self.assertIs(r["test_mode"], False)
        self.assertIn("Sent to Virtual Employee", r["message"])

        self.assertEqual(len(mail.outbox), 1)
        m = mail.outbox[0]
        self.assertEqual(m.to, ["sales@ve.test"])
        self.assertEqual(m.from_email, "VE hiring enquiries <bot@ve.test>")
        self.assertEqual(m.reply_to, ["Dana Buyer <dana@acme.test>"])
        self.assertTrue(m.subject.startswith(f"Hiring enquiry {r['reference']}: Python developer"))
        self.assertIn("Came from: Claude", m.body)
        for pid in picked:
            self.assertIn(pid, m.body)
        html = m.alternatives[0][0]
        self.assertIn("&lt;b&gt;UK hours&lt;/b&gt;", html, "the buyer's text is escaped")
        self.assertIs(Enquiry.objects.get(reference=r["reference"]).emailed, True)

    def test_a_refused_email_still_saves_the_enquiry_and_says_so(self):
        with mock.patch("django.core.mail.EmailMultiAlternatives.send", side_effect=smtplib.SMTPAuthenticationError(535, b"Authentication unsuccessful")):
            r = submit_enquiry({"name": "Eve", "work_email": "eve@acme.test", "role_brief": BRIEF + " Second.", "consent_to_contact": True}, ip="203.0.113.9", source="chatgpt")
        self.assertTrue(r["ok"])
        self.assertIs(r["test_mode"], True)
        self.assertIn("did not go through", r["message"])
        self.assertIs(Enquiry.objects.get(reference=r["reference"]).emailed, False)
