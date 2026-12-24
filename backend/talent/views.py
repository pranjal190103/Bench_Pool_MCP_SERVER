"""HTTP endpoints: GET /health, GET /preview and POST /mcp."""

import hashlib
import hmac
import json

from django.http import HttpRequest, HttpResponse, JsonResponse
from django.views.decorators.csrf import csrf_exempt
from django.views.decorators.http import require_GET

from . import bench, conf
from .mailer import email_enabled
from .mcp import SUPPORTED_VERSIONS, dispatch
from .models import SyncState
from .pool import get_pool
from .ratelimit import RateLimiter
from .ui import ui_html

KNOWN_SOURCES = {"claude", "chatgpt", "gemini", "preview"}


def client_ip(request: HttpRequest) -> str:
    """Behind nginx (TRUST_PROXY=true) the first X-Forwarded-For address is the client."""
    if conf.ve()["TRUST_PROXY"]:
        fwd = request.META.get("HTTP_X_FORWARDED_FOR", "").split(",")[0].strip()
        if fwd:
            return fwd
    return request.META.get("REMOTE_ADDR") or "unknown"


def _source(request: HttpRequest) -> str:
    src = request.GET.get("src", "").lower()
    return src if src in KNOWN_SOURCES else "other"


def _has_key(request: HttpRequest) -> bool:
    """Compares digests, so the time taken says nothing about how much of the key was right."""
    key = conf.ve()["ACCESS_KEY"]
    if not key:
        return True
    given = request.GET.get("key")
    if given is None:
        return False
    digest = lambda s: hashlib.sha256(s.encode("utf-8")).digest()  # noqa: E731
    return hmac.compare_digest(digest(given), digest(key))


def _rpc_error(status: int, code: int, message: str) -> JsonResponse:
    return JsonResponse({"jsonrpc": "2.0", "error": {"code": code, "message": message}, "id": None}, status=status)


@require_GET
def health(request: HttpRequest) -> JsonResponse:
    state = SyncState.objects.filter(key="bench").first()
    pool = get_pool()
    return JsonResponse(
        {
            "status": "ok",
            "version": conf.VERSION,
            "email": email_enabled(),
            "data_source": pool.source,
            "profiles": len(pool.profiles),
            "bench_synced_at": state.last_success.isoformat() if state and state.last_success else None,
        }
    )


@require_GET
def preview(request: HttpRequest) -> HttpResponse:
    """The in-chat card opened as a normal page, for trying it without Claude. It calls /mcp on the same origin."""
    return HttpResponse(ui_html(), content_type="text/html; charset=utf-8")


@csrf_exempt
def mcp_endpoint(request: HttpRequest) -> HttpResponse:
    if request.method != "POST":
        # Stateless mode has no server-initiated stream and no sessions to delete.
        resp = _rpc_error(405, -32000, "Method not allowed.")
        resp["Allow"] = "POST"
        return resp

    ip = client_ip(request)
    if not RateLimiter("rpm", conf.limits()["REQUESTS_PER_MINUTE_PER_IP"], 60).hit(ip):
        return _rpc_error(429, -32000, "Too many requests. Try again in a minute.")
    if not _has_key(request):
        return _rpc_error(403, -32000, "This connector address is missing its access key.")

    accept = request.headers.get("Accept", "")
    if "application/json" not in accept or "text/event-stream" not in accept:
        return _rpc_error(406, -32000, "Not Acceptable: Client must accept both application/json and text/event-stream")
    if "application/json" not in request.headers.get("Content-Type", ""):
        return _rpc_error(415, -32000, "Unsupported Media Type: Content-Type must be application/json")
    try:
        body = json.loads(request.body.decode("utf-8"))
    except (ValueError, UnicodeDecodeError):
        return _rpc_error(400, -32700, "Parse error")

    messages = body if isinstance(body, list) else [body]
    is_init = any(isinstance(m, dict) and m.get("method") == "initialize" for m in messages)
    version = request.headers.get("Mcp-Protocol-Version")
    if version and not is_init and version not in SUPPORTED_VERSIONS:
        return _rpc_error(400, -32000, f"Bad Request: Unsupported protocol version: {version} (supported versions: {', '.join(SUPPORTED_VERSIONS)})")

    bench.maybe_refresh()
    ctx = {"ip": ip, "source": _source(request)}
    answers = [a for a in (dispatch(m, ctx) for m in messages) if a is not None]
    if not answers:
        return HttpResponse(status=202)
    payload = answers if isinstance(body, list) else answers[0]
    return JsonResponse(payload, safe=False, json_dumps_params={"ensure_ascii": False})
