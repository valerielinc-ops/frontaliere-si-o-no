#!/usr/bin/env node
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runStandardCrawlerPipeline } from './lib/crawler-template.mjs';
import {
  fetchAllStadtThunJobs,
  isStadtThunJob,
  isTrustedDomain,
  STADT_THUN_KEY,
  STADT_THUN_EMPLOYER,
} from './lib/stadt-thun-job-parser.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
runStandardCrawlerPipeline({
  companyKey: STADT_THUN_KEY,
  companyLabel: STADT_THUN_EMPLOYER.name,
  root: path.resolve(__dirname, '..'),
  fetchJobs: fetchAllStadtThunJobs,
  isCompanyJob: isStadtThunJob,
  isTrustedDomain,
  defaultSourceLang: 'de',
}).catch((err) => { console.error(`❌ Stadt Thun crawler failed: ${err?.message || err}`); process.exit(1); });
