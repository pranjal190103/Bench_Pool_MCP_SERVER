import json

from django.test import Client, TestCase, override_settings

from talent.pool import clear_cache

from .helpers import ACCEPT, ve_settings

INIT = {"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "t", "version": "1"}}}


@override_settings(VE=ve_settings())
class HttpTests(TestCase):
    def setUp(self):
        clear_cache()
        self.c = Client(HTTP_HOST="localhost")

    def post(self, body, query="", accept=ACCEPT, **headers):
        data = body if isinstance(body, str) else json.dumps(body)
        return self.c.post(f"/mcp{query}", data=data, content_type="application/json", HTTP_ACCEPT=accept, **headers)

    def test_health_check_answers(self):
        r = self.c.get("/health")
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.json()["status"], "ok")
        self.assertEqual(r.json()["data_source"], "sample")

    def test_a_client_initialises_lists_tools_and_calls_one(self):
        init = self.post(INIT).json()["result"]
        self.assertEqual(init["protocolVersion"], "2025-06-18")
        self.assertEqual(init["serverInfo"]["name"], "virtual-employee")
        self.assertIn("find_experts straight away", init["instructions"])
        self.assertEqual(self.post({"jsonrpc": "2.0", "method": "notifications/initialized"}).status_code, 202)
        tools = self.post({"jsonrpc": "2.0", "id": 2, "method": "tools/list"}).json()["result"]["tools"]
        self.assertEqual(len(tools), 6)
        res = self.post({"jsonrpc": "2.0", "id": 3, "method": "tools/call", "params": {"name": "find_experts", "arguments": {"request": "python developer"}}}).json()["result"]
        self.assertTrue(res["structuredContent"]["matches"])
        self.assertEqual(json.loads(res["content"][0]["text"]), res["structuredContent"])

    def test_an_unknown_protocol_version_is_answered_with_the_latest(self):
        init = self.post({**INIT, "params": {**INIT["params"], "protocolVersion": "2099-01-01"}}).json()["result"]
        self.assertEqual(init["protocolVersion"], "2025-11-25")

    def test_batches_unknown_methods_and_bad_json(self):
        batch = self.post([{"jsonrpc": "2.0", "id": 1, "method": "ping"}, {"jsonrpc": "2.0", "id": 2, "method": "ping"}]).json()
        self.assertEqual([x["id"] for x in batch], [1, 2])
        self.assertEqual(self.post({"jsonrpc": "2.0", "id": 9, "method": "foo/bar"}).json()["error"]["code"], -32601)
        bad = self.post("{oops")
        self.assertEqual((bad.status_code, bad.json()["error"]["code"]), (400, -32700))

    def test_header_checks(self):
        self.assertEqual(self.post(INIT, accept="application/json").status_code, 406)
        r = self.post({"jsonrpc": "2.0", "id": 1, "method": "ping"}, HTTP_MCP_PROTOCOL_VERSION="1999-01-01")
        self.assertEqual(r.status_code, 400)
        self.assertIn("Unsupported protocol version", r.json()["error"]["message"])

    def test_preview_page_serves_the_card(self):
        r = self.c.get("/preview")
        self.assertEqual(r.status_code, 200)
        self.assertRegex(r.content.decode("utf-8")[:500].lower(), r"<!doctype|<html")

    def test_get_mcp_is_refused_in_stateless_mode(self):
        r = self.c.get("/mcp")
        self.assertEqual(r.status_code, 405)
        self.assertEqual(r["Allow"], "POST")

    def test_unknown_host_is_refused(self):
        self.assertEqual(Client(HTTP_HOST="evil.example").get("/health").status_code, 400)

    @override_settings(VE=ve_settings(LIMITS={"REQUESTS_PER_MINUTE_PER_IP": 3}))
    def test_per_ip_rate_limit_returns_429(self):
        codes = [self.post({"jsonrpc": "2.0", "id": i, "method": "ping"}).status_code for i in range(5)]
        self.assertEqual(codes, [200, 200, 200, 429, 429])

    @override_settings(VE=ve_settings(ACCESS_KEY="s3cret-key"))
    def test_with_an_access_key_only_the_right_key_gets_an_answer(self):
        ping = {"jsonrpc": "2.0", "id": 1, "method": "ping"}
        self.assertEqual(self.post(ping).status_code, 403)
        self.assertEqual(self.post(ping, query="?key=wrong").status_code, 403)
        self.assertIn("missing its access key", self.post(ping, query="?key=wrong").json()["error"]["message"])
        self.assertEqual(self.post(ping, query="?src=claude&key=s3cret-key").status_code, 200)
        self.assertEqual(self.c.get("/health").status_code, 200, "health needs no key")
