"""build_role_brief: turns a vague hiring need into a structured brief, marking what was provided, inferred or suggested."""

import hashlib
import re

from .catalogue import PROCESS, SENIORITY_YEARS, get_role
from .find import titles_named_in
from .guards import find_sensitive
from .infer import infer_engagement, infer_seniority
from .pool import get_pool
from .search import search_roles
from .text import canonical_skill, canonical_timezone, detect_industry, detect_skills, detect_timezone, same_skill


def _title_for(role: dict | None, seniority: str | None) -> str:
    if not role:
        return "Role to be confirmed"
    prefix = "Senior" if seniority == "senior" else "Junior" if seniority == "junior" else ""
    if not prefix:
        return role["title"]
    # Lower-case an ordinary word ("Senior accountant") but not an acronym ("Senior UI/UX designer").
    t = role["title"]
    if re.match(r"[A-Z][a-z]", t):
        t = t[0].lower() + t[1:]
    return f"{prefix} {t}"


def _dedupe(items: list[str]) -> list[str]:
    out: list[str] = []
    for s in map(canonical_skill, items):
        if not any(same_skill(o, s) for o in out):
            out.append(s)
    return out


def _clip(s: str, limit: int) -> str:
    t = re.sub(r"\s+", " ", s).strip()
    return t if len(t) <= limit else t[: limit - 1].rstrip() + "…"


def _render(b: dict) -> str:
    role = f" ({b['role_title']})" if b["role_title"] and b["role_title"] != b["job_title"] else ""
    lines = [f"Role: {b['job_title']}{role}", f"Need: {b['need_summary']}"]
    if b["responsibilities"]:
        lines.append(f"Responsibilities: {'; '.join(b['responsibilities'])}")
    if b["must_have_skills"]:
        lines.append(f"Must-have skills: {', '.join(b['must_have_skills'])}")
    if b["nice_to_have_skills"]:
        lines.append(f"Nice to have: {', '.join(b['nice_to_have_skills'])}")
    if b["seniority"]:
        lines.append(f"Experience: {b['seniority']['level']} ({b['seniority']['years']})")
    if b["engagement_model"]:
        lines.append(f"Engagement: {b['engagement_model']['name']}")
    if b["timezone"]:
        lines.append(f"Working hours overlap: {b['timezone']}")
    if b["industry"]:
        lines.append(f"Industry: {b['industry']}")
    if b["start_date"]:
        lines.append(f"Start: {b['start_date']}")
    if b["team_context"]:
        lines.append(f"Team: {b['team_context']}")
    return "\n".join(lines)


def _fit_text(b: dict, limit: int = 2000) -> str:
    """Builds the brief text and trims the longest parts until it fits the enquiry limit."""
    text = _render(b)
    copy = {**b, "responsibilities": list(b["responsibilities"])}
    while len(text) > limit and len(copy["responsibilities"]) > 2:
        copy["responsibilities"].pop()
        text = _render(copy)
    if len(text) > limit:
        text = _render({**copy, "need_summary": _clip(copy["need_summary"], 400)})
    return text if len(text) <= limit else text[: limit - 1].rstrip() + "…"


