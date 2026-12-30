"""
Reads VE's Bench Pool API and keeps the profile table in step with it.

Name, work email, employee code and photo are kept and shown on the card, as VE asked.
Managers, departments and hours data are never saved.
"""

import json
import logging
import math
import re
import threading
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass, field
from datetime import timedelta

from django.db import close_old_connections
from django.utils import timezone

from . import conf
from .csv_import import contact_detail, role_id_for
from .models import SyncState
from .pool import BENCH_PREFIX, ImportProfile, get_pool, import_profiles

log = logging.getLogger("talent")

PAGE = 500
MAX_PAGES = 40


class BenchError(Exception):
    pass


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    """The API key must never be sent on to another address."""

    def redirect_request(self, *args, **kwargs):
        return None


_opener = urllib.request.build_opener(_NoRedirect)


def fetch_bench(url: str | None = None, key: str | None = None) -> list[dict]:
    """Every record, page by page. Raises BenchError if the API refuses or answers in a shape it does not know."""
    url = url or conf.bench()["URL"]
    key = key or conf.bench()["KEY"]
    if not key:
        raise BenchError("BP_API_KEY is not set.")
    out: list[dict] = []
    for page in range(MAX_PAGES):
        parts = urllib.parse.urlsplit(url)
        query = dict(urllib.parse.parse_qsl(parts.query))
        query.update(limit=str(PAGE), offset=str(page * PAGE))
        address = urllib.parse.urlunsplit(parts._replace(query=urllib.parse.urlencode(query)))
        req = urllib.request.Request(address, headers={"x-api-key": key, "Accept": "application/json", "User-Agent": "VE talent connector"})
        try:
            with _opener.open(req, timeout=60) as res:
                status, raw = res.status, res.read()
        except urllib.error.HTTPError as e:
            status, raw = e.code, e.read()
        except (urllib.error.URLError, TimeoutError, OSError):
            raise BenchError(f"Can't reach the Bench Pool API at {parts.netloc}.") from None
        try:
            body = json.loads(raw.decode("utf-8"))
        except ValueError:
            body = None
        if not 200 <= status < 300:
            detail = body.get("error") if isinstance(body, dict) else None
            raise BenchError(f"Bench Pool API answered {status}{f': {detail}' if detail else ''}.")
        data = body.get("data") if isinstance(body, dict) else None
        if not isinstance(data, list):
            raise BenchError("The Bench Pool API did not return a data list. Its format may have changed.")
        out.extend(data)
        if len(data) < PAGE:
            return out
    raise BenchError(f"The Bench Pool API returned more than {PAGE * MAX_PAGES} records.")


def _words(s) -> list[str]:
    return re.findall(r"[^\W\d_]{3,}", (s or "").lower())


_GENERIC = re.compile(r"\b(tools?|platforms?|proficiency|software)\b", re.I)

# Overlap of a shift in India time with 9:00 to 17:00 in each client region, in winter time.
# Four hours in common counts as working that region's hours.
_REGIONS = [("UK", 14.5), ("US Eastern", 19.5), ("US Pacific", 22.5), ("Australia", 3.5)]
_TIME = re.compile(r"(\d{1,2}):(\d{2})")


def _hours(t: str | None) -> float:
    m = _TIME.match(t or "")
    return int(m.group(1)) + int(m.group(2)) / 60 if m and int(m.group(1)) < 24 and int(m.group(2)) < 60 else math.nan


def shift_regions(start_text: str | None, end_text: str | None) -> list[str]:
    """Client regions the shift overlaps. Used for ranking; the card shows shift_label instead."""
    start, end = _hours(start_text), _hours(end_text)
    if math.isnan(start) or math.isnan(end):
        return []
    if end <= start:
        end += 24
    return [name for name, s in _REGIONS if any(min(end, s + shift + 8) - max(start, s + shift) >= 4 for shift in (-24, 0, 24))]


def shift_label(start_text: str | None, end_text: str | None) -> str | None:
    """The shift as the buyer sees it, e.g. "12:00–21:00 IST". None when either time is missing or unreadable."""
    if math.isnan(_hours(start_text)) or math.isnan(_hours(end_text)):
        return None
    hhmm = lambda t: "{:02d}:{}".format(int(_TIME.match(t).group(1)), _TIME.match(t).group(2))
    return f"{hhmm(start_text)}–{hhmm(end_text)} IST"


