"""Normalising text and reading skills, time zones and industries out of what a buyer typed."""

import re
from functools import lru_cache

from .catalogue import ROLES


def norm(s: str) -> str:
    """Lower-case and collapse whitespace."""
    return re.sub(r"\s+", " ", s.lower()).strip()


@lru_cache(maxsize=8192)
def _phrase_re(phrase_norm: str) -> re.Pattern:
    return re.compile(rf"(?<![a-z0-9]){re.escape(phrase_norm)}(?![a-z0-9])", re.I)


def contains_phrase(text: str, phrase: str) -> bool:
    """True when `phrase` appears in `text` as a whole word or phrase."""
    return _phrase_re(norm(phrase)).search(norm(text)) is not None


# Other spellings buyers use, mapped to the catalogue's skill name.
SKILL_SYNONYMS: dict[str, str] = {
    "reactjs": "React", "react.js": "React",
    "node": "Node.js", "nodejs": "Node.js", "node js": "Node.js", "react js": "React", "next js": "Next.js", "vue js": "Vue.js",
    "nextjs": "Next.js", "vue": "Vue.js", "vuejs": "Vue.js",
    "js": "JavaScript", "postgres": "PostgreSQL", "mysql": "MySQL",
    "k8s": "Kubernetes", "github actions": "GitHub Actions",
    "photoshop": "Adobe Photoshop", "illustrator": "Adobe Illustrator", "indesign": "Adobe InDesign",
    "premiere": "Adobe Premiere Pro", "premiere pro": "Adobe Premiere Pro", "after effects": "Adobe After Effects",
    "facebook ads": "Meta Ads", "instagram ads": "Meta Ads", "adwords": "Google Ads", "ga4": "Google Analytics",
    "quickbooks online": "QuickBooks", "qbo": "QuickBooks", "vat": "VAT returns",
    "html": "HTML/CSS", "css": "HTML/CSS", "asp.net": "ASP.NET Core", "ef core": "Entity Framework",
    "icd10": "ICD-10", "icd-10-cm": "ICD-10", "ar follow up": "AR follow-up",
    "gsuite": "Google Workspace", "g suite": "Google Workspace", "office 365": "Microsoft 365",
    "llm": "LLM APIs", "openai api": "LLM APIs", "claude api": "LLM APIs", "scraping": "Web scraping",
}

CATALOGUE_SKILLS = [s for r in ROLES for s in (*r["core_skills"], *r["optional_skills"])]

# Industry names too easily confused with the job itself to be read out of free text.
_INDUSTRY_WORDS_TO_SKIP = {"marketing", "research", "media", "design"}


class _Vocab:
    """Every skill and industry name in use. The profile pool adds its own through set_pool_vocab()."""

    skills: list[str] = sorted(dict.fromkeys(CATALOGUE_SKILLS), key=lambda s: -len(s))
    industries: list[str] = []
    by_norm: dict[str, str] = {}
    phrases: list[tuple[str, str]] = []


def _rebuild() -> None:
    by_norm: dict[str, str] = {}
    for s in _Vocab.skills:
        by_norm.setdefault(norm(s), s)
    _Vocab.by_norm = by_norm
    _Vocab.phrases = sorted([*((s, s) for s in _Vocab.skills), *SKILL_SYNONYMS.items()], key=lambda x: -len(x[0]))


_rebuild()


def set_pool_vocab(skills: list[str], industries: list[str]) -> None:
    seen: dict[str, str] = {}
    for s in (*CATALOGUE_SKILLS, *skills):
        if s.strip() and norm(s) not in seen:
            seen[norm(s)] = s.strip()
    _Vocab.skills = sorted(seen.values(), key=lambda s: -len(s))
    _Vocab.industries = sorted((i for i in dict.fromkeys(industries) if norm(i) not in _INDUSTRY_WORDS_TO_SKIP), key=lambda s: -len(s))
    _rebuild()


def canonical_skill(raw: str) -> str:
    """Map a skill the user typed to the catalogue's spelling, if known."""
    n = norm(raw)
    if n in SKILL_SYNONYMS:
        return SKILL_SYNONYMS[n]
    return _Vocab.by_norm.get(n) or raw.strip()


@lru_cache(maxsize=16384)
def _skill_re(phrase: str) -> re.Pattern:
    # One- and two-letter names ("C", "Go") must match the exact case, or they would hit ordinary words.
    if re.fullmatch(r"[A-Z][a-z]?", phrase):
        return re.compile(rf"(?<![A-Za-z0-9]){phrase}(?![A-Za-z0-9#+])")
    return re.compile(rf"(?<![a-z0-9]){re.escape(norm(phrase))}(?![a-z0-9])", re.I)


def detect_skills(text: str) -> list[str]:
    """
    Skills named in free text, using catalogue spellings. Longer names are read first and then removed,
    so "React Native" does not also count as "React".
    """
    found: dict[str, None] = {}
    rest = re.sub(r"\s+", " ", text)
    for phrase, skill in _Vocab.phrases:
        nxt = _skill_re(phrase).sub(" | ", rest)
        if nxt == rest:
            continue
        found[skill] = None
        rest = nxt
    return list(found)


def same_skill(a: str, b: str) -> bool:
    return norm(canonical_skill(a)) == norm(canonical_skill(b))


_TIMEZONE_PATTERNS = [
    (re.compile(r"\b(uk|united kingdom|london|gmt|bst|britain|england)\b", re.I | re.A), "UK"),
    (re.compile(r"\b(est|edt|eastern|new york|east coast|boston|toronto)\b", re.I | re.A), "US Eastern"),
    (re.compile(r"\b(pst|pdt|pacific|california|west coast|seattle|san francisco|los angeles)\b", re.I | re.A), "US Pacific"),
    (re.compile(r"\b(australia|sydney|melbourne|aest|brisbane)\b", re.I | re.A), "Australia"),
    (re.compile(r"\b(US|USA|United States)\b", re.A), "US"),
]

KNOWN_TIMEZONES = [tz for _, tz in _TIMEZONE_PATTERNS]


def detect_timezone(text: str) -> str | None:
    for pattern, tz in _TIMEZONE_PATTERNS:
        if pattern.search(text):
            return tz
    return None


def canonical_timezone(raw: str) -> str:
    if re.fullmatch(r"(us|usa|america|united states)", raw.strip(), re.I):
        return "US"
    return detect_timezone(raw) or raw.strip()


def detect_industry(text: str) -> str | None:
    return next((i for i in _Vocab.industries if contains_phrase(text, i)), None)


_STOPWORDS = set(
    "a an and are as at be but by for from has have i in is it me my need of on or our someone that the this to us we who will with want looking help hire person".split()
)


def tokens(text: str) -> list[str]:
    return [t for t in re.split(r"[^a-z0-9#+.]+", norm(text)) if len(t) > 2 and t not in _STOPWORDS]


def with_singulars(text: str) -> str:
    """ "python developers" becomes "python developers | python developer", so plurals match titles and aliases."""

    def single(m: re.Match) -> str:
        w = m.group(0)
        return w if re.search(r"(ss|us|is)$", w, re.I) else m.group(1)

    singular = re.sub(r"([a-z]{3,})s\b", single, text, flags=re.I | re.A)
    return f"{text} | {singular}"
