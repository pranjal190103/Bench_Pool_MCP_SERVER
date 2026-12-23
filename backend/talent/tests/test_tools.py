import json
import re

from talent.models import AuditEvent, Enquiry

from .helpers import McpTestCase


class ToolListTests(McpTestCase):
    def test_six_tools_with_the_guides_annotations(self):
        tools = self.rpc("tools/list")["result"]["tools"]
        self.assertEqual(sorted(t["name"] for t in tools), ["build_role_brief", "find_experts", "get_hiring_process", "get_role_details", "search_roles", "submit_hiring_enquiry"])
        for t in tools:
            self.assertTrue(t["title"])
            self.assertIs(t["annotations"]["openWorldHint"], False)
            write = t["name"] == "submit_hiring_enquiry"
            self.assertIs(t["annotations"]["readOnlyHint"], not write, t["name"])
            self.assertIs(t["annotations"]["destructiveHint"], write, t["name"])
        submit = next(t for t in tools if t["name"] == "submit_hiring_enquiry")
        self.assertEqual(sorted(submit["inputSchema"]["required"]), ["consent_to_contact", "name", "role_brief", "work_email"])

    def test_role_lists_come_from_the_catalogue(self):
        tools = {t["name"]: t for t in self.rpc("tools/list")["result"]["tools"]}
        self.assertIn("accountant", tools["find_experts"]["inputSchema"]["properties"]["role_id"]["enum"])
        self.assertEqual(tools["build_role_brief"]["inputSchema"]["properties"]["engagement_model"]["enum"], ["full_time", "part_time", "project"])


class CardTests(McpTestCase):
    def test_brief_match_and_enquiry_tools_point_at_the_card(self):
        tools = self.rpc("tools/list")["result"]["tools"]
        with_ui = sorted(t["name"] for t in tools if t.get("_meta", {}).get("ui", {}).get("resourceUri") == "ui://virtual-employee/studio.html")
        self.assertEqual(with_ui, ["build_role_brief", "find_experts", "submit_hiring_enquiry"])
        for t in tools:
            if t["name"] in with_ui:
                self.assertEqual(t["_meta"]["ui/resourceUri"], "ui://virtual-employee/studio.html")

    def test_the_card_is_served_as_an_mcp_app(self):
        resources = self.rpc("resources/list")["result"]["resources"]
        self.assertEqual(resources[0]["uri"], "ui://virtual-employee/studio.html")
        c = self.rpc("resources/read", {"uri": "ui://virtual-employee/studio.html"})["result"]["contents"][0]
        self.assertEqual(c["mimeType"], "text/html;profile=mcp-app")
        self.assertRegex(c["text"], re.compile(r"<html|<!doctype", re.I))
        self.assertEqual(c["_meta"]["ui"]["csp"]["resourceDomains"], ["https://nmprofiles.s3.amazonaws.com"], "the card may load profile photos")

    def test_an_unknown_resource_is_an_error(self):
        err = self.rpc("resources/read", {"uri": "ui://nope"})["error"]
        self.assertEqual(err["code"], -32602)


class SearchRolesTests(McpTestCase):
    def test_maps_plain_english_needs_to_the_right_role(self):
        cases = [
            ("someone to look after our Xero books and do bank recs", "accountant"),
            ("React and Node developer for our SaaS", "full-stack-web-developer"),
            ("help with claims denials for our clinic", "medical-billing-specialist"),
            ("an assistant to manage my inbox and calendar", "virtual-assistant"),
            ("we need Google Ads and SEO help", "digital-marketing-specialist"),
            ("Flutter app for iOS and Android", "mobile-app-developer"),
        ]
        for query, expected in cases:
            _, data = self.call("search_roles", {"query": query})
            self.assertEqual(data["results"][0]["role_id"], expected, query)

    def test_says_so_when_ve_has_no_matching_role(self):
        _, data = self.call("search_roles", {"query": "plumber to fix a leaking pipe"})
        self.assertEqual(data["results"], [])
        self.assertIn("No role", data["message"])


