#!/usr/bin/env node
/**
 * One-time migration of the fast-lane state (ciJobsFastPublishState): lets the
 * next discovery take out of the queue the offers that since their publish differ
 * only in fields no fast-lane page shows (deadline, slug history). The proof is
 * the stored fingerprint itself, see backfillPublishedContent. Idempotent, and
 * safe while the publisher runs: both sides write in Firestore transactions.
 *
 * The published content comes from the dataset as it was assembled at the commit
 * of the publish. Most entries date from the bootstrap of 2026-12-20, c07d8ad5260.
 * In a checkout with the slices of that commit in data/jobs/by-crawler/:
 *   node scripts/assemble-jobs-dataset.mjs --projection-only --no-summaries
 * then, from any checkout:
 *   npx tsx scripts/backfill-jobs-fast-content.mjs --past=<jobs.json>[,<jobs.json>] [--write]
 *
 * Raw slices are not enough: the assembly rewrites locality, canton, postal code
 * and quality score of about half the offers. Without `--write` it only counts;
 * `leaving_queue` needs a run of the publisher with this version first.
 */
import { normalizeListingIdentity } from "../services/jobBoardInventory.ts";
import { backfillPublishedContent } from "./lib/jobs-fast-publish-state.mjs";
import { readJsonFile } from "./lib/read-large-json.mjs";

const past = process.argv.find((arg) => arg.startsWith("--past="))?.slice("--past=".length);
const files = (past || "").split(",").filter(Boolean);
if (files.length === 0) throw new Error("--past=<jobs.json>[,<jobs.json>] is required");
const write = process.argv.includes("--write");

function* versions() {
  for (const file of files) {
    const data = readJsonFile(file);
    for (const job of Array.isArray(data) ? data : data?.jobs || [])
      yield normalizeListingIdentity(job);
  }
}

const { published, proven, leavingQueue } = await backfillPublishedContent(versions(), { write });
console.log(
  `[jobs-fast-content] mode=${write ? "write" : "dry-run"} published=${published} proven=${proven} leaving_queue=${leavingQueue}`,
);
process.exit(0);
