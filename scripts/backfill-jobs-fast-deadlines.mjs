#!/usr/bin/env node
/**
 * One-time migration of the fast-lane state (ciJobsFastPublishState): takes out of
 * the queue the offers whose only change since their publish is `validThrough`.
 * The older deadlines come from the crawler slices of past commits; the proof is
 * the published fingerprint itself (see backfillPublishedDeadlines). Idempotent.
 *
 * It needs a clone with history and the assembled dataset:
 *   node scripts/assemble-jobs-dataset.mjs
 *   npx tsx scripts/backfill-jobs-fast-deadlines.mjs --ref=c07d8ad5260 [--write]
 *
 * `--ref` takes a comma-separated list: the slices as they were when the entries
 * were published (c07d8ad5260 is the bootstrap of 2026-12-20). Without `--write`
 * it only counts.
 */
import { execFileSync } from "node:child_process";
import { normalizeListingIdentity } from "../services/jobBoardInventory.ts";
import { backfillPublishedDeadlines, fastPublishJobId } from "./lib/jobs-fast-publish-state.mjs";
import { readJsonFile } from "./lib/read-large-json.mjs";

const SLICES = "data/jobs/by-crawler/";
const option = (name) =>
  process.argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
const git = (...args) =>
  execFileSync("git", args, { encoding: "utf8", maxBuffer: 1 << 30 });
const rowsOf = (data) => (Array.isArray(data) ? data : data?.jobs || []);

const refs = (option("ref") || "").split(",").filter(Boolean);
if (refs.length === 0) throw new Error("--ref=<commit>[,<commit>] is required");
const write = process.argv.includes("--write");

const deadlines = new Map();
for (const ref of refs) {
  const files = git("ls-tree", "-r", "--name-only", ref, SLICES).split("\n")
    .filter((file) => file.endsWith(".json"));
  if (files.length === 0) throw new Error(`no crawler slices at ${ref}`);
  for (const file of files) {
    for (const job of rowsOf(JSON.parse(git("show", `${ref}:${file}`)))) {
      const id = fastPublishJobId(job);
      if (!id || !job.validThrough) continue;
      if (!deadlines.has(id)) deadlines.set(id, new Set());
      deadlines.get(id).add(job.validThrough);
    }
  }
}

const jobs = rowsOf(readJsonFile(option("jobs") || "data/jobs.json"))
  .map((job) => normalizeListingIdentity(job));
const { legacy, proven } = await backfillPublishedDeadlines(
  jobs, (id) => [...(deadlines.get(id) || [])], { write },
);
console.log(
  `[jobs-fast-deadlines] mode=${write ? "write" : "dry-run"} jobs=${jobs.length} changed_legacy_entries=${legacy} deadline_only=${proven}`,
);
process.exit(0);
