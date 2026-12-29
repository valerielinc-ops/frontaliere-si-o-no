#!/usr/bin/env node
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runStandardCrawlerPipeline } from './lib/crawler-template.mjs';
import {
  ELDORA_EMPLOYER,
  ELDORA_KEY,
  fetchAllEldoraJobs,
  isEldoraJob,
  isEldoraTrustedDomain,
} from './lib/eldora-job-parser.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

runStandardCrawlerPipeline({
  companyKey: ELDORA_KEY,
  companyLabel: ELDORA_EMPLOYER.name,
  root: ROOT,
  fetchJobs: fetchAllEldoraJobs,
  isCompanyJob: isEldoraJob,
  isTrustedDomain: isEldoraTrustedDomain,
  defaultSourceLang: 'fr',
}).catch((error) => {
  console.error(`❌ Eldora crawler failed: ${error?.message || error}`);
  process.exit(1);
});
