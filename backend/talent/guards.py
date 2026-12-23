"""
Detects data that must never reach VE through the connector: government IDs, passwords and keys, payment
card numbers and patient information. Findings name the category only and never echo the value.
"""

import re

_A = re.A  # \b and \d as in the original JavaScript (ASCII only)


def _luhn_valid(digits: str) -> bool:
    total, double = 0, False
    for ch in reversed(digits):
        d = ord(ch) - 48
        if double:
            d *= 2
            if d > 9:
                d -= 9
        total += d
        double = not double
    return total % 10 == 0


def _payment_card(t: str) -> bool:
    for m in re.finditer(r"(?<!\d)(?:\d[ -]?){12,18}\d(?!\d)", t, _A):
        digits = re.sub(r"\D", "", m.group(0), flags=_A)
        if 13 <= len(digits) <= 19 and _luhn_valid(digits):
            return True
    return False


def _government_id(t: str) -> bool:
    return bool(
        re.search(r"\b\d{3}-\d{2}-\d{4}\b", t, _A)  # US SSN
        or re.search(r"\b(?![DFIQUV])[A-CEGHJ-PR-TW-Z](?![DFIQUVO])[A-CEGHJ-NPR-TW-Z] ?\d{2} ?\d{2} ?\d{2} ?[A-D]\b", t, re.I | _A)  # UK NI
        or re.search(r"(?<!\d)(?<!\d[ -])[2-9]\d{3} ?\d{4} ?\d{4}(?![ -]?\d)", t, _A)  # Aadhaar: exactly 12 digits
        or re.search(r"\b[A-Z]{5}\d{4}[A-Z]\b", t, _A)  # Indian PAN
    )


def _credential(t: str) -> bool:
    return bool(
        re.search(r"\b(password|passwd|pwd|passcode|api[ _-]?key|secret[ _-]?key|access[ _-]?token|login details)\b\s*(is|[:=])\s*\S+", t, re.I | _A)
        or re.search(r"\b(sk|pk)[-_](live|test)[-_][A-Za-z0-9]{8,}", t, _A)
        or re.search(r"\bAKIA[0-9A-Z]{16}\b", t, _A)
    )


def _patient(t: str) -> bool:
    return bool(
        re.search(r"\b(patient(?:'s)? (?:name|id)|mrn|medical record (?:number|no\.?))\s*[:#]\s*\S+", t, re.I | _A)
        or re.search(r"\b(d\.?o\.?b\.?|date of birth)\s*[:\-]?\s*\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}", t, re.I | _A)
    )


_CHECKS = [
    ("payment_card", "It looks like a payment card number.", _payment_card),
    ("government_id", "It looks like a government ID number (such as a US SSN, UK National Insurance number, Aadhaar or PAN).", _government_id),
    ("credential", "It looks like a password, API key or access token.", _credential),
    ("patient_information", "It looks like patient information (a name, record number or date of birth tied to a patient).", _patient),
]


def find_sensitive(*texts: str | None) -> list[dict]:
    joined = "\n".join(t for t in texts if t)
    return [{"category": c, "message": m} for c, m, test in _CHECKS if test(joined)]
