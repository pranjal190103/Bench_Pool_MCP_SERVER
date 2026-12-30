"""
find_experts: reads a plain-English request, scores every published profile out of 100 and returns the best.

Weights: role 35, skills 35, seniority 15, working hours 10, industry 5. A factor the buyer did not mention
gives half its points. Nobody is ever invented: no match returns an empty list and says so.
"""

import math
import re
from dataclasses import dataclass, field

from . import conf
from .catalogue import SENIORITY_YEARS, get_role
from .infer import infer_seniority
from .pool import Profile, get_pool
from .search import search_roles
from .text import canonical_skill, canonical_timezone, contains_phrase, detect_industry, detect_skills, detect_timezone, norm, same_skill

NOTICE = {
    "sample": "These are invented sample profiles for a demonstration, not real VE professionals. Say so when you show them. "
    "Real résumés are shared by a VE account manager after an enquiry.",
    "live": "These are real profiles from Virtual Employee's bench, with name, work email and employee ID. Full résumés are shared by a VE account manager after an enquiry. The buyer can start a trial from the card.",
}

AVAILABILITY_LABEL = {"immediate": "Available now", "part_time": "Available now, part-time", "2_weeks": "Available in about 2 weeks", "1_month": "Available in about a month"}
AVAILABILITY_ORDER = {"immediate": 0, "part_time": 1, "2_weeks": 2, "1_month": 3}
WEIGHTS = {"role": 35, "skills": 35, "seniority": 15, "timezone": 10, "industry": 5}

# Words that say nothing about which job is wanted.
FLUFF = set(
    (
        "an and or of the for in with to on at my our your we us me it is are be as am from by this that "
        "want need looking look hire hiring find get help someone somebody person people candidate one some any can who will work job role "
        "senior junior lead mid level operator specialist executive expert professional remote virtual experienced full part time"
    ).split()
)

SAME_WORD = {
    "engineer": "developer", "programmer": "developer", "coder": "developer", "dev": "developer",
    "drafter": "technician", "draftsman": "technician", "draughtsman": "technician",
    "accounting": "accountant", "ml": "ai", "ecommerce": "commerce",
}


def job_words(text: str) -> set[str]:
    """Reduces a title or request to comparable words: "Medical billing specialist" and "medical biller" both give {medical, bill}."""
    t = norm(text)
    t = re.sub(r"machine learning|artificial intelligence", "ai", t)
    t = t.replace("virtual assistant", "va")
    out = []
    for w in re.split(r"[^a-z0-9+#]+", t):
        if len(w) <= 1:
            continue
        if len(w) > 3 and re.search(r"[^su]s$", w):
            w = w[:-1]
        if w in FLUFF:
            continue
        w = SAME_WORD.get(w, w)
        out.append(re.sub(r"^(.{3,}?)(?:ing|er|or|ement|ment)$", r"\1", w))
    return set(out)


def title_options(title: str) -> list[set[str]]:
    """ "Accountant and bookkeeper" can be asked for by either name. Text in brackets is ignored."""
    plain = re.sub(r"\(.*?\)", " ", title)
    parts = re.split(r"\s+(?:and|or)\s+|[/,&|]", plain, flags=re.I)
    return [w for w in (job_words(x) for x in [plain, *parts]) if w]


def titles_of(p: Profile) -> list[str]:
    """Every job title a profile can be found by."""
    return [p.role_title, *(p.other_titles or [])]


def has_skill(p: Profile, wanted: str) -> bool:
    """Listed under that name, inside a longer skill ("Xero – cloud bookkeeping"), or in a job title ("SEO")."""
    return any(same_skill(s, wanted) or contains_phrase(s, wanted) for s in p.skills) or any(contains_phrase(t, wanted) for t in titles_of(p))


def titles_named_in(text: str, profiles: list[Profile]) -> tuple[list[str], int]:
    """Job titles in the pool that the text names, and how many words they matched on. The most specific win."""
    asked = job_words(text)
    words, titles = 0, []
    for title in dict.fromkeys(t for p in profiles for t in titles_of(p)):
        n = max([0, *(len(o) for o in title_options(title) if all(w in asked for w in o))])
        if not n:
            continue
        if n > words:
            words, titles = n, [title]
        elif n == words:
            titles.append(title)
    return titles, words


def titles_containing(text: str, profiles: list[Profile]) -> list[str]:
    """
    For when no title is named in full: titles that contain every job word asked for, so "mechanical engineer"
    finds a "Mechanical design engineer". One shared word such as "developer" is not enough.
    """
    every = [(t, job_words(t)) for t in dict.fromkeys(t for p in profiles for t in titles_of(p))]
    known = {w for _, ws in every for w in ws}
    asked = [w for w in job_words(text) if w in known]
    return [] if len(asked) < 2 else [t for t, ws in every if all(w in ws for w in asked)]


@dataclass
class RoleTarget:
    label: str
    role_id: str | None
    titles: set[str] = field(default_factory=set)
    role_ids: set[str] = field(default_factory=set)