class RoleAndProcessTests(McpTestCase):
    def test_role_details_without_internal_aliases(self):
        _, data = self.call("get_role_details", {"role_id": "qa-engineer"})
        self.assertEqual(data["title"], "QA and test engineer")
        self.assertTrue(data["typical_tasks"])
        self.assertNotIn("aliases", data)

    def test_rejects_an_unknown_role_id(self):
        is_error, _ = self.call("get_role_details", {"role_id": "astronaut"})
        self.assertTrue(is_error)

    def test_hiring_process_never_mentions_prices(self):
        _, data = self.call("get_hiring_process", {})
        self.assertGreaterEqual(len(data["steps"]), 4)
        self.assertNotRegex(json.dumps(data, ensure_ascii=False).lower(), r"\$|£|€|per hour|free trial|discount")


class BriefTests(McpTestCase):
    def test_structures_a_vague_need_and_asks_about_the_gaps(self):
        _, data = self.call("build_role_brief", {"need": "I need someone to help with our books, we use Xero and are a UK retailer"})
        b = data["brief"]
        self.assertEqual(b["role_id"], "accountant")
        self.assertIn("Xero", b["must_have_skills"])
        self.assertEqual(b["timezone"], "UK")
        self.assertEqual(b["field_origin"]["must_have_skills"], "inferred")
        self.assertTrue(any(re.search("experience", q, re.I) for q in data["open_questions"]))
        self.assertTrue(any(re.search("full-time", q, re.I) for q in data["open_questions"]))
        self.assertLessEqual(len(data["brief_text"]), 2000)
        self.assertRegex(data["brief_text"], r"^Role: .+\nNeed: ")

    def test_respects_what_the_user_provided(self):
        _, data = self.call("build_role_brief", {"need": "Senior React developer for 8 years, full-time, US Eastern hours", "must_have_skills": ["reactjs", "TypeScript", "GraphQL"], "start_date": "February 2027"})
        b = data["brief"]
        self.assertEqual(b["must_have_skills"], ["React", "TypeScript", "GraphQL"])
        self.assertEqual(b["seniority"]["level"], "senior")
        self.assertEqual(b["engagement_model"]["id"], "full_time")
        self.assertEqual(b["timezone"], "US Eastern")
        self.assertEqual(b["job_title"], "Senior full-stack web developer")
        self.assertFalse(any(re.search("start", q, re.I) for q in data["open_questions"]))

    def test_warns_about_patient_data(self):
        _, data = self.call("build_role_brief", {"need": "Medical billing help. Example claim: patient name: Jane Roe, DOB 01/02/1980"})
        self.assertEqual(data["sensitive_data"][0]["category"], "patient_information")
        self.assertTrue(data["warnings"])

    def test_keeps_the_brief_under_the_enquiry_limit(self):
        _, data = self.call("build_role_brief", {"need": "Python automation work. " * 80, "responsibilities": ["x" * 190] * 10})
        self.assertLessEqual(len(data["brief_text"]), 2000)

    def test_a_brief_works_for_a_job_outside_the_catalogue(self):
        _, data = self.call("build_role_brief", {"need": "We need a Java developer for our insurance product"})
        self.assertEqual(data["brief"]["job_title"], "Java developer")
        self.assertEqual(data["brief"]["must_have_skills"], ["Java"])


