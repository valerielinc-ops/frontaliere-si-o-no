#!/usr/bin/env node
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runStandardCrawlerPipeline } from './lib/crawler-template.mjs';
import {
  fetchAllStadtZugJobs,
  isStadtZugJob,
  isTrustedDomain,
  STADT_ZUG_KEY,
  STADT_ZUG_EMPLOYER,
} from './lib/stadt-zug-job-parser.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
runStandardCrawlerPipeline({
  companyKey: STADT_ZUG_KEY,
  companyLabel: STADT_ZUG_EMPLOYER.name,
  root: path.resolve(__dirname, '..'),
  fetchJobs: fetchAllStadtZugJobs,
  isCompanyJob: isStadtZugJob,
  isTrustedDomain,
  defaultSourceLang: 'de',
}).catch((err) => { console.error(`❌ Stadt Zug crawler failed: ${err?.message || err}`); process.exit(1); });
