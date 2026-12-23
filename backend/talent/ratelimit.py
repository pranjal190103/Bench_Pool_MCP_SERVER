"""Sliding-window rate limits, kept in Django's cache (the database), so every worker process shares them."""

import hashlib
import time

from django.core.cache import cache


class RateLimiter:
    def __init__(self, name: str, limit: int, window_seconds: int):
        self.name, self.limit, self.window = name, limit, window_seconds

    def hit(self, key: str, now: float | None = None) -> bool:
        """Records a hit and returns False when the key is over its limit."""
        now = time.time() if now is None else now
        ck = f"rl:{self.name}:{hashlib.sha256(key.encode('utf-8')).hexdigest()[:32]}"
        recent = [t for t in (cache.get(ck) or []) if now - t < self.window]
        if len(recent) >= self.limit:
            cache.set(ck, recent, self.window)
            return False
        recent.append(now)
        cache.set(ck, recent, self.window)
        return True
