#!/usr/bin/env node
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runStandardCrawlerPipeline } from './lib/crawler-template.mjs';
import {
  fetchAllStadtSchaffhausenJobs,
  isStadtSchaffhausenJob,
  isTrustedDomain,
  STADT_SCHAFFHAUSEN_KEY,
  STADT_SCHAFFHAUSEN_EMPLOYER,
} from './lib/stadt-schaffhausen-job-parser.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
runStandardCrawlerPipeline({
  companyKey: STADT_SCHAFFHAUSEN_KEY,
  companyLabel: STADT_SCHAFFHAUSEN_EMPLOYER.name,
  root: path.resolve(__dirname, '..'),
  fetchJobs: fetchAllStadtSchaffhausenJobs,
  isCompanyJob: isStadtSchaffhausenJob,
  isTrustedDomain,
  defaultSourceLang: 'de',
}).catch((err) => { console.error(`❌ Stadt Schaffhausen crawler failed: ${err?.message || err}`); process.exit(1); });
