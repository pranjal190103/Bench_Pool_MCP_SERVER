from unittest import mock

from django.core.management import call_command
from django.db import connection
from django.test import TransactionTestCase, override_settings

from talent.models import SyncState
from talent.startup import apply_pending_migrations, pending_migrations

from .helpers import ve_settings


@override_settings(VE=ve_settings())
class StartupMigrationTests(TransactionTestCase):
    def columns(self):
        with connection.cursor() as c:
            return {col.name for col in connection.introspection.get_table_description(c, "talent_expert")}

    def test_nothing_to_do_on_an_up_to_date_database(self):
        self.assertEqual(pending_migrations(), [])
        self.assertEqual(apply_pending_migrations(), [])

    def test_applies_a_missing_update_and_asks_for_a_fresh_bench_copy(self):
        call_command("migrate", "talent", "0002", verbosity=0)  # the server before the shift column
        self.assertNotIn("shift", self.columns())
        SyncState.objects.create(key="bench", last_attempt="2026-12-30T10:00:00Z", last_success="2026-12-30T10:00:00Z")

        with self.assertLogs("talent", "WARNING"):
            self.assertEqual(apply_pending_migrations(), ["talent.0003_expert_shift"])

        self.assertIn("shift", self.columns())
        self.assertIsNone(SyncState.objects.get(key="bench").last_attempt, "next request refreshes from the Bench Pool")
        self.assertEqual(pending_migrations(), [])

    def test_can_be_turned_off(self):
        call_command("migrate", "talent", "0002", verbosity=0)
        with override_settings(VE=ve_settings(AUTO_MIGRATE=False)):
            self.assertEqual(apply_pending_migrations(), [])
        self.assertNotIn("shift", self.columns())
        call_command("migrate", verbosity=0)

    def test_a_failure_is_logged_and_the_server_still_starts(self):
        with mock.patch("talent.startup.pending_migrations", return_value=["talent.9999_x"]), \
             mock.patch("talent.startup.call_command", side_effect=RuntimeError("disk full")), \
             self.assertLogs("talent", "ERROR") as logs:
            self.assertEqual(apply_pending_migrations(), [])
        self.assertIn("python manage.py migrate", "\n".join(logs.output))