def _highlight(r: dict, person: set[str]) -> list[str]:
    """The start of the written profile, as long as it does not name the person or hold contact details."""
    text = re.sub(r"\s+", " ", r.get("job_profile") or "").strip()
    if not text or contact_detail(text) or any(w in person for w in _words(text)):
        return []
    out = ""
    for sentence in re.split(r"(?<=[.!?])\s+", text):
        if len((out + " " + sentence).strip()) > 220:
            break
        out = (out + " " + sentence).strip()
    return [out or re.sub(r"\s+\S*$", "", text[:217]) + "…"]


def _origin(u: urllib.parse.SplitResult) -> str:
    port = f":{u.port}" if u.port and u.port != {"http": 80, "https": 443}.get(u.scheme) else ""
    return f"{u.scheme}://{(u.hostname or '').lower()}{port}"


def photo_of(r: dict, origin: str | None = None) -> str | None:
    """A photo from VE's photo store, preferring the small version. Anything else is dropped."""
    origin = (origin or conf.bench()["PHOTO_ORIGIN"]).rstrip("/").lower()
    images = r.get("images") if isinstance(r.get("images"), list) else []
    images = [i for i in images if isinstance(i, dict)]
    primary = next((i for i in images if i.get("primary")), images[0] if images else {})
    for candidate in (r.get("image"), primary.get("thumbnail"), primary.get("url")):
        s = str(candidate or "").strip()
        try:
            u = urllib.parse.urlsplit(s)
            ok = u.scheme in ("http", "https") and u.hostname and not re.search(r"\s", s)
        except ValueError:
            continue
        if ok and _origin(u) == origin and re.search(r"\.(jpe?g|png|webp)$", u.path, re.I):
            return s
    return None


@dataclass
class BenchMapped:
    profiles: list[ImportProfile] = field(default_factory=list)
    skipped: dict[str, int] = field(default_factory=dict)
    counts: dict[str, int] = field(default_factory=lambda: {"bench": 0, "assigned": 0, "other": 0})


def _number(v) -> float:
    """Like JavaScript's Number(): blank is 0, junk is NaN."""
    if v is None or (isinstance(v, str) and not v.strip()):
        return 0.0
    try:
        return float(v)
    except (TypeError, ValueError):
        return math.nan