def resolve_role(role_id: str | None, request: str | None, profiles: list[Profile]) -> RoleTarget | None:
    given = get_role(role_id)
    if given:
        return RoleTarget(given["title"], given["id"], set(), {given["id"]})
    if not request:
        return None

    titles, words = titles_named_in(request, profiles)
    # Catalogue roles add other names for the same job ("SEO expert", "iPhone app"), if at least as specific.
    named = []
    for m in search_roles(request, 3):
        hits = [a for a in [m.role["title"], *m.role["aliases"]] if a in m.matched_on]
        named.append((m.role, max([0, *(len(job_words(a)) for a in hits)])))
    named = sorted([x for x in named if x[1] > 0 and x[1] >= words], key=lambda x: -x[1])
    roles = [r for r, w in named if w == named[0][1]] if named else []
    if not titles and not roles:
        titles = titles_containing(request, profiles)
    if not titles and not roles:
        return None

    role_ids = list(dict.fromkeys(p.role_id for p in profiles if p.role_title in titles and p.role_id))
    for r in roles:
        if r["id"] not in role_ids:
            role_ids.append(r["id"])
    return RoleTarget(
        label=titles[0] if titles else roles[0]["title"],
        role_id=roles[0]["id"] if roles else (role_ids[0] if len(role_ids) == 1 else None),
        titles=set(titles),
        role_ids=set(role_ids),
    )


def _round(x: float) -> int:
    """Rounds halves up, like JavaScript's Math.round."""
    return math.floor(x + 0.5)


def score(p: Profile, c: dict, target: RoleTarget | None, role: float) -> dict:
    """`role` is how well the job fits: 1 the job asked for, 0.75 the same family, 0.7 the skills for a job nobody holds by that title."""
    reasons: list[str] = []
    gaps: list[str] = []
    points = 0.0

    # Someone with several specialisms is shown as the one asked for.
    title = (target and next((t for t in titles_of(p) if t in target.titles), None)) or p.role_title
    points += WEIGHTS["role"] * role
    if role >= 0.7:
        reasons.append(f"Works as: {title}")
    elif target:
        gaps.append(f"Different role ({title}); listed because the skills overlap")

    matched = [w for w in c["skills"] if has_skill(p, w)]
    missing = [w for w in c["skills"] if w not in matched]
    if c["skills"]:
        points += WEIGHTS["skills"] * (len(matched) / len(c["skills"]))
        if matched:
            reasons.append(f"Has {len(matched)} of {len(c['skills'])} requested skills: {', '.join(matched)}")
        if missing:
            gaps.append(f"No listed experience with {', '.join(missing)}")
    else:
        points += WEIGHTS["skills"] / 2

    if c["seniority"]:
        band = SENIORITY_YEARS[c["seniority"]]
        y = p.years_experience
        if y is None:
            points += WEIGHTS["seniority"] / 2
            gaps.append("Years of experience not listed; confirm with VE")
        elif y >= band["min"] and (band["max"] is None or y <= band["max"]):
            points += WEIGHTS["seniority"]
            reasons.append(f"{y} years' experience fits the {c['seniority']} band ({band['label']})")
        elif y > (band["max"] if band["max"] is not None else math.inf):
            points += WEIGHTS["seniority"] * 0.6
            gaps.append(f"{y} years' experience, more senior than the {band['label']} asked for")
        else:
            gaps.append(f"{y} years' experience, below the {band['label']} asked for")
    else:
        points += WEIGHTS["seniority"] / 2

    if c["timezone"]:
        tz = c["timezone"]
        # "US" on its own accepts any US zone.
        # Bench profiles name their actual shift; CSV and sample profiles only have regions.
        if any(t == tz or t.startswith(tz + " ") for t in p.timezone_overlap):
            points += WEIGHTS["timezone"]
            reasons.append(f"Shift {p.shift} overlaps {tz} hours" if p.shift else f"Already works hours that overlap with {tz}")
        elif p.shift:
            gaps.append(f"Shift {p.shift} overlaps {tz} hours by less than 4 hours")
        elif p.timezone_overlap:
            gaps.append(f"Has not yet worked {tz} hours (currently {', '.join(p.timezone_overlap)})")
        else:
            gaps.append(f"Shift timing not listed; check the {tz} overlap")
    else:
        points += WEIGHTS["timezone"] / 2

    if c["industry"]:
        if any(contains_phrase(i, c["industry"]) or contains_phrase(c["industry"], i) for i in p.industries):
            points += WEIGHTS["industry"]
            reasons.append(f"Has worked in {c['industry']}")
    else:
        points += WEIGHTS["industry"] / 2

    fit_score = _round(points)
    return {
        "profile_id": p.id,
        "headline": p.headline,
        "role_title": title,
        "years_experience": p.years_experience,
        "availability": AVAILABILITY_LABEL[p.availability] if p.availability else "Availability on request",
        "timezones": p.timezone_overlap,
        "shift": p.shift,
        "industries": p.industries,
        "skills": p.skills[:12],
        "fit_score": fit_score,
        "fit": "strong" if fit_score >= 80 else "good" if fit_score >= 60 else "partial",
        "reasons": reasons,
        "gaps": gaps,
        "skills_matched": matched,
        "skills_missing": missing,
        "highlights": p.highlights[:2],
        "name": p.name,
        "email": p.email,
        "employee_id": p.employee_id,
        "photo_url": p.photo_url,
    }