class FindExpertsTests(McpTestCase):
    def top(self, request: str) -> str | None:
        _, data = self.call("find_experts", {"request": request})
        return data["matches"][0]["role_title"] if data["matches"] else None

    def test_one_plain_sentence_returns_the_right_people_first(self):
        cases = [
            ("i want python developer", "Python developer"),
            ("Looking for Python developers", "Python developer"),
            ("java programmer", "Java developer"),
            ("wordpress", "WordPress developer"),
            ("someone to manage my Xero books", "Accountant and bookkeeper"),
            ("I need an accountant", "Accountant and bookkeeper"),
            ("medical biller for my clinic", "Medical billing specialist"),
            ("AI engineer", "Machine learning engineer"),
            ("amazon store manager", "E-commerce manager"),
            ("AutoCAD draftsman", "CAD technician"),
            ("data entry", "Data entry operator"),
            ("React Native developer", "Mobile app developer"),
            ("paralegal for conveyancing", "Paralegal"),
            ("lead generation person", "Lead generation specialist"),
        ]
        for request, want in cases:
            self.assertEqual(self.top(request), want, request)

    def test_returns_nobody_for_work_with_no_profiles_or_a_vague_request(self):
        for request in ["plumber to fix a leaking pipe", "office cleaner in London", "I need someone to help me", "golang developer"]:
            _, data = self.call("find_experts", {"request": request})
            self.assertEqual(data["matches"], [], request)
            self.assertIn("Never invent", data["message"])

    def test_reads_seniority_and_us_hours_and_ranks_on_them(self):
        _, data = self.call("find_experts", {"request": "need a senior python engineer in US hours"})
        self.assertEqual(data["criteria"]["seniority"], "senior")
        self.assertEqual(data["criteria"]["timezone"], "US")
        self.assertGreaterEqual(data["matches"][0]["years_experience"], 6)
        self.assertTrue(any("overlap with US" in r for r in data["matches"][0]["reasons"]))
        junior = next(m for m in data["matches"] if m["years_experience"] < 3)
        self.assertTrue(any("below" in g for g in junior["gaps"]))

    def test_any_clears_a_level_or_time_zone(self):
        _, data = self.call("find_experts", {"request": "senior python developer in the UK", "seniority": "any", "timezone": "any"})
        self.assertIsNone(data["criteria"]["seniority"])
        self.assertIsNone(data["criteria"]["timezone"])

    def test_available_now_and_limit_narrow_the_list(self):
        _, data = self.call("find_experts", {"request": "python developer", "available_now": True, "limit": 2})
        self.assertLessEqual(len(data["matches"]), 2)
        for m in data["matches"]:
            self.assertEqual(m["availability"], "Available now")

    def test_lists_missing_skills_as_gaps(self):
        _, data = self.call("find_experts", {"role_id": "accountant", "skills": ["Xero", "VAT returns", "NetSuite"], "timezone": "UK"})
        self.assertEqual(data["matches"][0]["profile_id"], "SAMPLE-901")
        self.assertEqual(data["matches"][0]["skills_missing"], ["NetSuite"])

    def test_samples_are_labelled_as_invented(self):
        _, data = self.call("find_experts", {"request": "python developer"})
        self.assertIs(data["sample_data"], True)
        self.assertIn("invented sample", data["notice"])
        self.assertEqual(data["trial_url"], "https://trials.virtualemployee.com/trial-setup")

    def test_needs_a_request_a_role_or_skills(self):
        is_error, data = self.call("find_experts", {"timezone": "UK"})
        self.assertTrue(is_error)
        self.assertEqual(data["error_code"], "missing_criteria")

    def test_bad_arguments_are_refused_with_a_reason(self):
        is_error, data = self.call("find_experts", {"request": "python", "limit": 50})
        self.assertTrue(is_error)
        self.assertIn("Too big: expected number to be <=10 at limit", data["message"])
        is_error, data = self.call("nope", {})
        self.assertTrue(is_error)
        self.assertIn("Tool nope not found", data["message"])


BRIEF = "Role: Accountant and bookkeeper\nNeed: Monthly bookkeeping in Xero for a UK retailer, about 300 transactions."


