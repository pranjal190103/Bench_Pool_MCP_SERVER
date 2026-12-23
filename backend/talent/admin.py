"""Read-only admin pages: sales can read enquiries; staff can check profiles, the audit log and sync status."""

from django.contrib import admin

from .models import AuditEvent, Enquiry, Expert, SyncState


class ReadOnly(admin.ModelAdmin):
    def has_add_permission(self, request):
        return False

    def has_change_permission(self, request, obj=None):
        return False


@admin.register(Enquiry)
class EnquiryAdmin(ReadOnly):
    list_display = ("reference", "received_at", "name", "work_email", "company", "source", "emailed")
    list_filter = ("source", "emailed")
    search_fields = ("reference", "name", "work_email", "company")
    exclude = ("fingerprint",)


@admin.register(Expert)
class ExpertAdmin(ReadOnly):
    list_display = ("public_id", "role_title", "name", "employee_id", "availability", "published", "updated_at")
    list_filter = ("published", "availability")
    search_fields = ("public_id", "role_title", "name", "employee_id", "source_id")


@admin.register(AuditEvent)
class AuditEventAdmin(ReadOnly):
    list_display = ("ts", "tool", "source", "ok", "ms", "error_code", "reference")
    list_filter = ("tool", "source", "ok")


@admin.register(SyncState)
class SyncStateAdmin(ReadOnly):
    list_display = ("key", "last_attempt", "last_success", "last_result")
