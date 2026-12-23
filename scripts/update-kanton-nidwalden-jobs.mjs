#!/usr/bin/env node
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runStandardCrawlerPipeline } from './lib/crawler-template.mjs';
import {
  fetchAllKantonNidwaldenJobs,
  isKantonNidwaldenJob,
  isTrustedDomain,
  KANTON_NIDWALDEN_KEY,
  KANTON_NIDWALDEN_EMPLOYER,
} from './lib/kanton-nidwalden-job-parser.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
runStandardCrawlerPipeline({
  companyKey: KANTON_NIDWALDEN_KEY,
  companyLabel: KANTON_NIDWALDEN_EMPLOYER.name,
  root: path.resolve(__dirname, '..'),
  fetchJobs: fetchAllKantonNidwaldenJobs,
  isCompanyJob: isKantonNidwaldenJob,
  isTrustedDomain,
  defaultSourceLang: 'de',
}).catch((err) => { console.error(`❌ Kanton Nidwalden crawler failed: ${err?.message || err}`); process.exit(1); });
