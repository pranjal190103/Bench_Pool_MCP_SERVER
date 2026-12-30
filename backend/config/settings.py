"""
Django settings for the VE Talent Connector.

Every setting comes from the environment or from a .env file: first Talent-Poc/.env, then backend/.env.
A variable already set in the environment wins. See deploy/env.example for the full, commented list.
"""

import os
import secrets
from pathlib import Path

from .envfile import load_env_files

BASE_DIR = Path(__file__).resolve().parent.parent  # backend/
REPO_DIR = BASE_DIR.parent
load_env_files([REPO_DIR / ".env", BASE_DIR / ".env"])
env = os.environ


def env_bool(name: str, default: bool = False) -> bool:
    v = env.get(name, "").strip().lower()
    return default if not v else v in ("1", "true", "yes", "on")


def env_int(name: str, default: int) -> int:
    try:
        return int(env.get(name, "").strip() or default)
    except ValueError:
        return default


def env_list(name: str) -> list[str]:
    return [x.strip() for x in env.get(name, "").split(",") if x.strip()]


def path_setting(name: str, default: Path) -> Path:
    """A path from the environment. Relative paths are taken from the backend folder."""
    raw = env.get(name, "").strip()
    p = Path(raw) if raw else default
    return (p if p.is_absolute() else BASE_DIR / p).resolve()


DATA_DIR = path_setting("DATA_DIR", BASE_DIR / "data")
DATA_DIR.mkdir(parents=True, exist_ok=True)


def _secret_key() -> str:
    """DJANGO_SECRET_KEY, or one made on first start and kept in DATA_DIR."""
    if env.get("DJANGO_SECRET_KEY"):
        return env["DJANGO_SECRET_KEY"]
    f = DATA_DIR / ".django-secret-key"
    if not f.exists():
        f.write_text(secrets.token_urlsafe(50), encoding="utf-8")
        try:
            f.chmod(0o600)
        except OSError:
            pass
    return f.read_text(encoding="utf-8").strip()


SECRET_KEY = _secret_key()
DEBUG = env_bool("DJANGO_DEBUG")

# Host header check (DNS-rebinding protection): this machine, plus the public host name(s).
ALLOWED_HOSTS = ["localhost", "127.0.0.1", "[::1]", *env_list("ALLOWED_HOSTS")]
CSRF_TRUSTED_ORIGINS = [f"https://{h}" for h in env_list("ALLOWED_HOSTS")]

TRUST_PROXY = env_bool("TRUST_PROXY")
if TRUST_PROXY:
    SECURE_PROXY_SSL_HEADER = ("HTTP_X_FORWARDED_PROTO", "https")
    SESSION_COOKIE_SECURE = True
    CSRF_COOKIE_SECURE = True

INSTALLED_APPS = [
    "django.contrib.admin",
    "django.contrib.auth",
    "django.contrib.contenttypes",
    "django.contrib.sessions",
    "django.contrib.messages",
    "django.contrib.staticfiles",
    "talent",
]

MIDDLEWARE = [
    "django.middleware.security.SecurityMiddleware",
    "whitenoise.middleware.WhiteNoiseMiddleware",
    "django.contrib.sessions.middleware.SessionMiddleware",
    "django.middleware.common.CommonMiddleware",
    "django.middleware.csrf.CsrfViewMiddleware",
    "django.contrib.auth.middleware.AuthenticationMiddleware",
    "django.contrib.messages.middleware.MessageMiddleware",
    "django.middleware.clickjacking.XFrameOptionsMiddleware",
]

ROOT_URLCONF = "config.urls"
WSGI_APPLICATION = "config.wsgi.application"

TEMPLATES = [
    {
        "BACKEND": "django.template.backends.django.DjangoTemplates",
        "DIRS": [],
        "APP_DIRS": True,
        "OPTIONS": {
            "context_processors": [
                "django.template.context_processors.request",
                "django.contrib.auth.context_processors.auth",
                "django.contrib.messages.context_processors.messages",
            ],
        },
    },
]

# One SQLite file holds profiles, enquiries, the audit log and the shared rate-limit cache.
DATABASES = {
    "default": {
        "ENGINE": "django.db.backends.sqlite3",
        "NAME": path_setting("TALENT_DB", DATA_DIR / "talent.sqlite3"),
        "OPTIONS": {
            "timeout": 20,
            "transaction_mode": "IMMEDIATE",
            "init_command": "PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;",
        },
    }
}

