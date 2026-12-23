/**
 * Loads real profiles into the profile database.
 *
 *   npm run import "C:\path\experts.csv"        add and update
 *   npm run import "C:\path\experts.csv" sync   also hide people no longer in the file
 *   npm run import "C:\path\experts.csv" check  read the file and report, change nothing
 *
 * A running server picks up the change on the next request.
 */
import { readFileSync } from "node:fs";
import { config } from "../src/config.js";
import { readProfiles } from "../src/db/import.js";
import { closeTalentDb, getPool, importProfiles } from "../src/db/talent.js";
import { scriptArgs } from "./args.js";

const { flags, rest } = scriptArgs(["check", "sync"]);
const [file] = rest;
const check = flags.has("check");
const sync = flags.has("sync");
if (!file || rest.length > 1) {
  console.error('Give one CSV file: npm run import "C:\\path\\experts.csv"');
  process.exit(1);
}

try {
  getPool(); // Loads skill names used to link job titles to catalogue roles.
  const r = readProfiles(readFileSync(file, "utf8"));
  const published = r.profiles.filter((p) => p.published).length;
  console.log(`Read ${r.profiles.length} usable profiles from ${file}. ${published} are marked published.`);
  if (r.rejected.length) {
    console.log(`Skipped ${r.rejected.length}:`);
    for (const x of r.rejected.slice(0, 20)) console.log(`  row ${x.row}: ${x.reason}`);
    if (r.rejected.length > 20) console.log(`  and ${r.rejected.length - 20} more`);
  }
  const personal = r.ignored.filter((x) => x.personal).map((x) => x.column);
  const other = r.ignored.filter((x) => !x.personal).map((x) => x.column);
  if (personal.length) console.log(`Personal columns not stored: ${personal.join(", ")}`);
  if (other.length) console.log(`Other columns not used: ${other.join(", ")}`);
  if (r.missingPublished) console.log('There is no "published" column, so nobody will be shown. Add one, with yes for people who agreed to be listed.');

  if (check) console.log("Check only: nothing was changed.");
  else if (sync && !r.profiles.length) {
    console.error("Stopped: sync with no usable profiles would hide everyone. Nothing was changed.");
    process.exitCode = 1;
  } else {
    const n = importProfiles(r.profiles, { sync });
    const pool = getPool();
    console.log(`Saved to ${config.talentDb}: ${n.added} added, ${n.updated} updated, ${n.unpublished} hidden.`);
    console.log(pool.source === "live" ? `Buyers now see ${pool.profiles.length} real profiles. Samples are off.` : "No real profile is published yet, so buyers still see the samples.");
  }
} catch (err) {
  console.error(`Import failed, nothing was changed: ${err instanceof Error ? err.message : String(err)}`);
  process.exitCode = 1;
} finally {
  closeTalentDb();
}
