"""Reads profiles from a CSV export (Excel or a database), checking each row before anything is stored."""

import re
from dataclasses import dataclass, field

from .catalogue import ROLES
from .pool import ImportProfile
from .search import search_roles
from .text import canonical_timezone, norm


def parse_csv(text: str) -> list[dict[str, str]]:
    """Comma, semicolon or tab separated, quoted fields allowed, as saved by Excel or a database export."""
    src = text.lstrip("\ufeff")
    m = re.search(r"\r?\n|$", src)
    first = src[: m.start()]
    sep = sorted([",", ";", "\t"], key=lambda s: -len(first.split(s)))[0]
    rows: list[list[str]] = []
    row: list[str] = []
    cell = ""
    quoted = False
    i = 0
    while i < len(src):
        ch = src[i]
        if quoted:
            if ch != '"':
                cell += ch
            elif i + 1 < len(src) and src[i + 1] == '"':
                cell += '"'
                i += 1
            else:
                quoted = False
        elif ch == '"':
            quoted = True
        elif ch == sep:
            row.append(cell)
            cell = ""
        elif ch == "\n":
            row.append(cell.removesuffix("\r"))
            rows.append(row)
            row, cell = [], ""
        else:
            cell += ch
        i += 1
    if cell or row:
        row.append(cell.removesuffix("\r"))
        rows.append(row)
    if quoted:
        raise ValueError("The file has an unclosed quote mark.")
    if not rows:
        return []
    head, body = rows[0], rows[1:]
    return [{h.strip(): (r[i] if i < len(r) else "").strip() for i, h in enumerate(head)} for r in body if any(c.strip() for c in r)]


# Our column → names an existing export might use for it.
COLUMNS = {
    "source_id": ["source id", "id", "employee id", "emp id", "candidate id", "profile id"],
    "role_title": ["role title", "job title", "title", "designation", "role", "position"],
    "headline": ["headline", "profile title"],
    "years_experience": ["years experience", "experience", "total experience", "years of experience", "exp"],
    "skills": ["skills", "skill set", "skillset", "key skills", "technologies"],
    "industries": ["industries", "industry", "domains", "domain"],
    "timezones": ["timezones", "time zones", "timezone", "shift", "client hours"],
    "availability": ["availability", "available", "notice period"],
    "highlights": ["highlights", "achievements", "key projects"],
    "published": ["published", "publish", "consent", "consented"],
}

_PERSONAL = re.compile(r"\b(name|email|e-mail|phone|mobile|contact|address|dob|birth|salary|ctc|rate|cost|passport|aadhaar|pan|linkedin)\b", re.I | re.A)


def availability_of(raw: str) -> str | None:
    s = norm(raw)
    if not s:
        return None
    if re.match(r"(yes|y|now|immediate|immediately|available|0)\b", s, re.A):
        return "immediate"
    m = re.search(r"\d+", s)
    if not m:
        return None
    n = int(m.group(0))
    days = n * 30 if "month" in s else n * 7 if "week" in s else n
    return "immediate" if days <= 3 else "2_weeks" if days <= 15 else "1_month" if days <= 31 else None


def contact_detail(text: str) -> str | None:
    """Anything that would let a buyer identify or contact the person directly."""
    if re.search(r"[\w.+-]+@[\w-]+\.\w+", text, re.A):
        return "an email address"
    if re.search(r"https?://|www\.|linkedin\.com", text, re.I):
        return "a link"
    if re.search(r"(?:\+?\d[\s().-]?){9,}", text, re.A):
        return "a phone number"
    return None


def role_id_for(title: str) -> str | None:
    """The catalogue role a job title belongs to, or None."""
    exact = next((r for r in ROLES if norm(r["title"]) == norm(title)), None)
    if exact:
        return exact["id"]
    top = search_roles(title, 1)
    return top[0].role["id"] if top and top[0].named else None


@dataclass
class ReadResult:
    profiles: list[ImportProfile] = field(default_factory=list)
    rejected: list[dict] = field(default_factory=list)
    # Columns not used. Personal ones are called out so nobody worries they were stored.
    ignored: list[dict] = field(default_factory=list)
    missing_published: bool = False


def _list(s: str) -> list[str]:
    return list(dict.fromkeys(x.strip() for x in re.split(r"[;|\n]|,(?!\d)", s) if x.strip()))


def read_profiles(csv_text: str) -> ReadResult:
    rows = parse_csv(csv_text)
    heads = list(rows[0].keys()) if rows else []

    def key(h: str) -> str:
        return norm(re.sub(r"[_-]+", " ", h))

    used: dict[str, str | None] = {}
    for col, names in COLUMNS.items():
        used[col] = next((h for n in names for h in heads if key(h) == n), None)
    missing = [c for c in ("source_id", "role_title", "years_experience", "skills") if rows and not used[c]]
    if missing:
        raise ValueError(f"Missing column{'s' if len(missing) > 1 else ''}: {', '.join(missing)}. Columns found: {', '.join(heads)}.")

    def get(r: dict, c: str) -> str:
        return r.get(used[c], "") if used[c] else ""

    out = ReadResult(
        ignored=[{"column": h, "personal": bool(_PERSONAL.search(key(h)))} for h in heads if h and h not in used.values()],
        missing_published=not used["published"],
    )
    seen: set[str] = set()
    for i, r in enumerate(rows):
        def reject(reason: str) -> None:
            out.rejected.append({"row": i + 2, "reason": reason})

        source_id = get(r, "source_id")
        role_title = re.sub(r"\s+", " ", get(r, "role_title"))
        skills = _list(get(r, "skills"))
        ym = re.search(r"\d+(\.\d+)?", get(r, "years_experience"))
        years = float(ym.group(0)) if ym else None
        if not source_id:
            reject("no ID")
            continue
        if source_id in seen:
            reject(f"ID {source_id} appears twice")
            continue
        if not role_title:
            reject("no job title")
            continue
        if not skills:
            reject("no skills")
            continue
        if years is None or years > 60:
            reject("years of experience is not a number")
            continue

        headline = get(r, "headline") or f"{role_title}: {', '.join(skills[:3])}"
        highlights = [x.strip() for x in re.split(r"[;|\n]", get(r, "highlights")) if x.strip()]
        found = contact_detail(" \n ".join([role_title, headline, *skills, *highlights]))
        if found:
            reject(f"the text contains {found}")
            continue

        seen.add(source_id)
        out.profiles.append(
            ImportProfile(
                source_id=source_id,
                role_title=role_title,
                role_id=role_id_for(role_title),
                headline=headline[:160],
                years_experience=years,
                skills=skills,
                industries=_list(get(r, "industries")),
                timezone_overlap=list(dict.fromkeys(canonical_timezone(t) for t in _list(get(r, "timezones")))),
                availability=availability_of(get(r, "availability")),
                highlights=[h[:200] for h in highlights],
                published=bool(re.fullmatch(r"yes|y|true|1|published", get(r, "published"), re.I)),
            )
        )
    return out