def build_role_brief(a: dict) -> dict:
    need = a["need"].strip()
    origin: dict[str, str] = {}
    questions: list[str] = []
    warnings: list[str] = []

    # Role
    role = None
    ranked = search_roles(". ".join(x for x in [a.get("job_title"), need] if x), 4)
    # A job title that is in the profile pool but not in the catalogue, e.g. "Java developer".
    profiles = get_pool().profiles
    db_title = None
    if not (ranked and ranked[0].named):
        db_title = next((t for t in titles_named_in(need, profiles)[0] if all(p.role_title != t or not p.role_id for p in profiles)), None)
    if a.get("role_id"):
        role = get_role(a["role_id"])
        origin["role"] = "provided"
    elif db_title:
        origin["role"] = "inferred"
    elif ranked:
        role = ranked[0].role
        origin["role"] = "inferred"
        if len(ranked) > 1 and ranked[1].score >= ranked[0].score * 0.8:
            questions.append(f'The need could fit "{ranked[0].role["title"]}" or "{ranked[1].role["title"]}". Which is closer?')
    else:
        questions.append("Which kind of role is this? No role in the VE catalogue clearly matches the description yet.")
    others = [{"role_id": r.role["id"], "title": r.role["title"]} for r in ranked if r.role["id"] != (role or {}).get("id")][:3]

    # Skills
    detected = detect_skills(" ".join([need, a.get("job_title") or ""]))
    if a.get("must_have_skills"):
        must = _dedupe(a["must_have_skills"])
        origin["must_have_skills"] = "provided"
    elif detected:
        must = _dedupe(detected)
        origin["must_have_skills"] = "inferred"
    else:
        if role:
            must = role["core_skills"][:4]
        elif db_title:
            must = next(p for p in profiles if p.role_title == db_title).skills[:4]
        else:
            must = []
        origin["must_have_skills"] = "suggested"
        if role:
            questions.append(f"Which of these does the person need from day one: {', '.join(role['core_skills'])}?")

    if a.get("nice_to_have_skills"):
        nice = _dedupe(a["nice_to_have_skills"])
        origin["nice_to_have_skills"] = "provided"
    else:
        pool = [*detected, *((role or {}).get("core_skills") or []), *((role or {}).get("optional_skills") or [])]
        nice = [s for s in _dedupe(pool) if not any(same_skill(m, s) for m in must)][:4]
        origin["nice_to_have_skills"] = "suggested"

    # Responsibilities
    if a.get("responsibilities"):
        responsibilities = [_clip(r, 200) for r in a["responsibilities"]]
        origin["responsibilities"] = "provided"
    else:
        responsibilities = role["typical_tasks"][:4] if role else []
        origin["responsibilities"] = "suggested"
        if role:
            questions.append("Are the suggested responsibilities right? Add or remove any.")

    # Seniority, engagement, time zone, industry
    seniority = a.get("seniority") or infer_seniority(need)
    origin["seniority"] = "provided" if a.get("seniority") else "inferred" if seniority else "suggested"
    if not seniority:
        questions.append("How much experience is needed: 1–3, 3–6 or 6+ years?")

    engagement = a.get("engagement_model") or infer_engagement(need)
    origin["engagement_model"] = "provided" if a.get("engagement_model") else "inferred" if engagement else "suggested"
    if not engagement:
        questions.append("Full-time, part-time or a defined project?")

    tz = canonical_timezone(a["timezone"]) if a.get("timezone") else detect_timezone(need)
    origin["timezone"] = "provided" if a.get("timezone") else "inferred" if tz else "suggested"
    if not tz:
        questions.append("Which time zone should their working hours overlap with, and by how many hours?")

    industry = (a.get("industry") or "").strip() or detect_industry(need)
    origin["industry"] = "provided" if a.get("industry") else "inferred" if industry else "suggested"

    if not a.get("start_date"):
        questions.append("When should the person start?")
    if role:
        questions.extend(role["scoping_questions"])

    job_title = (a.get("job_title") or "").strip() or (not role and db_title) or _title_for(role, seniority)

    brief = {
        "brief_id": "",
        "role_id": role["id"] if role else None,
        "role_title": role["title"] if role else None,
        "job_title": job_title,
        "need_summary": _clip(need, 600),
        "responsibilities": responsibilities,
        "must_have_skills": must,
        "nice_to_have_skills": nice,
        "seniority": {"level": seniority, "years": SENIORITY_YEARS[seniority]["label"]} if seniority else None,
        "engagement_model": {"id": engagement, "name": next(m["name"] for m in PROCESS["engagement_models"] if m["id"] == engagement)} if engagement else None,
        "timezone": tz or None,
        "start_date": (a.get("start_date") or "").strip() or None,
        "industry": industry or None,
        "team_context": _clip(a["team_context"], 300) if a.get("team_context") else None,
        "field_origin": origin,
    }
    brief_text = _fit_text(brief)
    brief["brief_id"] = "brief_" + hashlib.sha256(brief_text.encode("utf-8")).hexdigest()[:10]

    sensitive = find_sensitive(need, a.get("team_context"), *(a.get("responsibilities") or []))
    if sensitive:
        warnings.append("Remove the sensitive details listed in sensitive_data before sharing this brief.")
    if role and role.get("data_note"):
        warnings.append(role["data_note"])

    return {
        "brief": brief,
        "brief_text": brief_text,
        "open_questions": list(dict.fromkeys(questions))[:8],
        "other_possible_roles": others,
        "warnings": warnings,
        "sensitive_data": sensitive,
        "next_steps": [
            "Show the brief to the user and fill the open questions they care about, then call build_role_brief again with their answers.",
            "Call find_experts with the brief's role_id and must_have_skills to see who fits.",
            "If the user wants VE to act on it, collect their details and call submit_hiring_enquiry with brief_text as role_brief, only after they approve.",
        ],
    }
