#!/usr/bin/env node
/**
 * Dedicated Stadt Zürich (municipal administration) crawler runner.
 *
 * Uses the standard crawler template with the Stadt Zürich parser.
 * All fetch/parse logic lives in ./lib/stadt-zuerich-job-parser.mjs.
 *
 * NOT to be confused with `update-zurich-jobs.mjs` (Zurich Insurance Group —
 * a completely different, unrelated company).
 */
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { runStandardCrawlerPipeline } from './lib/crawler-template.mjs';
import {
  fetchStadtZuerichJobsForRun,
  isStadtZuerichJob,
  isTrustedDomain,
  STADT_ZUERICH_KEY,
  STADT_ZUERICH_COMPANY_NAME,
} from './lib/stadt-zuerich-job-parser.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function readPreviousReceipt() {
  const file = path.join(ROOT, 'data/jobs-crawler-summaries/by-crawler', `${STADT_ZUERICH_KEY}.json`);
  try {
    return JSON.parse(readFileSync(file, 'utf8')).fetchReceipt;
  } catch (error) {
    if (error?.code === 'ENOENT') return undefined;
    throw error;
  }
}

runStandardCrawlerPipeline({
  companyKey: STADT_ZUERICH_KEY,
  companyLabel: STADT_ZUERICH_COMPANY_NAME,
  root: ROOT,
  fetchJobs: ({ existingJobs }) => fetchStadtZuerichJobsForRun({
    previousReceipt: readPreviousReceipt(),
    existingJobs,
  }),
  preserveExistingOnIncompleteDetail: true,
  isCompanyJob: isStadtZuerichJob,
  isTrustedDomain,
  defaultSourceLang: 'de',
}).catch((err) => {
  console.error(`❌ Stadt Zürich crawler failed: ${err?.message || err}`);
  process.exit(1);
});
