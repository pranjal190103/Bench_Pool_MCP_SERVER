from django.db import models


class Expert(models.Model):
    """
    One profile a buyer can be shown. Only published rows are ever read by the tools.

    source_id links the profile to VE's own records ("bp:57" for Bench Pool profile 57, or a CSV ID).
    It is saved with an enquiry for sales and never returned to the assistant. public_id is the random
    code buyers see; it survives re-imports.
    """

    source_id = models.CharField(max_length=200, unique=True)
    public_id = models.CharField(max_length=40, unique=True)
    role_title = models.CharField(max_length=200)
    role_id = models.CharField(max_length=80, null=True, blank=True)
    other_titles = models.JSONField(default=list, blank=True)
    headline = models.CharField(max_length=300)
    years_experience = models.FloatField(null=True, blank=True)
    skills = models.JSONField(default=list)
    industries = models.JSONField(default=list, blank=True)
    timezones = models.JSONField(default=list, blank=True)
    # Bench Pool shift in India time as shown on the card, e.g. "12:00–21:00 IST". Empty for CSV profiles.
    shift = models.CharField(max_length=40, null=True, blank=True)
    availability = models.CharField(max_length=20, null=True, blank=True)
    highlights = models.JSONField(default=list, blank=True)
    # Bench Pool only, shown on the card as VE asked.
    name = models.CharField(max_length=120, null=True, blank=True)
    email = models.CharField(max_length=254, null=True, blank=True)
    employee_id = models.CharField(max_length=20, null=True, blank=True)
    photo_url = models.CharField(max_length=500, null=True, blank=True)
    published = models.BooleanField(default=False, db_index=True)
    updated_at = models.DateTimeField()

    class Meta:
        ordering = ["public_id"]

    def __str__(self):
        return f"{self.public_id} {self.role_title}"


class Enquiry(models.Model):
    """A buyer's request for résumés or an interview, sent through submit_hiring_enquiry."""

    reference = models.CharField(max_length=20, unique=True)
    received_at = models.DateTimeField(db_index=True)
    source = models.CharField(max_length=20)
    name = models.CharField(max_length=100)
    work_email = models.CharField(max_length=254)
    company = models.CharField(max_length=150, null=True, blank=True)
    country = models.CharField(max_length=80, null=True, blank=True)
    role_brief = models.TextField()
    # [{profile_id, source_id, role_title}]: source_id lets sales find the person.
    profiles_requested = models.JSONField(default=list, blank=True)
    consent_to_contact = models.BooleanField(default=True)
    # True: emailed to sales. False: the email failed. None: email is not configured.
    emailed = models.BooleanField(null=True)
    # Same email and brief within 24 hours returns the first reference.
    fingerprint = models.CharField(max_length=64, db_index=True)

    class Meta:
        ordering = ["-received_at"]
        verbose_name_plural = "enquiries"

    def __str__(self):
        return f"{self.reference} {self.name}"


class AuditEvent(models.Model):
    """One line per tool call. Records what happened, never what was said: no names, emails or brief text."""

    ts = models.DateTimeField(auto_now_add=True, db_index=True)
    tool = models.CharField(max_length=60)
    source = models.CharField(max_length=20)
    ok = models.BooleanField()
    ms = models.PositiveIntegerField()
    error_code = models.CharField(max_length=60, null=True, blank=True)
    reference = models.CharField(max_length=20, null=True, blank=True)
    email_hash = models.CharField(max_length=16, null=True, blank=True)

    class Meta:
        ordering = ["-ts"]


class SyncState(models.Model):
    """When each data source was last refreshed. Also stops two workers refreshing at the same time."""

    key = models.CharField(max_length=40, primary_key=True)
    last_attempt = models.DateTimeField(null=True, blank=True)
    last_success = models.DateTimeField(null=True, blank=True)
    last_result = models.TextField(blank=True, default="")
