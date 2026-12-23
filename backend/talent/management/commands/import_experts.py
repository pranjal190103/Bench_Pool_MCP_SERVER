"""
Loads profiles from a CSV file.

    python manage.py import_experts experts.csv          add and update
    python manage.py import_experts experts.csv sync     also hide people no longer in the file
    python manage.py import_experts experts.csv check    read the file and report, change nothing

A running server picks up the change on the next request.
"""

from pathlib import Path

from django.core.management.base import BaseCommand, CommandError

from talent.csv_import import read_profiles
from talent.pool import get_pool, import_profiles


class Command(BaseCommand):
    help = "Load profiles from a CSV file (add 'check' to only report, 'sync' to hide people no longer in it)."

    def add_arguments(self, parser):
        parser.add_argument("words", nargs="+", help="the CSV file, then optionally check or sync")
        parser.add_argument("--check", action="store_true")
        parser.add_argument("--sync", action="store_true")

    def handle(self, *args, **opts):
        files = [w for w in opts["words"] if w not in ("check", "sync")]
        check = opts["check"] or "check" in opts["words"]
        sync = opts["sync"] or "sync" in opts["words"]
        if len(files) != 1:
            raise CommandError('Give one CSV file: python manage.py import_experts "C:\\path\\experts.csv"')
        path = Path(files[0])
        out = self.stdout.write
        try:
            get_pool()  # loads skill names used to link job titles to catalogue roles
            r = read_profiles(path.read_text(encoding="utf-8-sig"))
        except (OSError, ValueError) as err:
            raise CommandError(f"Import failed, nothing was changed: {err}") from None

        published = sum(1 for p in r.profiles if p.published)
        out(f"Read {len(r.profiles)} usable profiles from {path}. {published} are marked published.")
        if r.rejected:
            out(f"Skipped {len(r.rejected)}:")
            for x in r.rejected[:20]:
                out(f"  row {x['row']}: {x['reason']}")
            if len(r.rejected) > 20:
                out(f"  and {len(r.rejected) - 20} more")
        personal = [x["column"] for x in r.ignored if x["personal"]]
        other = [x["column"] for x in r.ignored if not x["personal"]]
        if personal:
            out(f"Personal columns not stored: {', '.join(personal)}")
        if other:
            out(f"Other columns not used: {', '.join(other)}")
        if r.missing_published:
            out('There is no "published" column, so nobody will be shown. Add one, with yes for people who agreed to be listed.')

        if check:
            out("Check only: nothing was changed.")
            return
        if sync and not r.profiles:
            raise CommandError("Stopped: sync with no usable profiles would hide everyone. Nothing was changed.")
        n = import_profiles(r.profiles, sync=sync, source="csv")
        pool = get_pool()
        out(f"Saved: {n['added']} added, {n['updated']} updated, {n['unpublished']} hidden.")
        out(f"Buyers now see {len(pool.profiles)} real profiles. Samples are off." if pool.source == "live" else "No real profile is published yet, so buyers still see the samples.")
