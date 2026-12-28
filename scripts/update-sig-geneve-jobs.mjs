#!/usr/bin/env node
/** Dedicated SIG Genève SuccessFactors jobs2web crawler runner. */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runStandardCrawlerPipeline } from './lib/crawler-template.mjs';
import {
  fetchAllSigGeneveJobs,
  isSigGeneveJob,
  isSigGeneveTrustedDomain,
  SIG_GENEVE_KEY,
  SIG_GENEVE_EMPLOYER,
} from './lib/sig-geneve-job-parser.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

runStandardCrawlerPipeline({
  companyKey: SIG_GENEVE_KEY,
  companyLabel: SIG_GENEVE_EMPLOYER.name,
  root: ROOT,
  fetchJobs: fetchAllSigGeneveJobs,
  isCompanyJob: isSigGeneveJob,
  isTrustedDomain: isSigGeneveTrustedDomain,
  defaultSourceLang: 'fr',
}).catch((error) => {
  console.error(`❌ SIG Genève crawler failed: ${error?.message || error}`);
  process.exit(1);
});