class EnquiryTests(McpTestCase):
    def test_refuses_when_consent_is_false(self):
        is_error, data = self.call("submit_hiring_enquiry", {"name": "A Buyer", "work_email": "buyer@example.co.uk", "role_brief": BRIEF, "consent_to_contact": False})
        self.assertTrue(is_error)
        self.assertEqual(data["error_code"], "consent_required")

    def test_rejects_a_malformed_email_at_the_schema(self):
        is_error, _ = self.call("submit_hiring_enquiry", {"name": "A", "work_email": "not-an-email", "role_brief": BRIEF, "consent_to_contact": True})
        self.assertTrue(is_error)

    def test_rejects_disposable_addresses_and_sensitive_data(self):
        _, data = self.call("submit_hiring_enquiry", {"name": "A", "work_email": "x@mailinator.com", "role_brief": BRIEF, "consent_to_contact": True})
        self.assertEqual(data["error_code"], "email_rejected")

        _, card = self.call("submit_hiring_enquiry", {"name": "A", "work_email": "a@acme.test", "role_brief": BRIEF + " Card 4111 1111 1111 1111", "consent_to_contact": True})
        self.assertEqual(card["error_code"], "sensitive_data")
        self.assertNotIn("4111", card["message"], "never echoes the value")
        self.assertNotIn("government ID", card["message"], "a card number is not also flagged as an ID")

        _, aadhaar = self.call("submit_hiring_enquiry", {"name": "A", "work_email": "a@acme.test", "role_brief": BRIEF + " My Aadhaar is 2345 6789 0123", "consent_to_contact": True})
        self.assertEqual(aadhaar["error_code"], "sensitive_data")
        self.assertIn("government ID", aadhaar["message"])

        _, pwd = self.call("submit_hiring_enquiry", {"name": "A", "work_email": "a@acme.test", "role_brief": BRIEF + " Xero password: hunter22", "consent_to_contact": True})
        self.assertEqual(pwd["error_code"], "sensitive_data")
        self.assertEqual(Enquiry.objects.count(), 0)

    def test_records_a_valid_enquiry_once_and_dedupes_a_repeat(self):
        args = {"name": "Sam Buyer", "work_email": "Sam@Acme.test", "company": "Acme Retail", "country": "UK", "role_brief": BRIEF, "consent_to_contact": True}
        is_error, first = self.call("submit_hiring_enquiry", args)
        self.assertFalse(is_error)
        self.assertRegex(first["reference"], r"^VE-ENQ-[0-9A-F]{8}$")
        self.assertIs(first["test_mode"], True)
        self.assertIs(first["duplicate"], False)

        _, again = self.call("submit_hiring_enquiry", args)
        self.assertIs(again["duplicate"], True)
        self.assertEqual(again["reference"], first["reference"])

        saved = Enquiry.objects.get(reference=first["reference"])
        self.assertEqual((saved.source, saved.work_email, saved.emailed), ("claude", "sam@acme.test", None))
        self.assertEqual(Enquiry.objects.count(), 1)

        audit = json.dumps(list(AuditEvent.objects.values()), default=str)
        self.assertNotRegex(audit, re.compile(r"sam@acme|Sam Buyer|bookkeeping", re.I), "the audit log holds no personal data or brief text")
        self.assertEqual(AuditEvent.objects.filter(tool="submit_hiring_enquiry", ok=True).count(), 2)

    def test_records_the_chosen_profiles_and_refuses_unknown_codes(self):
        args = {"name": "Pat", "work_email": "pat@acme.test", "role_brief": "Python developer for a reporting API, full-time.", "consent_to_contact": True}
        _, bad = self.call("submit_hiring_enquiry", {**args, "profile_ids": ["SAMPLE-301", "VE-NOPE"]})
        self.assertEqual(bad["error_code"], "unknown_profile")
        is_error, good = self.call("submit_hiring_enquiry", {**args, "profile_ids": ["SAMPLE-301"]})
        self.assertFalse(is_error)
        self.assertNotRegex(json.dumps(good), r"source_id|sample:", "VE's record ID stays on the server")
        saved = Enquiry.objects.get(reference=good["reference"])
        self.assertEqual(saved.profiles_requested, [{"profile_id": "SAMPLE-301", "source_id": "sample:SAMPLE-301", "role_title": "Python developer"}])

    def test_warns_on_a_personal_email_but_still_accepts_it(self):
        is_error, data = self.call("submit_hiring_enquiry", {"name": "B", "work_email": "b.buyer@gmail.com", "role_brief": BRIEF + " Second entity too.", "consent_to_contact": True})
        self.assertFalse(is_error)
        self.assertIn("personal email", data["warnings"][0])