def map_bench(records: list[dict], include_assigned: bool = False) -> BenchMapped:
    out = BenchMapped()

    def skip(reason: str) -> None:
        out.skipped[reason] = out.skipped.get(reason, 0) + 1

    seen: set = set()
    for r in records:
        status = (r.get("availability_status") or "").strip().lower()
        on_bench = status == "bench"
        out.counts["bench" if on_bench else "assigned" if status == "assigned" else "other"] += 1
        pid = r.get("profile_id")
        if not isinstance(pid, int) or isinstance(pid, bool) or pid in seen:
            skip("missing or repeated profile ID")
            continue
        seen.add(pid)

        person = {*_words(r.get("name")), *_words(r.get("manager_name"))}

        def clean(s: str) -> bool:
            return bool(s.strip()) and len(s) <= 80 and not contact_detail(s) and not any(w in person for w in _words(s))

        # skills_json: {category: {specialism: {group: [skills]}}}
        roles = []
        for by_role in (r.get("skills_json") or {}).values():
            for title, groups in (by_role or {}).items() if isinstance(by_role, dict) else []:
                skills = []
                for v in (groups or {}).values() if isinstance(groups, dict) else []:
                    skills.extend(v if isinstance(v, list) else [v])
                roles.append({"title": title.strip(), "skills": [s for s in skills if isinstance(s, str)]})
        roles = [x for x in roles if clean(x["title"])]

        # The API cuts skills at 50 characters, often mid-word: end them at the last whole word.
        def tidy(s: str) -> str:
            s = s.strip()
            return re.sub(r"[\s(,–-]+$", "", re.sub(r"\s+\S*$", "", s)) if len(s) >= 50 else s

        skills = list(dict.fromkeys(t for t in (tidy(s) for x in roles for s in x["skills"]) if clean(t)))[:40]
        jobs = [x for x in roles if not _GENERIC.search(x["title"])]
        ranked = sorted(jobs or roles, key=lambda x: -len(x["skills"]))
        role_title = (ranked[0]["title"] if ranked else "") or (r.get("skill_category_name") or "").strip()
        if not role_title:
            skip("no specialism or category")
            continue
        if not skills:
            skip("no skills")
            continue

        years = _number(r.get("total_experience_years"))
        hours = _number(r.get("bench_hours"))
        availability = ("part_time" if 0 < hours < 160 else "immediate") if on_bench else None
        email = (r.get("email") or "").strip()
        emp = (r.get("employee_id") or "").strip()
        name = re.sub(r"\s+", " ", r.get("name") or "").strip()[:80]
        category = r.get("skill_category_name")
        out.profiles.append(
            ImportProfile(
                source_id=BENCH_PREFIX + str(pid),
                role_title=role_title,
                role_id=role_id_for(role_title) or (role_id_for(category) if category else None),
                other_titles=[x["title"] for x in ranked[1:]],
                headline=f"{role_title}: {', '.join(skills[:3])}"[:160],
                years_experience=years if 0 < years <= 60 else None,
                skills=skills,
                industries=[],
                timezone_overlap=shift_regions(r.get("shift_from"), r.get("shift_to")),
                shift=shift_label(r.get("shift_from"), r.get("shift_to")),
                availability=availability,
                highlights=_highlight(r, person),
                name=name or None,
                email=email.lower() if re.fullmatch(r"[\w.+-]+@[\w-]+(?:\.[\w-]+)+", email, re.A) else None,
                employee_id=emp.upper() if re.fullmatch(r"[A-Z]{1,5}-?\d{2,8}", emp, re.I) else None,
                photo_url=photo_of(r),
                published=on_bench or (include_assigned and status == "assigned"),
            )
        )
    return out


def refresh_bench(save: bool = True) -> dict:
    """Loads the Bench Pool into the profile table. Keeps the last good copy if the API returns nobody to show."""
    records = fetch_bench()
    get_pool()  # loads skill names used to link job titles to catalogue roles
    mapped = map_bench(records, include_assigned=conf.bench()["INCLUDE_ASSIGNED"])
    shown = sum(1 for p in mapped.profiles if p.published)
    if save and not shown:
        raise BenchError(f"the API returned {len(records)} records but nobody to show, so the last copy was kept")
    saved = import_profiles(mapped.profiles, sync=True, source="bench") if save else None
    return {"records": len(records), "shown": shown, "mapped": mapped, "saved": saved}


def run_refresh() -> None:
    """One refresh with logging. Failures keep the previous copy in use."""
    now = timezone.now()
    try:
        r = refresh_bench()
        s = r["saved"]
        msg = f"Bench Pool: {r['records']} records, {r['shown']} shown ({s['added']} added, {s['updated']} updated, {s['unpublished']} removed)."
        log.info(msg)
        SyncState.objects.update_or_create(key="bench", defaults={"last_success": now, "last_result": msg})
    except Exception as err:
        msg = f"Bench Pool refresh failed, keeping the last copy: {err}"
        log.error(msg)
        SyncState.objects.update_or_create(key="bench", defaults={"last_result": msg})


def maybe_refresh() -> None:
    """
    Starts a background refresh when the copy is older than BENCH_REFRESH_MINUTES. Called on each request;
    a conditional database update makes sure only one worker process refreshes at a time.
    """
    b = conf.bench()
    if not b["KEY"]:
        return
    minutes = b["REFRESH_MINUTES"]
    now = timezone.now()
    state, _ = SyncState.objects.get_or_create(key="bench")
    if minutes <= 0 and state.last_success:
        return  # load once only
    cutoff = now - timedelta(minutes=max(minutes, 1))
    claimed = SyncState.objects.filter(key="bench").filter(last_attempt__isnull=True).update(last_attempt=now) or SyncState.objects.filter(
        key="bench", last_attempt__lt=cutoff
    ).update(last_attempt=now)
    if not claimed:
        return

    def work():
        try:
            run_refresh()
        finally:
            close_old_connections()

    threading.Thread(target=work, name="bench-refresh", daemon=True).start()
