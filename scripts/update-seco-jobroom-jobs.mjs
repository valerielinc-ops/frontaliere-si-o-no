#!/usr/bin/env node
/**
 * job-room.ch crawler runner. Fetch, filters and the run counters live in
 * ./lib/seco-jobroom-job-parser.mjs.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runStandardCrawlerPipeline } from './lib/crawler-template.mjs';
import { readExpiredSlice } from './lib/expired-jobs-archive.mjs';
import recovery from '../data/seco-jobroom-recovery-2026-12-04.json' with { type: 'json' };
import {
  fetchAllSecoJobroomJobs,
  resyncStoredSecoLanguages,
  validateReconciledSecoSnapshot,
  isSecoJobroomJob,
  isTrustedDomain,
  SECO_JOBROOM_KEY,
  SECO_JOBROOM_COMPANY_NAME,
} from './lib/seco-jobroom-job-parser.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

runStandardCrawlerPipeline({
  companyKey: SECO_JOBROOM_KEY,
  companyLabel: SECO_JOBROOM_COMPANY_NAME,
  root: ROOT,
  fetchJobs: ({ existingJobs }) => {
    const now = new Date();
    const recoveryRows = now.getTime() < Date.parse(recovery.retryUntil) ? recovery.rows : [];
    const archiveRows = recoveryRows.length ? readExpiredSlice(SECO_JOBROOM_KEY) : [];
    return fetchAllSecoJobroomJobs({ root: ROOT, now, existingJobs, recoveryRows, archiveRows });
  },
  validateAuthoritativeSnapshot: validateReconciledSecoSnapshot,
  isCompanyJob: isSecoJobroomJob,
  isTrustedDomain,
  prepareExistingJobs: resyncStoredSecoLanguages,
  defaultSourceLang: 'de',
}).catch((err) => {
  console.error(`❌ ${SECO_JOBROOM_COMPANY_NAME} crawler failed: ${err?.message || err}`);
  process.exit(1);
});
