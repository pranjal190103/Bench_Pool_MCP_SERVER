"""The connector's settings (settings.VE), read at call time so tests can override them."""

from django.conf import settings

VERSION = "0.3.0"


def ve() -> dict:
    return settings.VE


def bench() -> dict:
    return settings.VE["BENCH"]


def email() -> dict:
    return settings.VE["EMAIL"]


def limits() -> dict:
    return settings.VE["LIMITS"]
