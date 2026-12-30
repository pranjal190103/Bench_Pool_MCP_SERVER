import json
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer
from urllib.parse import parse_qs, urlsplit

from django.test import TestCase, override_settings

from talent.bench import BenchError, fetch_bench, map_bench, photo_of, shift_label, shift_regions
from talent.find import find_experts
from talent.pool import clear_cache, get_pool, import_profiles, resolve_profiles

from .helpers import ve_settings


def rec(pid: int, roles: dict, **over) -> dict:
    r = {
        "profile_id": pid,
        "name": f"Asha Verma{pid}",
        "manager_name": "Ravi Kapoor",
        "skill_category_name": "Software Engineering",
        "job_profile": "Backend developer with strong PHP and Laravel experience. Builds secure APIs. Enjoys clean code.",
        "total_experience_years": "6.0",
        "shift_from": "12:00:00",
        "shift_to": "21:00:00",
        "availability_status": "Bench",
        "bench_hours": 176,
        "skills_json": {"Software Engineering": {title: {"Group": skills} for title, skills in roles.items()}},
    }
    r.update(over)
    return r


@override_settings(VE=ve_settings())
class BenchPoolTests(TestCase):
    def setUp(self):
        clear_cache()

    def test_turns_shift_hours_in_india_time_into_client_regions(self):
        self.assertEqual(shift_regions("12:00:00", "21:00:00"), ["UK"])
        self.assertEqual(shift_regions("19:30:00", "04:30:00"), ["US Eastern", "US Pacific"])
        self.assertEqual(shift_regions("07:00:00", "16:00:00"), ["Australia"])
        self.assertEqual(shift_regions("08:00:00", "17:00:00"), [])
        self.assertEqual(shift_regions(None, "18:00:00"), [])

    def test_shows_the_shift_itself_in_india_time(self):
        self.assertEqual(shift_label("12:00:00", "21:00:00"), "12:00–21:00 IST")
        self.assertEqual(shift_label("8:00", "17:30:00"), "08:00–17:30 IST")
        self.assertEqual(shift_label("19:30:00", "04:30:00"), "19:30–04:30 IST")
        self.assertIsNone(shift_label(None, "18:00:00"))
        self.assertIsNone(shift_label("", ""))
        self.assertIsNone(shift_label("25:00:00", "18:00:00"))

    def test_matches_name_the_shift_whether_or_not_it_overlaps(self):
        m = map_bench([
            rec(20, {"Graphic Designer": ["Photoshop", "Illustrator"]}, shift_from="08:00:00", shift_to="17:00:00"),
            rec(21, {"Graphic Designer": ["Photoshop", "Illustrator"]}, shift_from="19:30:00", shift_to="04:30:00"),
            rec(22, {"Graphic Designer": ["Photoshop", "Illustrator"]}, shift_from=None, shift_to=None),
        ])
        import_profiles(m.profiles, sync=True, source="bench")
        found = {x["shift"]: x for x in find_experts({"request": "graphic designer", "timezone": "US Eastern"})["matches"]}
        self.assertEqual(set(found), {"08:00–17:00 IST", "19:30–04:30 IST", None})
        self.assertIn("Shift 19:30–04:30 IST overlaps US Eastern hours", found["19:30–04:30 IST"]["reasons"])
        self.assertIn("Shift 08:00–17:00 IST overlaps US Eastern hours by less than 4 hours", found["08:00–17:00 IST"]["gaps"])
        self.assertIn("Shift timing not listed; check the US Eastern overlap", found[None]["gaps"])
        self.assertNotRegex(json.dumps(found), r"India daytime|Working hours not listed")

    def test_keeps_the_work_and_who_the_person_is_drops_the_manager(self):
        m = map_bench([
            rec(1, {"Common Tools & Digital Platforms": ["Slack", "Zoom", "Jira", "Trello"], "Backend Developer": ["PHP", "Laravel"], "Full Stack Developer": ["React"]}),
            rec(2, {"Backend Developer": ["PHP"]}, availability_status="Assigned", bench_hours=0),
            rec(3, {"Backend Developer": ["PHP", "Asha Verma3 personal site"]}, bench_hours=88, job_profile="I am Asha, a PHP developer."),
            rec(4, {}, skill_category_name=None),
            rec(5, {"Backend Developer": ["Experience with Oracle NetSuite or Xero for AP ope"]}, job_profile="Reach me at a@b.co"),
        ])
        self.assertEqual(m.counts, {"bench": 4, "assigned": 1, "other": 0})
        self.assertEqual(m.skipped.get("no specialism or category"), 1)
        one, two, three, five = m.profiles
        self.assertEqual(one.role_title, "Backend Developer", "a real job beats a tools list, even a longer one")
        self.assertEqual(one.other_titles, ["Full Stack Developer"])
        self.assertEqual([one.availability, one.published, one.years_experience, one.timezone_overlap, one.shift], ["immediate", True, 6, ["UK"], "12:00–21:00 IST"])
        self.assertEqual(one.highlights[0], "Backend developer with strong PHP and Laravel experience. Builds secure APIs. Enjoys clean code.")
        self.assertEqual([two.availability, two.published], [None, False])
        self.assertEqual([three.availability, three.skills, three.highlights], ["part_time", ["PHP"], []])
        self.assertEqual([five.skills, five.highlights], [["Experience with Oracle NetSuite or Xero for AP"], []])
        self.assertEqual([one.name, one.email], ["Asha Verma1", None])
        self.assertNotRegex(json.dumps([p.__dict__ for p in m.profiles]).lower(), r"ravi|kapoor|a@b\.co")

    def test_keeps_the_employee_id_and_a_photo_from_ves_store_only(self):
        s3 = "https://nmprofiles.s3.amazonaws.com/57/profile-photo/thumbnail/2.jpg"
        p = map_bench([rec(57, {"Mobile App Developer": ["React Native"]}, employee_id=" tk12323 ", image=s3, email=" Asha@VirtualEmployee.com ")]).profiles[0]
        self.assertEqual([p.employee_id, p.photo_url, p.email], ["TK12323", s3, "asha@virtualemployee.com"])
        self.assertIsNone(map_bench([rec(59, {"Backend Developer": ["PHP"]}, email="not an email")]).profiles[0].email)
        self.assertIsNone(photo_of({"profile_id": 1, "image": "https://evil.example/x.jpg"}))
        self.assertIsNone(photo_of({"profile_id": 1, "image": "javascript:alert(1)"}))
        self.assertIsNone(photo_of({"profile_id": 1, "image": "https://nmprofiles.s3.amazonaws.com/1/x.svg"}))
        images = [{"url": "https://nmprofiles.s3.amazonaws.com/1/big.jpg", "thumbnail": "https://nmprofiles.s3.amazonaws.com/1/small.jpg", "primary": 1}]
        self.assertEqual(photo_of({"profile_id": 1, "image": "", "images": images}), "https://nmprofiles.s3.amazonaws.com/1/small.jpg")
        self.assertIsNone(map_bench([rec(58, {"Backend Developer": ["PHP"]}, employee_id="Asha Verma")]).profiles[0].employee_id)

    def test_assigned_people_are_shown_only_when_asked_for(self):
        p = map_bench([rec(2, {"Backend Developer": ["PHP"]}, availability_status="Assigned")], include_assigned=True).profiles[0]
        self.assertEqual([p.published, p.availability], [True, None])

    def test_search_by_any_specialism_and_skills_inside_phrases_exact_job_first(self):
        m = map_bench([
            rec(10, {"Backend Developer": ["PHP", "Laravel"], "AI / ML Developer": ["LLM Fine-tuning"]}),
            rec(11, {"Full Stack Developer": ["Python", "Django", "React"]}),
            rec(12, {"Customer Support & Helpdesk": ["Zendesk", "Live chat"]}, skill_category_name="Virtual Assistants"),
            rec(13, {"Data Entry & Internet Research": ["Excel"]}, skill_category_name="Virtual Assistants"),
            rec(14, {"Bookkeeping & Invoicing Support": ["Xero – cloud-based bookkeeping and reconciliation"]}, skill_category_name="Accounts"),
        ])
        import_profiles(m.profiles, sync=True, source="bench")
        self.assertEqual(get_pool().source, "live")

        def top(q):
            return [f"{x['role_title']} {x['fit']}" for x in find_experts({"request": q})["matches"]]

        self.assertEqual(top("AI engineer"), ["AI / ML Developer good"])
        self.assertEqual(top("I want a Python developer"), ["Full Stack Developer good"])
        self.assertEqual(top("bookkeeper for Xero"), ["Bookkeeping & Invoicing Support strong"])
        self.assertEqual(top("customer support executive")[0], "Customer Support & Helpdesk good")
        self.assertEqual(top("I need a plumber"), [])
        found = find_experts({"request": "AI engineer"})
        self.assertIsNone(found["matches"][0]["employee_id"], "no employee ID in this record")
        pid = found["matches"][0]["profile_id"]
        self.assertEqual(resolve_profiles([pid]), [{"profile_id": pid, "source_id": "bp:10"}])

    def test_a_bench_sync_removes_leavers_and_leaves_csv_rows_alone(self):
        from talent.pool import ImportProfile

        csv_row = ImportProfile(source_id="E-1", role_title="Tally Accountant", role_id=None, headline="Tally", years_experience=4, skills=["Tally"], industries=[], timezone_overlap=[], availability=None, highlights=[], published=True)
        import_profiles([csv_row], source="csv")
        import_profiles(map_bench([rec(1, {"Backend Developer": ["PHP"]}), rec(2, {"Backend Developer": ["PHP"]})]).profiles, sync=True, source="bench")
        out = import_profiles(map_bench([rec(1, {"Backend Developer": ["PHP"]})]).profiles, sync=True, source="bench")
        self.assertEqual(out, {"added": 0, "updated": 1, "unpublished": 1})
        self.assertEqual(sorted(p.role_title for p in get_pool().profiles), ["Backend Developer", "Tally Accountant"])


class _FakeApi(BaseHTTPRequestHandler):
    seen: list[str] = []

    def do_GET(self):
        q = parse_qs(urlsplit(self.path).query)
        offset = int(q["offset"][0])
        _FakeApi.seen.append(f"{self.headers.get('x-api-key')} {offset}")
        if self.headers.get("x-api-key") != "test-key":
            body, status = {"success": False, "error": "Unauthorized: Invalid API Key."}, 401
        else:
            body, status = {"data": [{"profile_id": offset + i} for i in range(500 if offset == 0 else 3)]}, 200
        raw = json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def log_message(self, *args):
        pass


class FetchTests(TestCase):
    def test_reads_every_page_with_the_key_and_reports_refusals(self):
        server = HTTPServer(("127.0.0.1", 0), _FakeApi)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        url = f"http://127.0.0.1:{server.server_address[1]}/api/public-ppc/"
        try:
            _FakeApi.seen = []
            self.assertEqual(len(fetch_bench(url, "test-key")), 503)
            self.assertEqual(_FakeApi.seen, ["test-key 0", "test-key 500"])
            with self.assertRaisesRegex(BenchError, "401: Unauthorized: Invalid API Key"):
                fetch_bench(url, "wrong")
        finally:
            server.shutdown()
