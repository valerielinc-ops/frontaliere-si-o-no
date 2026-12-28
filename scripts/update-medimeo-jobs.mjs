#!/usr/bin/env node
/**
 * Dedicated Medimeo AG crawler runner.
 *
 * Uses the standard crawler template with the Medimeo AG parser.
 * All fetch/parse logic lives in ./lib/medimeo-job-parser.mjs.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { copySpecFetchMetadata } from './lib/prospector/spec-crawler.mjs';
import { prepareMedimeoWorkplaceHolds, restoreConfirmedMedimeoWorkplaceRows } from './lib/medimeo-workplace-hold.mjs';
import { isWorkplaceVerificationHeld } from './lib/translation-publication-hold.mjs';
import { runStandardCrawlerPipeline } from './lib/crawler-template.mjs';
import {
  fetchAllMedimeoJobs,
  isMedimeoJob,
  isTrustedDomain,
  MEDIMEO_KEY,
  MEDIMEO_COMPANY_NAME,
} from './lib/medimeo-job-parser.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

let workplaceEvidence;
runStandardCrawlerPipeline({
  companyKey: MEDIMEO_KEY,
  companyLabel: MEDIMEO_COMPANY_NAME,
  root: ROOT,
  async fetchJobs({ existingJobs }) {
    workplaceEvidence = undefined;
    const fetched = await fetchAllMedimeoJobs({
      onWorkplaceEvidence: (evidence) => { workplaceEvidence = evidence; },
    });
    const stored = prepareMedimeoWorkplaceHolds(existingJobs, workplaceEvidence);
    const incoming = restoreConfirmedMedimeoWorkplaceRows(stored, fetched, workplaceEvidence);
    const observedUrls = new Set(incoming.map(({ url }) => url));
    const releasedUrls = new Set(incoming.filter((row) => row.workplaceVerificationHold === null).map(({ url }) => url));
    const holds = stored.filter((row) => isWorkplaceVerificationHeld(row) && !releasedUrls.has(row.url)
      && (observedUrls.has(row.url) || workplaceEvidence?.unresolved.includes(row.url)));
    const heldUrls = new Set(holds.map(({ url }) => url));
    return copySpecFetchMetadata([...incoming.filter(({ url }) => !heldUrls.has(url)), ...holds], fetched);
  },
  prepareExistingJobs: (jobs) => prepareMedimeoWorkplaceHolds(jobs, workplaceEvidence),
  isCompanyJob: isMedimeoJob,
  isTrustedDomain,
  defaultSourceLang: 'de',
}).catch((err) => {
  console.error(`❌ Medimeo AG crawler failed: ${err?.message || err}`);
  process.exit(1);
});
