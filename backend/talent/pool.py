"""
The profiles buyers can be shown, read from the Expert table.

Real profiles and samples are never mixed: as soon as one real profile is published, only real ones are
served. Until then the invented samples are served, unless SERVE_SAMPLES is off.
"""

import secrets
from dataclasses import dataclass, field

from django.db import transaction
from django.db.models import Count, Max
from django.utils import timezone

from . import conf
from .catalogue import SAMPLE_EXPERTS
from .models import Expert
from .text import set_pool_vocab

BENCH_PREFIX = "bp:"


@dataclass
class Profile:
    id: str  # public code shown to buyers, never an employee ID
    role_title: str
    role_id: str | None
    headline: str
    years_experience: float | int | None
    skills: list[str]
    industries: list[str]
    timezone_overlap: list[str]
    availability: str | None
    highlights: list[str]
    other_titles: list[str] = field(default_factory=list)
    name: str | None = None
    email: str | None = None
    employee_id: str | None = None
    photo_url: str | None = None
    shift: str | None = None


@dataclass
class ImportProfile:
    """A profile from a data source. published None keeps the current value (hidden for someone new)."""

    source_id: str
    role_title: str
    role_id: str | None
    headline: str
    years_experience: float | None
    skills: list[str]
    industries: list[str]
    timezone_overlap: list[str]
    availability: str | None
    highlights: list[str]
    other_titles: list[str] = field(default_factory=list)
    name: str | None = None
    email: str | None = None
    employee_id: str | None = None
    photo_url: str | None = None
    shift: str | None = None
    published: bool | None = None


@dataclass
class Pool:
    source: str  # "sample" or "live"
    profiles: list[Profile]


def _years(v):
    """7.0 is shown as 7, like the original server."""
    if v is None:
        return None
    v = float(v)
    return int(v) if v.is_integer() else v


def _samples() -> list[Profile]:
    return [
        Profile(
            id=s["id"], role_title=s["role_title"], role_id=s.get("role_id"), headline=s["headline"],
            years_experience=_years(s.get("years_experience")), skills=s["skills"], industries=s.get("industries", []),
            timezone_overlap=s.get("timezone_overlap", []), availability=s.get("availability"), highlights=s.get("highlights", []),
        )
        for s in SAMPLE_EXPERTS
    ]


_cache: dict = {"sig": None, "pool": None}


def get_pool() -> Pool:
    """Published profiles. Cached per process, and re-read as soon as any process changes the table."""
    sig = Expert.objects.filter(published=True).aggregate(n=Count("pk"), last=Max("updated_at"))
    sig = (sig["n"], sig["last"], conf.ve()["SERVE_SAMPLES"])
    if _cache["sig"] == sig and _cache["pool"] is not None:
        return _cache["pool"]
    if sig[0]:
        profiles = [
            Profile(
                id=e.public_id, role_title=e.role_title, role_id=e.role_id, headline=e.headline,
                years_experience=_years(e.years_experience), skills=e.skills, industries=e.industries,
                timezone_overlap=e.timezones, availability=e.availability, highlights=e.highlights,
                other_titles=e.other_titles, name=e.name, email=e.email, employee_id=e.employee_id, photo_url=e.photo_url, shift=e.shift,
            )
            for e in Expert.objects.filter(published=True).order_by("public_id")
        ]
        pool = Pool("live", profiles)
    else:
        pool = Pool("sample", _samples() if conf.ve()["SERVE_SAMPLES"] else [])
    set_pool_vocab([s for p in pool.profiles for s in p.skills], [i for p in pool.profiles for i in p.industries])
    _cache.update(sig=sig, pool=pool)
    return pool


def clear_cache() -> None:
    _cache.update(sig=None, pool=None)


def resolve_profiles(public_ids: list[str]) -> list[dict]:
    """Maps the codes a buyer picked to VE's own record IDs. Unknown or unpublished codes are left out."""
    pool = get_pool()
    served = {p.id for p in pool.profiles}
    wanted = [i for i in dict.fromkeys(public_ids) if i in served]
    if pool.source == "sample":
        return [{"profile_id": i, "source_id": f"sample:{i}"} for i in wanted]
    ids = dict(Expert.objects.filter(public_id__in=wanted).values_list("public_id", "source_id"))
    return [{"profile_id": i, "source_id": ids[i]} for i in wanted]


def _new_public_id(taken: set[str]) -> str:
    while True:
        code = "VE-" + secrets.token_hex(4).upper()
        if code not in taken:
            taken.add(code)
            return code


def import_profiles(items: list[ImportProfile], sync: bool = False, source: str = "csv") -> dict:
    """
    Adds or updates real profiles in one transaction. With sync, profiles of the same source that are
    missing from the list go: Bench Pool rows are deleted, CSV rows are hidden. Each source leaves the
    other's rows alone.
    """
    out = {"added": 0, "updated": 0, "unpublished": 0}
    now = timezone.now()
    bench = source == "bench"
    with transaction.atomic():
        existing = {e.source_id: e for e in Expert.objects.filter(source_id__in=[p.source_id for p in items])}
        taken = set(Expert.objects.values_list("public_id", flat=True))
        new, changed = [], []
        for p in items:
            row = existing.get(p.source_id)
            values = dict(
                role_title=p.role_title, role_id=p.role_id, other_titles=p.other_titles, headline=p.headline,
                years_experience=p.years_experience, skills=p.skills, industries=p.industries, timezones=p.timezone_overlap,
                availability=p.availability, highlights=p.highlights, name=p.name, email=p.email,
                employee_id=p.employee_id, photo_url=p.photo_url, shift=p.shift, updated_at=now,
            )
            if row:
                for k, v in values.items():
                    setattr(row, k, v)
                if p.published is not None:
                    row.published = p.published
                changed.append(row)
                out["updated"] += 1
            else:
                new.append(Expert(source_id=p.source_id, public_id=_new_public_id(taken), published=bool(p.published), **values))
                out["added"] += 1
        Expert.objects.bulk_create(new, batch_size=200)
        if changed:
            Expert.objects.bulk_update(changed, [*values.keys(), "published"], batch_size=200)
        if sync:
            keep = {p.source_id for p in items}
            same_source = Expert.objects.filter(source_id__startswith=BENCH_PREFIX) if bench else Expert.objects.exclude(source_id__startswith=BENCH_PREFIX).filter(published=True)
            gone = [sid for sid in same_source.values_list("source_id", flat=True) if sid not in keep]
            for chunk in (gone[i : i + 500] for i in range(0, len(gone), 500)):
                qs = Expert.objects.filter(source_id__in=chunk)
                if bench:
                    qs.delete()
                else:
                    qs.update(published=False, updated_at=now)
            out["unpublished"] = len(gone)
    clear_cache()
    return out
