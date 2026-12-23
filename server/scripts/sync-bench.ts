/**
 * Loads the VE Bench Pool now. The server also does this by itself when BP_API_KEY is set.
 *
 *   npm run sync-bench          refresh the profile database
 *   npm run sync-bench check    read and report, change nothing
 */
import { config } from "../src/config.js";
import { refreshBench } from "../src/db/bench.js";
import { closeTalentDb, getPool } from "../src/db/talent.js";
import { scriptArgs } from "./args.js";

try {
  const check = scriptArgs(["check"]).flags.has("check");
  const r = await refreshBench({ save: !check });
  const { counts, profiles, skipped } = r.mapped;
  console.log(`Bench Pool: ${r.records} records. Bench ${counts.bench}, assigned ${counts.assigned}, other ${counts.other}.`);
  console.log(`Shown to buyers: ${r.shown}${config.bench.includeAssigned ? " (assigned people included)" : " (bench only)"}.`);
  for (const [reason, n] of skipped) console.log(`  Skipped ${n}: ${reason}`);
  const shown = profiles.filter((p) => p.published);
  const tally = (f: (p: (typeof shown)[number]) => string | null) => {
    const m = new Map<string, number>();
    for (const p of shown) { const k = f(p) ?? "not listed"; m.set(k, (m.get(k) ?? 0) + 1); }
    return [...m].sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}`).join(", ");
  };
  console.log(`Availability: ${tally((p) => p.availability)}`);
  console.log(`Hours: ${tally((p) => p.timezone_overlap.join(" + ") || null)}`);
  console.log(`Main specialisms: ${tally((p) => p.role_title).split(", ").slice(0, 25).join(", ")}`);
  console.log(`Without a written profile (it named the person or held contact details): ${shown.filter((p) => !p.highlights.length).length}`);
  console.log("Not saved: names, emails, employee IDs, photos, videos, managers and hours data.");
  if (check) console.log("Check only: nothing was changed.");
  else console.log(`Saved to ${config.talentDb}: ${r.saved!.added} added, ${r.saved!.updated} updated, ${r.saved!.unpublished} removed. Buyers see ${getPool().profiles.length} profiles from the ${getPool().source === "live" ? "Bench Pool" : "samples"}.`);
} catch (err) {
  console.error(`Stopped, nothing was changed: ${err instanceof Error ? err.message : String(err)}`);
  process.exitCode = 1;
} finally {
  closeTalentDb();
}