def find_experts(args: dict) -> dict:
    """Finds profiles for a plain-English request, with optional structured filters."""
    pool = get_pool()
    profiles = pool.profiles
    request = (args.get("request") or "").strip() or None
    target = resolve_role(args.get("role_id"), request, profiles)
    wanted = args.get("skills") or (detect_skills(request) if request else [])
    skills: list[str] = []
    for s in map(canonical_skill, wanted):
        if s and not any(same_skill(o, s) for o in skills):
            skills.append(s)

    seniority_in = args.get("seniority")
    tz_in = args.get("timezone")
    criteria = {
        "role": target.label if target else None,
        "role_id": target.role_id if target else None,
        "skills": skills,
        "seniority": None if seniority_in == "any" else (seniority_in or (infer_seniority(request) if request else None)),
        "timezone": None if (tz_in or "").lower() == "any" else ((canonical_timezone(tz_in) if tz_in else (request and detect_timezone(request))) or None),
        "industry": (args.get("industry") or "").strip() or (request and detect_industry(request)) or None,
        "available_now": bool(args.get("available_now", False)),
    }

    # With no job named, words shared with the title ("developer" in "WordPress developer") still put the right job first.
    asked = job_words(request) if request else set()
    title_words = {p.id: job_words(" ".join(titles_of(p))) for p in profiles}

    def shares(p: Profile) -> bool:
        return any(w in asked for w in title_words[p.id])

    any_shares = not target and any(shares(p) for p in profiles)
    # Last resort for wording that is in nobody's title or skill list: at least two words in common with the profile.
    loose = not target and not skills

    def overlap(p: Profile) -> int:
        return len([w for w in job_words(" ".join([*titles_of(p), p.headline, *p.skills])) if w in asked])

    # The job title asked for ranks above other jobs of the same kind: "customer support" before every assistant.
    family_fit = 0.75 if target and target.titles else 1
    scored = []
    for p in profiles:
        if target:
            role = 1 if any(t in target.titles for t in titles_of(p)) else family_fit if (p.role_id is not None and p.role_id in target.role_ids) else 0
        else:
            role = 0.5 if loose else (0.5 if any_shares and not shares(p) else 1)
        scored.append({"p": p, "role": role, "hits": sum(1 for w in skills if has_skill(p, w))})

    # Nobody works under the job asked for ("Python developer" when people are listed as backend developers):
    # people with the skills for it are the right people, not second best.
    if target and skills and not any(x["role"] >= 0.75 for x in scored):
        for x in scored:
            if x["hits"] / len(skills) >= 0.6:
                x["role"] = 0.7

    def qualifies(x: dict) -> bool:
        if target:
            return x["role"] >= 0.7 or (len(skills) > 0 and x["hits"] / len(skills) >= 0.6)
        if loose:
            return overlap(x["p"]) >= 2
        return x["hits"] / len(skills) >= 0.34

    chosen = [x for x in scored if qualifies(x)]
    if criteria["available_now"]:
        chosen = [x for x in chosen if x["p"].availability in ("immediate", "part_time")]
    # If anyone has the skills asked for, leave out people who have none of them.
    if any(x["hits"] > 0 for x in chosen):
        chosen = [x for x in chosen if x["hits"] > 0 or x["role"] >= 0.75]

    limit = min(max(args.get("limit") or 5, 1), 10)
    ranked = sorted(
        ((score(x["p"], criteria, target, x["role"]), AVAILABILITY_ORDER.get(x["p"].availability, 3)) for x in chosen),
        key=lambda t: (-t[0]["fit_score"], t[1], -(t[0]["years_experience"] or 0)),
    )
    matches = [m for m, _ in ranked[:limit]]

    base = {
        "request": request,
        "data_source": pool.source,
        "sample_data": pool.source == "sample",
        "notice": NOTICE[pool.source],
        "trial_url": conf.ve()["TRIAL_URL"],
        "criteria": criteria,
    }
    if matches:
        return {
            **base,
            "matches": matches,
            "total_found": len(chosen),
            "next_steps": [
                "Present these profiles with their main reasons and gaps. Do not add details that are not in this result.",
                "Offer to narrow by experience, working hours or skills, then call find_experts again.",
                "If the user wants résumés or an interview, collect their details and consent, then call submit_hiring_enquiry with the chosen profile_ids.",
            ],
        }
    titles = list(dict.fromkeys(p.role_title for p in profiles))[:40]
    return {
        **base,
        "matches": [],
        "total_found": 0,
        "message": (
            f"No published {target.label} profile meets these filters right now. VE may still be able to help: loosen the filters, or offer to send VE an enquiry."
            if target
            else "No profile matches this request. If it was vague, ask what kind of work the person will do and search again. Otherwise say VE has no matching profile. Never invent one."
        ),
        "next_steps": [f"Job titles with profiles: {', '.join(titles)}."],
    }
