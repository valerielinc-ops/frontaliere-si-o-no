#!/usr/bin/env node
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runStandardCrawlerPipeline } from './lib/crawler-template.mjs';
import {
  fetchAllKantonLuzernJobs,
  isKantonLuzernJob,
  isTrustedDomain,
  KANTON_LUZERN_KEY,
  KANTON_LUZERN_EMPLOYER,
} from './lib/kanton-luzern-job-parser.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
runStandardCrawlerPipeline({
  companyKey: KANTON_LUZERN_KEY,
  companyLabel: KANTON_LUZERN_EMPLOYER.name,
  root: path.resolve(__dirname, '..'),
  fetchJobs: fetchAllKantonLuzernJobs,
  isCompanyJob: isKantonLuzernJob,
  isTrustedDomain,
  defaultSourceLang: 'de',
}).catch((err) => { console.error(`❌ Kanton Luzern crawler failed: ${err?.message || err}`); process.exit(1); });
