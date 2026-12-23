#!/usr/bin/env node
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runStandardCrawlerPipeline } from './lib/crawler-template.mjs';
import {
  fetchAllKantonAppenzellArJobs,
  isKantonAppenzellArJob,
  isTrustedDomain,
  KANTON_APPENZELL_AR_KEY,
  KANTON_APPENZELL_AR_EMPLOYER,
} from './lib/kanton-appenzell-ausserrhoden-job-parser.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
runStandardCrawlerPipeline({
  companyKey: KANTON_APPENZELL_AR_KEY,
  companyLabel: KANTON_APPENZELL_AR_EMPLOYER.name,
  root: path.resolve(__dirname, '..'),
  fetchJobs: fetchAllKantonAppenzellArJobs,
  isCompanyJob: isKantonAppenzellArJob,
  isTrustedDomain,
  defaultSourceLang: 'de',
}).catch((err) => { console.error(`❌ Kanton Appenzell Ausserrhoden crawler failed: ${err?.message || err}`); process.exit(1); });
