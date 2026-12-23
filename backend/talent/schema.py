"""
Checks tool arguments against the tools' JSON Schemas (the small subset they use), and drops unknown keys.
Messages follow the style of the original server, e.g. "Too big: expected number to be <=10 at limit".
"""

import json
import re


class InvalidArguments(Exception):
    pass


def _check(value, s: dict, where: str) -> None:
    t = s.get("type")
    at = f" at {where}" if where else ""
    if t == "string":
        if not isinstance(value, str):
            raise InvalidArguments(f"Invalid input: expected string, received {_kind(value)}{at}")
        if "minLength" in s and len(value) < s["minLength"]:
            raise InvalidArguments(f"Too small: expected string to have >={s['minLength']} characters{at}")
        if "maxLength" in s and len(value) > s["maxLength"]:
            raise InvalidArguments(f"Too big: expected string to have <={s['maxLength']} characters{at}")
        if "pattern" in s and not re.search(s["pattern"], value):
            raise InvalidArguments(f"Invalid {'email address' if s.get('format') == 'email' else 'string'}{at}")
    elif t in ("integer", "number"):
        if isinstance(value, bool) or not isinstance(value, (int, float)) or (t == "integer" and not float(value).is_integer()):
            raise InvalidArguments(f"Invalid input: expected {'int' if t == 'integer' else 'number'}, received {_kind(value)}{at}")
        if "minimum" in s and value < s["minimum"]:
            raise InvalidArguments(f"Too small: expected number to be >={s['minimum']}{at}")
        if "maximum" in s and value > s["maximum"]:
            raise InvalidArguments(f"Too big: expected number to be <={s['maximum']}{at}")
    elif t == "boolean":
        if not isinstance(value, bool):
            raise InvalidArguments(f"Invalid input: expected boolean, received {_kind(value)}{at}")
    elif t == "array":
        if not isinstance(value, list):
            raise InvalidArguments(f"Invalid input: expected array, received {_kind(value)}{at}")
        if "maxItems" in s and len(value) > s["maxItems"]:
            raise InvalidArguments(f"Too big: expected array to have <={s['maxItems']} items{at}")
        for i, item in enumerate(value):
            _check(item, s.get("items", {}), f"{where}.{i}" if where else str(i))
    if "enum" in s and value not in s["enum"]:
        raise InvalidArguments(f"Invalid option: expected one of {'|'.join(json.dumps(x) for x in s['enum'])}{at}")


def _kind(v) -> str:
    if v is None:
        return "null"
    if isinstance(v, bool):
        return "boolean"
    if isinstance(v, (int, float)):
        return "number"
    if isinstance(v, str):
        return "string"
    if isinstance(v, list):
        return "array"
    return "object"


def validate(arguments, schema: dict) -> dict:
    """Returns the known arguments, or raises InvalidArguments."""
    if arguments is None:
        arguments = {}
    if not isinstance(arguments, dict):
        raise InvalidArguments(f"Invalid input: expected object, received {_kind(arguments)}")
    props = schema.get("properties", {})
    for name in schema.get("required", []):
        if arguments.get(name) is None:
            kind = props.get(name, {}).get("type", "value")
            raise InvalidArguments(f"Invalid input: expected {kind}, received undefined at {name}")
    out = {}
    for name, value in arguments.items():
        if name not in props or value is None:
            continue
        _check(value, props[name], name)
        out[name] = value
    return out
