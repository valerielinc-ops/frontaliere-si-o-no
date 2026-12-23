#!/usr/bin/env node
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runStandardCrawlerPipeline } from './lib/crawler-template.mjs';
import {
  fetchAllKantonBernJobs,
  isKantonBernJob,
  isTrustedDomain,
  KANTON_BERN_KEY,
  KANTON_BERN_EMPLOYER,
} from './lib/kanton-bern-job-parser.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
runStandardCrawlerPipeline({
  companyKey: KANTON_BERN_KEY,
  companyLabel: KANTON_BERN_EMPLOYER.name,
  root: path.resolve(__dirname, '..'),
  fetchJobs: fetchAllKantonBernJobs,
  isCompanyJob: isKantonBernJob,
  isTrustedDomain,
  defaultSourceLang: 'de',
}).catch((err) => { console.error(`❌ Kanton Bern crawler failed: ${err?.message || err}`); process.exit(1); });
