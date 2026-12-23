import copy
import json

from django.conf import settings
from django.test import Client, TestCase, override_settings

from talent.pool import clear_cache

ACCEPT = "application/json, text/event-stream"


def ve_settings(**changes) -> dict:
    """A copy of settings.VE with some values changed. Nested dicts: pass e.g. EMAIL={...}, merged in."""
    out = copy.deepcopy(settings.VE)
    out.update({"ACCESS_KEY": None, "SERVE_SAMPLES": True})
    out["BENCH"]["KEY"] = None
    out["EMAIL"].update({"ENABLED": False, "TO": ["sales@ve.test"], "FROM": "bot@ve.test"})
    out["LIMITS"].update({"REQUESTS_PER_MINUTE_PER_IP": 1000, "ENQUIRIES_PER_HOUR_PER_IP": 50, "ENQUIRIES_PER_DAY_PER_EMAIL": 50})
    for k, v in changes.items():
        if isinstance(v, dict) and isinstance(out.get(k), dict):
            out[k].update(v)
        else:
            out[k] = v
    return out


@override_settings(VE=ve_settings())
class McpTestCase(TestCase):
    """Calls the real /mcp endpoint through Django's test client."""

    def setUp(self):
        clear_cache()
        self.client = Client(HTTP_HOST="localhost")
        self._id = 0

    def rpc(self, method: str, params: dict | None = None, query: str = "?src=claude") -> dict:
        self._id += 1
        msg = {"jsonrpc": "2.0", "id": self._id, "method": method}
        if params is not None:
            msg["params"] = params
        r = self.client.post(f"/mcp{query}", data=json.dumps(msg), content_type="application/json", HTTP_ACCEPT=ACCEPT)
        self.assertEqual(r.status_code, 200, r.content[:300])
        return r.json()

    def call(self, name: str, args: dict) -> tuple[bool, dict]:
        """(isError, data) for a tool call."""
        res = self.rpc("tools/call", {"name": name, "arguments": args})["result"]
        data = res.get("structuredContent")
        if data is None:
            text = res["content"][0]["text"]
            try:
                data = json.loads(text)
            except ValueError:
                data = {"message": text}
        return bool(res.get("isError")), data