# Rate limits are shared by every worker process through the database.
CACHES = {"default": {"BACKEND": "django.core.cache.backends.db.DatabaseCache", "LOCATION": "ve_cache"}}

DEFAULT_AUTO_FIELD = "django.db.models.BigAutoField"
LANGUAGE_CODE = "en-gb"
TIME_ZONE = "UTC"
USE_I18N = False
USE_TZ = True

STATIC_URL = "static/"
STATIC_ROOT = BASE_DIR / "staticfiles"  # filled by `manage.py collectstatic`; served by WhiteNoise (admin styles)
STATIC_ROOT.mkdir(exist_ok=True)

# MCP requests are small JSON documents.
DATA_UPLOAD_MAX_MEMORY_SIZE = 1_000_000

# Enquiry email over SMTP (Microsoft 365: smtp.office365.com, port 587, STARTTLS).
_smtp_port = env_int("SMTP_PORT", 587)
_smtp_auth = env.get("SMTP_AUTH", "").strip().lower() != "none"
EMAIL_BACKEND = "django.core.mail.backends.smtp.EmailBackend"
EMAIL_HOST = env.get("SMTP_HOST", "")
EMAIL_PORT = _smtp_port
EMAIL_HOST_USER = env.get("SMTP_USER", "") if _smtp_auth else ""
EMAIL_HOST_PASSWORD = env.get("SMTP_PASS", "") if _smtp_auth else ""
EMAIL_USE_SSL = _smtp_port == 465
EMAIL_USE_TLS = _smtp_port != 465 and not env_bool("SMTP_ALLOW_PLAIN")
EMAIL_TIMEOUT = 30

_email_to = env_list("ENQUIRY_EMAIL_TO")

# Everything the connector itself reads. Code uses talent.conf.ve(), so tests can override it.
VE = {
    "ACCESS_KEY": env.get("ACCESS_KEY") or None,
    "TRUST_PROXY": TRUST_PROXY,
    "SERVE_SAMPLES": env_bool("SERVE_SAMPLES", True),
    "AUDIT_LOG": env_bool("AUDIT_LOG", True),
    # Apply pending database migrations when the web server starts, so an update is "git pull" and a restart.
    "AUTO_MIGRATE": env_bool("AUTO_MIGRATE", True),
    "TRIAL_URL": env.get("TRIAL_URL") or "https://trials.virtualemployee.com/trial-setup",
    "UI_FILE": path_setting("UI_FILE", BASE_DIR / "talent" / "ui" / "studio.html"),
    "BENCH": {
        "URL": env.get("BENCH_POOL_API_URL") or "https://d4u8k6edt3njs.cloudfront.net/api/public-ppc/",
        "KEY": env.get("BP_API_KEY") or None,
        "REFRESH_MINUTES": env_int("BENCH_REFRESH_MINUTES", 30),
        "INCLUDE_ASSIGNED": env_bool("BENCH_INCLUDE_ASSIGNED"),
        "PHOTO_ORIGIN": env.get("BENCH_PHOTO_ORIGIN") or "https://nmprofiles.s3.amazonaws.com",
    },
    "EMAIL": {
        "TO": _email_to,
        "FROM": env.get("SMTP_FROM") or env.get("SMTP_USER") or (_email_to[0] if _email_to else ""),
        "ENABLED": bool(_email_to and EMAIL_HOST and (not _smtp_auth or (EMAIL_HOST_USER and EMAIL_HOST_PASSWORD))),
    },
    "LIMITS": {
        "REQUESTS_PER_MINUTE_PER_IP": env_int("RATE_RPM", 120),
        "ENQUIRIES_PER_HOUR_PER_IP": env_int("RATE_ENQ_IP_HOUR", 5),
        "ENQUIRIES_PER_DAY_PER_EMAIL": env_int("RATE_ENQ_EMAIL_DAY", 3),
    },
}

# Django admin (enquiries, audit log, profiles). Set ADMIN_URL to move it, or empty to turn it off.
ADMIN_URL = env.get("ADMIN_URL", "admin/").strip()

LOGGING = {
    "version": 1,
    "disable_existing_loggers": False,
    "formatters": {"plain": {"format": "%(asctime)s %(levelname)s %(name)s: %(message)s"}},
    "handlers": {"console": {"class": "logging.StreamHandler", "formatter": "plain"}},
    "loggers": {"talent": {"handlers": ["console"], "level": "INFO", "propagate": False}},
}
