"""
Role catalogue, hiring-process text and sample profiles, loaded from talent/data/*.json.

PLACEHOLDER CONTENT. Every fact the assistant repeats about VE must come from an approved catalogue.
These entries are a draft: recruiting must review the roles, and sales and legal the process text,
before any listing is submitted. Never add prices, rates, discounts or free-trial wording.
"""

import json
from pathlib import Path

DATA = Path(__file__).resolve().parent / "data"


def _load(name: str):
    return json.loads((DATA / name).read_text(encoding="utf-8"))


_catalogue = _load("catalogue.json")
ROLES: list[dict] = _catalogue["roles"]
SENIORITY_YEARS: dict[str, dict] = _catalogue["seniority_years"]
ROLE_IDS: list[str] = [r["id"] for r in ROLES]
SENIORITY = ["junior", "mid", "senior"]

PROCESS: dict = _load("process.json")
ENGAGEMENT_IDS: list[str] = [m["id"] for m in PROCESS["engagement_models"]]

# Invented profiles, served only until a real profile is published. None describes a real person.
SAMPLE_EXPERTS: list[dict] = _load("samples.json")

_BY_ID = {r["id"]: r for r in ROLES}


def get_role(role_id: str | None) -> dict | None:
    return _BY_ID.get(role_id) if role_id else None
