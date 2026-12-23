import json
import tempfile
from io import StringIO
from pathlib import Path

from django.core.management import call_command
from django.test import TestCase, override_settings

from talent.csv_import import parse_csv, read_profiles
from talent.find import find_experts
from talent.models import Expert
from talent.pool import clear_cache, get_pool, import_profiles

from .helpers import ve_settings

HEAD = "Emp ID,Name,Email,Designation,Experience,Skill Set,Notice Period,Shift,Consent"
CSV = "\r\n".join([
    HEAD,
    'E-1,Real Name,real@corp.test,Senior Python Developer,8 years,"Python, Django, AWS",15 days,UK,yes',
    "E-2,Other Name,other@corp.test,Tally Accountant,4,Tally; GST returns,immediate,,Yes",
    "E-3,Third Name,third@corp.test,Python Developer,3,Python,2 months,UK,no",
])


class CsvReadingTests(TestCase):
    def test_quotes_line_breaks_in_cells_and_semicolon_files(self):
        self.assertEqual(parse_csv('\ufeffa;b\r\n"x ""y"";z";"line\nbreak"\r\n'), [{"a": 'x "y";z', "b": "line\nbreak"}])

    def test_maps_familiar_column_names_and_reports_personal_columns(self):
        r = read_profiles(CSV)
        self.assertEqual(len(r.profiles), 3)
        self.assertEqual(r.profiles[0].role_id, "python-developer")
        self.assertEqual(r.profiles[0].availability, "2_weeks")
        self.assertEqual(r.profiles[0].skills, ["Python", "Django", "AWS"])
        self.assertEqual(r.ignored, [{"column": "Name", "personal": True}, {"column": "Email", "personal": True}])

    def test_rejects_rows_with_contact_details_no_skills_or_a_repeated_id(self):
        r = read_profiles("\n".join(["id,title,experience,skills,headline,published", "1,Dev,3,Python,Call me on +91 98765 43210,yes", "2,Dev,3,,x,yes", "3,Dev,3,Go,ok,yes", "3,Dev,3,Go,ok,yes"]))
        self.assertEqual([x["reason"] for x in r.rejected], ["the text contains a phone number", "no skills", "ID 3 appears twice"])
        self.assertEqual(len(r.profiles), 1)

    def test_names_the_columns_that_are_missing(self):
        with self.assertRaisesRegex(ValueError, "years_experience, skills"):
            read_profiles("id,title\n1,Dev")


@override_settings(VE=ve_settings())
class ProfileTableTests(TestCase):
    def setUp(self):
        clear_cache()

    def test_starts_with_samples_then_serves_only_published_real_profiles(self):
        self.assertEqual(get_pool().source, "sample")
        import_profiles(read_profiles(CSV).profiles)
        pool = get_pool()
        self.assertEqual(pool.source, "live")
        self.assertEqual(len(pool.profiles), 2, "the person without consent is not served")
        r = find_experts({"request": "I want a Python developer"})
        self.assertIs(r["sample_data"], False)
        self.assertEqual(len(r["matches"]), 1)
        self.assertRegex(r["matches"][0]["profile_id"], r"^VE-[0-9A-F]{8}$")
        self.assertEqual(find_experts({"request": "tally accountant"})["matches"][0]["role_title"], "Tally Accountant")

    def test_no_name_email_or_employee_id_from_a_csv_reaches_results_or_the_table(self):
        import_profiles(read_profiles(CSV).profiles)
        out = json.dumps(find_experts({"request": "python developer"}))
        # \b: a random code such as VE-1D0796A8 must not count as the CSV ID E-1.
        self.assertNotRegex(out, r"Real Name|corp\.test|\bE-1\b")
        self.assertNotIn("Real Name", json.dumps(list(Expert.objects.values()), default=str))

    def test_codes_survive_a_reimport_and_sync_hides_people_who_left(self):
        import_profiles(read_profiles(CSV).profiles)
        code = find_experts({"request": "python developer"})["matches"][0]["profile_id"]
        again = import_profiles(read_profiles(CSV.split("\r\nE-2")[0] + "\r\nE-3" + CSV.split("\r\nE-3")[1]).profiles, sync=True)
        self.assertEqual(again["unpublished"], 1)
        self.assertEqual(find_experts({"request": "python developer"})["matches"][0]["profile_id"], code)
        self.assertEqual(find_experts({"request": "tally accountant"})["matches"], [])

    def test_the_import_command_is_seen_by_the_running_app(self):
        import_profiles(read_profiles(CSV).profiles)
        before = len(get_pool().profiles)
        with tempfile.TemporaryDirectory() as d:
            f = Path(d) / "more.csv"
            f.write_text("id,title,experience,skills,published\nE-9,Golang Developer,5,Go; Kubernetes,yes\n", encoding="utf-8")
            out = StringIO()
            call_command("import_experts", str(f), stdout=out)
        self.assertIn("1 added", out.getvalue())
        self.assertEqual(len(get_pool().profiles), before + 1)
        self.assertEqual(find_experts({"request": "Go developer"})["matches"][0]["role_title"], "Golang Developer")

    def test_check_changes_nothing(self):
        with tempfile.TemporaryDirectory() as d:
            f = Path(d) / "x.csv"
            f.write_text(CSV, encoding="utf-8")
            out = StringIO()
            call_command("import_experts", str(f), "check", stdout=out)
        self.assertIn("Check only", out.getvalue())
        self.assertEqual(Expert.objects.count(), 0)
