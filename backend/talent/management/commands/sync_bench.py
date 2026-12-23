"""
Loads the VE Bench Pool now. The server also refreshes by itself every BENCH_REFRESH_MINUTES.

    python manage.py sync_bench          refresh the profile table
    python manage.py sync_bench check    read and report, change nothing
"""

from collections import Counter

from django.core.management.base import BaseCommand, CommandError
from django.utils import timezone

from talent import conf
from talent.bench import refresh_bench
from talent.models import SyncState
from talent.pool import get_pool


class Command(BaseCommand):
    help = "Load the VE Bench Pool into the profile table (add 'check' to only report)."

    def add_arguments(self, parser):
        parser.add_argument("words", nargs="*", help="check: read and report, change nothing")
        parser.add_argument("--check", action="store_true", help="read and report, change nothing")

    def handle(self, *args, **opts):
        words = set(opts["words"])
        unknown = words - {"check"}
        if unknown:
            raise CommandError(f"Unknown option: {', '.join(sorted(unknown))}")
        check = opts["check"] or "check" in words
        try:
            r = refresh_bench(save=not check)
        except Exception as err:
            raise CommandError(f"Stopped, nothing was changed: {err}") from None

        m = r["mapped"]
        out = self.stdout.write
        out(f"Bench Pool: {r['records']} records. Bench {m.counts['bench']}, assigned {m.counts['assigned']}, other {m.counts['other']}.")
        out(f"Shown to buyers: {r['shown']}{' (assigned people included)' if conf.bench()['INCLUDE_ASSIGNED'] else ' (bench only)'}.")
        for reason, n in m.skipped.items():
            out(f"  Skipped {n}: {reason}")
        shown = [p for p in m.profiles if p.published]

        def tally(f):
            return ", ".join(f"{k} {n}" for k, n in Counter(f(p) or "not listed" for p in shown).most_common())

        out(f"Availability: {tally(lambda p: p.availability)}")
        out(f"Hours: {tally(lambda p: ' + '.join(p.timezone_overlap))}")
        out(f"Main specialisms: {', '.join(tally(lambda p: p.role_title).split(', ')[:25])}")
        out(f"Without a written profile (it named the person or held contact details): {sum(1 for p in shown if not p.highlights)}")
        if check:
            out("Check only: nothing was changed.")
            return
        s = r["saved"]
        msg = f"Bench Pool: {r['records']} records, {r['shown']} shown ({s['added']} added, {s['updated']} updated, {s['unpublished']} removed)."
        SyncState.objects.update_or_create(key="bench", defaults={"last_attempt": timezone.now(), "last_success": timezone.now(), "last_result": msg})
        pool = get_pool()
        out(f"Saved: {s['added']} added, {s['updated']} updated, {s['unpublished']} removed. Buyers see {len(pool.profiles)} profiles from the {'Bench Pool' if pool.source == 'live' else 'samples'}.")
