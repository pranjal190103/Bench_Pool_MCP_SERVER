"""Reads KEY=value settings files into the environment, without any extra package."""

import os
import re
from pathlib import Path

_LINE = re.compile(r"^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$")
_QUOTED = re.compile(r"""^(["'])(.*)\1$""")


def read_env_file(text: str) -> dict[str, str]:
    """KEY=value lines. Blank lines, lines of spaces and # comments are skipped; quotes around a value are removed."""
    out: dict[str, str] = {}
    for line in text.lstrip("\ufeff").splitlines():
        m = _LINE.match(line)
        if not m:
            continue
        q = _QUOTED.match(m.group(2))
        out[m.group(1)] = q.group(2) if q else re.sub(r"\s+#.*$", "", m.group(2))
    return out


def load_env_files(files: list[Path]) -> None:
    """Fills in variables from each file that exists. A variable already set in the environment wins."""
    for f in files:
        if f.is_file():
            for k, v in read_env_file(f.read_text(encoding="utf-8")).items():
                os.environ.setdefault(k, v)
