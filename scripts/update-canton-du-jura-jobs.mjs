#!/usr/bin/env node
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runStandardCrawlerPipeline } from './lib/crawler-template.mjs';
import {
  fetchAllCantonDuJuraJobs,
  isCantonDuJuraJob,
  isTrustedDomain,
  CANTON_DU_JURA_KEY,
  CANTON_DU_JURA_EMPLOYER,
} from './lib/canton-du-jura-job-parser.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
runStandardCrawlerPipeline({
  companyKey: CANTON_DU_JURA_KEY,
  companyLabel: CANTON_DU_JURA_EMPLOYER.name,
  root: path.resolve(__dirname, '..'),
  fetchJobs: fetchAllCantonDuJuraJobs,
  isCompanyJob: isCantonDuJuraJob,
  isTrustedDomain,
  defaultSourceLang: 'fr',
}).catch((err) => { console.error(`❌ Canton du Jura crawler failed: ${err?.message || err}`); process.exit(1); });
