"""Seniority and engagement model read from free text."""

import re


def infer_seniority(text: str) -> str | None:
    years = re.search(r"(\d{1,2})\s*\+?\s*(?:years?|yrs?)", text, re.I)
    if years:
        n = int(years.group(1))
        return "senior" if n >= 6 else "mid" if n >= 3 else "junior"
    if re.search(r"\b(senior|lead(?!s?[- ]gen)|principal)\b", text, re.I | re.A):
        return "senior"
    if re.search(r"\b(junior|entry[- ]level|graduate|trainee)\b", text, re.I | re.A):
        return "junior"
    if re.search(r"\b(mid[- ]level|intermediate)\b", text, re.I | re.A):
        return "mid"
    return None


def infer_engagement(text: str) -> str | None:
    if re.search(r"\b(part[- ]time|half[- ]day|20 ?(?:hours|hrs))\b", text, re.I | re.A):
        return "part_time"
    if re.search(r"\b(full[- ]time|dedicated|40 ?(?:hours|hrs)|9 ?to ?5)\b", text, re.I | re.A):
        return "full_time"
    if re.search(r"\b(one[- ]off|project basis|fixed scope|short project)\b", text, re.I | re.A):
        return "project"
    return None
