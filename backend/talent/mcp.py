"""
The MCP server: stateless Streamable HTTP with JSON responses.

Every POST /mcp carries one JSON-RPC message (or a batch). No session is kept between requests, so any
worker can answer any request. Tool names, descriptions and input schemas live in data/tools.json; the
role and engagement lists in them are filled in from the catalogue at start-up.
"""

import copy
import json
import logging
import time
from pathlib import Path

from . import conf
from .audit import audit, hash_email
from .brief import build_role_brief
from .catalogue import ENGAGEMENT_IDS, PROCESS, ROLE_IDS, SENIORITY_YEARS, get_role
from .enquiry import submit_enquiry
from .find import find_experts
from .pool import get_pool
from .schema import InvalidArguments, validate
from .search import search_roles
from .ui import UI_MIME, UI_TOOL_META, UI_URI, ui_html, ui_resource_meta

log = logging.getLogger("talent")

SUPPORTED_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05", "2024-10-07"]
LATEST_VERSION = SUPPORTED_VERSIONS[0]
SERVER_INFO = {"name": "virtual-employee", "title": "Virtual Employee", "version": conf.VERSION}

_DATA = Path(__file__).resolve().parent / "data"
INSTRUCTIONS = (_DATA / "instructions.txt").read_text(encoding="utf-8")


def _load_tools() -> list[dict]:
    tools = json.loads((_DATA / "tools.json").read_text(encoding="utf-8"))
    for t in tools:
        props = t["inputSchema"].get("properties", {})
        if "role_id" in props:
            props["role_id"]["enum"] = list(ROLE_IDS)
        if "engagement_model" in props:
            props["engagement_model"]["enum"] = list(ENGAGEMENT_IDS)
        if "_meta" in t:
            t["_meta"] = copy.deepcopy(UI_TOOL_META)
    return tools


TOOLS = _load_tools()
_BY_NAME = {t["name"]: t for t in TOOLS}


class RpcError(Exception):
    def __init__(self, code: int, message: str):
        super().__init__(message)
        self.code, self.message = code, message


# Tool results


def _ok(data: dict) -> dict:
    return {"content": [{"type": "text", "text": json.dumps(data, indent=2, ensure_ascii=False)}], "structuredContent": data}


def _fail(error_code: str, message: str) -> dict:
    return {"isError": True, "content": [{"type": "text", "text": json.dumps({"error_code": error_code, "message": message}, separators=(",", ":"), ensure_ascii=False)}]}


def _protocol_error(message: str) -> dict:
    return {"content": [{"type": "text", "text": f"MCP error -32602: {message}"}], "isError": True}


# Tool handlers. Each returns (result, audit extras).


def _find_experts(a, ctx):
    if not a.get("request") and not a.get("role_id") and not a.get("skills"):
        return _fail("missing_criteria", "Give the user's request, a role_id or at least one skill."), {"error_code": "missing_criteria"}
    return _ok(find_experts(a)), {}


def _search_roles(a, ctx):
    results = [
        {"role_id": m.role["id"], "title": m.role["title"], "family": m.role["family"], "summary": m.role["summary"], "core_skills": m.role["core_skills"], "matched_on": m.matched_on}
        for m in search_roles(a["query"], a.get("limit") or 5)
    ]
    out = {"results": results}
    if not results:
        out["message"] = "No role in VE's catalogue matches this need. Do not suggest VE can fill it; ask the user to describe the work differently, or say VE may not offer it."
    return _ok(out), {}


def _get_role_details(a, ctx):
    details = {k: v for k, v in get_role(a["role_id"]).items() if k != "aliases"}
    return _ok({**details, "experience_bands": SENIORITY_YEARS}), {}


def _get_hiring_process(a, ctx):
    t = a.get("topic") or "all"
    p = PROCESS
    if t == "steps":
        out = {"steps": p["steps"], "employment": p["employment"]}
    elif t == "engagement_models":
        out = {"engagement_models": p["engagement_models"], "working_hours": p["working_hours"], "pricing": p["not_offered_here"]}
    elif t == "confidentiality":
        out = {"confidentiality": p["confidentiality"], "employment": p["employment"]}
    else:
        out = {**p, "pricing": p["not_offered_here"]}
    return _ok(out), {}


