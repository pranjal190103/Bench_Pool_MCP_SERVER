"""search_roles: rank catalogue roles against a free-text need."""

from dataclasses import dataclass

from .catalogue import ROLES
from .text import contains_phrase, detect_skills, tokens, with_singulars


@dataclass
class RoleMatch:
    role: dict
    score: float
    matched_on: list[str]
    named: bool  # the title or an alias was named, not just a skill


def search_roles(query: str, limit: int = 5) -> list[RoleMatch]:
    """
    Phrase hits on title, aliases and skills count most; loose word overlap with the summary and tasks
    breaks ties.
    """
    q = with_singulars(query)
    q_tokens = set(tokens(q))
    q_skills = set(detect_skills(query))
    results: list[RoleMatch] = []

    for role in ROLES:
        score = 0.0
        matched: dict[str, None] = {}

        def hit(phrase: str, weight: float) -> None:
            nonlocal score
            if contains_phrase(q, phrase):
                score += weight
                matched[phrase] = None

        def hit_skill(skill: str, weight: float) -> None:
            nonlocal score
            if skill in q_skills:
                score += weight
                matched[skill] = None

        hit(role["title"], 6)
        for a in role["aliases"]:
            hit(a, 4)
        for s in role["core_skills"]:
            hit_skill(s, 3)
        for s in role["optional_skills"]:
            hit_skill(s, 2)
        hit(role["family"], 1)

        body = set(tokens(" ".join([role["summary"], *role["typical_tasks"]])))
        score += 0.5 * sum(1 for t in q_tokens if t in body)

        if score >= 1:
            names = [role["title"], *role["aliases"]]
            results.append(RoleMatch(role, score, list(matched), any(a in matched for a in names)))

    return sorted(results, key=lambda m: -m.score)[:limit]
