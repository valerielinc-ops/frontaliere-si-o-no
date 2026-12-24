#!/usr/bin/env node
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runStandardCrawlerPipeline } from './lib/crawler-template.mjs';
import {
  fetchAllKantonUriJobs,
  isKantonUriJob,
  isTrustedDomain,
  KANTON_URI_KEY,
  KANTON_URI_EMPLOYER,
} from './lib/kanton-uri-job-parser.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
runStandardCrawlerPipeline({
  companyKey: KANTON_URI_KEY,
  companyLabel: KANTON_URI_EMPLOYER.name,
  root: path.resolve(__dirname, '..'),
  fetchJobs: fetchAllKantonUriJobs,
  isCompanyJob: isKantonUriJob,
  isTrustedDomain,
  defaultSourceLang: 'de',
}).catch((err) => { console.error(`❌ Kanton Uri crawler failed: ${err?.message || err}`); process.exit(1); });
