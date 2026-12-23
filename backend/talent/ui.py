"""The in-chat card (MCP App): one built HTML file that hosts render next to tool results."""

from . import conf

UI_URI = "ui://virtual-employee/studio.html"
UI_MIME = "text/html;profile=mcp-app"
UI_TOOL_META = {"ui": {"resourceUri": UI_URI}, "ui/resourceUri": UI_URI}

_FALLBACK = """<!doctype html><meta charset="utf-8"><body style="font-family:system-ui;padding:16px">
The Virtual Employee UI has not been built. Run <code>npm run build</code> in the ui folder.</body>"""

_cache: dict = {"mtime": None, "html": None}


def ui_resource_meta() -> dict:
    # The card may load profile photos from VE's photo store, and nothing else.
    return {"ui": {"prefersBorder": False, "csp": {"resourceDomains": [conf.bench()["PHOTO_ORIGIN"]]}}}


def ui_html() -> str:
    """Reads the built card, re-reading it when the file changes (so `npm run watch` in ui/ is picked up)."""
    f = conf.ve()["UI_FILE"]
    try:
        mtime = f.stat().st_mtime
    except OSError:
        return _FALLBACK
    if _cache["mtime"] != mtime:
        _cache.update(mtime=mtime, html=f.read_text(encoding="utf-8"))
    return _cache["html"]