def _build_role_brief(a, ctx):
    return _ok(build_role_brief(a)), {}


def _submit_hiring_enquiry(a, ctx):
    outcome = submit_enquiry(a, ip=ctx["ip"], source=ctx["source"])
    email_hash = hash_email(a["work_email"])
    if not outcome["ok"]:
        return _fail(outcome["error_code"], outcome["message"]), {"error_code": outcome["error_code"], "email_hash": email_hash}
    rest = {k: v for k, v in outcome.items() if k != "ok"}
    return _ok(rest), {"reference": outcome["reference"], "email_hash": email_hash}


HANDLERS = {
    "find_experts": _find_experts,
    "search_roles": _search_roles,
    "get_role_details": _get_role_details,
    "get_hiring_process": _get_hiring_process,
    "build_role_brief": _build_role_brief,
    "submit_hiring_enquiry": _submit_hiring_enquiry,
}


def call_tool(name: str, arguments, ctx: dict) -> dict:
    tool = _BY_NAME.get(name)
    if not tool:
        return _protocol_error(f"Tool {name} not found")
    try:
        args = validate(arguments, tool["inputSchema"])
    except InvalidArguments as e:
        return _protocol_error(f"Input validation error: Invalid arguments for tool {name}: {e}")
    started = time.monotonic()
    try:
        result, extra = HANDLERS[name](args, ctx)
    except Exception:
        log.exception("tool %s failed", name)
        result, extra = _fail("internal_error", "Something went wrong on VE's side. Please try again later."), {"error_code": "internal_error"}
    audit(name, ctx["source"], ok=not result.get("isError"), ms=int((time.monotonic() - started) * 1000), **extra)
    return result


# JSON-RPC methods


def _resource_entry() -> dict:
    return {
        "uri": UI_URI,
        "name": "virtual-employee-studio",
        "title": "Virtual Employee experts",
        "description": "Interactive expert profiles, role brief and enquiry form",
        "mimeType": UI_MIME,
        "_meta": ui_resource_meta(),
    }


def handle(method: str, params, ctx: dict) -> dict:
    params = params if isinstance(params, dict) else {}
    if method == "initialize":
        asked = params.get("protocolVersion")
        return {
            "protocolVersion": asked if asked in SUPPORTED_VERSIONS else LATEST_VERSION,
            "capabilities": {"tools": {"listChanged": True}, "resources": {"listChanged": True}},
            "serverInfo": SERVER_INFO,
            "instructions": INSTRUCTIONS,
        }
    if method == "ping":
        return {}
    if method == "tools/list":
        get_pool()  # loads the pool's skill names, which the other tools also use
        return {"tools": TOOLS}
    if method == "tools/call":
        if not isinstance(params.get("name"), str):
            raise RpcError(-32602, "Invalid params: name is required")
        get_pool()
        return call_tool(params["name"], params.get("arguments"), ctx)
    if method == "resources/list":
        return {"resources": [_resource_entry()]}
    if method == "resources/templates/list":
        return {"resourceTemplates": []}
    if method == "resources/read":
        if params.get("uri") != UI_URI:
            raise RpcError(-32602, f"MCP error -32602: Resource {params.get('uri')} not found")
        return {"contents": [{"uri": UI_URI, "mimeType": UI_MIME, "text": ui_html(), "_meta": ui_resource_meta()}]}
    raise RpcError(-32601, "Method not found")


def dispatch(message, ctx: dict) -> dict | None:
    """Answers one JSON-RPC message. Notifications (no id) get no answer."""
    if not isinstance(message, dict) or message.get("jsonrpc") != "2.0" or not isinstance(message.get("method"), str):
        return {"jsonrpc": "2.0", "id": message.get("id") if isinstance(message, dict) else None, "error": {"code": -32600, "message": "Invalid Request"}}
    if "id" not in message:
        return None
    try:
        return {"result": handle(message["method"], message.get("params"), ctx), "jsonrpc": "2.0", "id": message["id"]}
    except RpcError as e:
        return {"jsonrpc": "2.0", "id": message["id"], "error": {"code": e.code, "message": e.message}}
    except Exception:
        log.exception("MCP request failed")
        return {"jsonrpc": "2.0", "id": message["id"], "error": {"code": -32603, "message": "Internal server error"}}
