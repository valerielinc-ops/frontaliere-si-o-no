#!/usr/bin/env node
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runStandardCrawlerPipeline } from './lib/crawler-template.mjs';
import {
  fetchAllStadtWinterthurJobs,
  isStadtWinterthurJob,
  isTrustedDomain,
  STADT_WINTERTHUR_KEY,
  STADT_WINTERTHUR_EMPLOYER,
} from './lib/stadt-winterthur-job-parser.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
runStandardCrawlerPipeline({
  companyKey: STADT_WINTERTHUR_KEY,
  companyLabel: STADT_WINTERTHUR_EMPLOYER.name,
  root: path.resolve(__dirname, '..'),
  fetchJobs: fetchAllStadtWinterthurJobs,
  isCompanyJob: isStadtWinterthurJob,
  isTrustedDomain,
  defaultSourceLang: 'de',
}).catch((err) => { console.error(`❌ Stadt Winterthur crawler failed: ${err?.message || err}`); process.exit(1); });
