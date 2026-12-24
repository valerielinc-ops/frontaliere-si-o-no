#!/usr/bin/env node
/**
 * One-time migration of the fast-lane state (ciJobsFastPublishState). Since #23105
 * the lane runs cleanup-jobs.mjs after the assembly, as the full deploy does. That
 * step sets the retranslation flags of every offer and rewrites some slugs and
 * texts, so without a migration every published offer would return to the queue.
 * See backfillPublishedContent for the proof. Idempotent, and safe while the
 * publisher runs: both sides write in Firestore transactions.
 *
 * Every past dataset is a pair: as assembled, and after the cleanup. In a full
 * checkout of a commit the lane published (newest first; most entries date from
 * the bootstrap of 2026-12-20, c07d8ad5260), without credentials:
 *   node scripts/assemble-jobs-dataset.mjs --stats --no-summaries
 *   cp data/jobs.json assembled.json
 *   GITHUB_SHA=local GITHUB_RUN_ID=0 GITHUB_RUN_ATTEMPT=0 JOBS_SKIP_URL_VALIDATION=1 \
 *     node scripts/cleanup-jobs.mjs
 *   cp data/jobs.json cleaned.json
 * then, from any checkout:
 *   npx tsx scripts/backfill-jobs-fast-content.mjs \
 *     --past=<assembled.json>:<cleaned.json>[,<assembled.json>:<cleaned.json>] \
 *     --deployed-before=<ISO start of the last successful full deploy> [--write]
 *
 * After a new pay estimator (#23171) both files of the pair are cleaned datasets of
 * the same commit, <old-pay.json>:<new-pay.json>, one that already has the new
 * estimator. Run the steps above in two copies of that checkout; in the copy of
 * <old-pay.json>, put the previous estimator back before the assembly:
 *   git show <commit of the new estimator>^:scripts/lib/salary-estimation.mjs \
 *     > scripts/lib/salary-estimation.mjs
 *
 * The assembler can open GitHub issues: run it with a `gh` that fails first in
 * PATH. Without `--write` this script only counts.
 */
import { buildActiveJobPathOwners, localizedActiveJobSlug } from "../build-plugins/shared/activeJobPageSelection.ts";
import { resolveJobCanton } from "../build-plugins/shared/cantonSection.ts";
import { takesPublicAdminSlug } from "../build-plugins/shared/publicAdminPaths.ts";
import { buildCanonicalJobDetailPath } from "../build-plugins/shared/jobDetailPath.ts";
import { compareActiveJobsByStableOrder } from "../build-plugins/jobsSeoPagesPlugin.ts";
import { isListingInventoryJob, normalizeListingIdentity } from "../services/jobBoardInventory.ts";
import { activeJobLivenessExclusionReason } from "./lib/active-job-liveness.mjs";
import { isFixtureJob } from "./lib/fixture-data-filter.mjs";
import { backfillPublishedContent, fastPublishJobId } from "./lib/jobs-fast-publish-state.mjs";
import { dedupeListingInventoryById } from "./lib/listing-inventory-identity.mjs";
import { readJsonFile } from "./lib/read-large-json.mjs";
import { canonicalPathsForFastLaneJob } from "./publish-jobs-fast.mjs";

const option = (name) =>
  process.argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3) || "";
const pairs = option("past").split(",").filter(Boolean).map((pair) => pair.split(":"));
const deployedBeforeMs = Date.parse(option("deployed-before"));
if (pairs.length === 0 || pairs.some((pair) => pair.length !== 2 || !pair[0] || !pair[1]))
  throw new Error("--past=<assembled.json>:<cleaned.json>[,...] is required");
if (!Number.isFinite(deployedBeforeMs)) throw new Error("--deployed-before=<ISO date> is required");
const write = process.argv.includes("--write");

/** Offers and paths exactly as publish-jobs-fast.mjs selects them. */
function laneOffers(file) {
  const data = readJsonFile(file);
  const jobs = dedupeListingInventoryById(
    (Array.isArray(data) ? data : data.jobs)
      .filter((job) => activeJobLivenessExclusionReason(job) === null)
      .filter((job) => !isFixtureJob(job))
      .filter((job) => isListingInventoryJob(job))
      .map((job) => normalizeListingIdentity(job))
      .filter((job) => Boolean(job.slug) && !takesPublicAdminSlug(job))
      .sort(compareActiveJobsByStableOrder),
  );
  const pathOwners = buildActiveJobPathOwners(
    jobs,
    ["it", "en", "de", "fr"],
    resolveJobCanton,
    localizedActiveJobSlug,
  );
  const helpers = { buildCanonicalJobDetailPath, resolveJobCanton, pathOwners };
  return new Map(
    jobs.map((job) => [fastPublishJobId(job), { job, paths: canonicalPathsForFastLaneJob(job, helpers) }]),
  );
}

function* versions() {
  for (const [assembled, cleaned] of pairs) {
    const preparedById = laneOffers(cleaned);
    for (const [id, published] of laneOffers(assembled)) {
      const prepared = preparedById.get(id);
      // Dropped by the cleanup: discovery removes it, or queues its new form.
      if (prepared) yield { id, published, prepared };
    }
  }
}

const counts = await backfillPublishedContent(versions(), { deployedBeforeMs, write });
console.log(
  `[jobs-fast-content] mode=${write ? "write" : "dry-run"} ` +
    Object.entries(counts).map(([name, count]) => `${name}=${count}`).join(" "),
);
process.exit(0);
