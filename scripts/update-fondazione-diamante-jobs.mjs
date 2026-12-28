#!/usr/bin/env node
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runStandardCrawlerPipeline } from './lib/crawler-template.mjs';
import {
  FONDAZIONE_DIAMANTE_EMPLOYER,
  FONDAZIONE_DIAMANTE_KEY,
  fetchAllFondazioneDiamanteJobs,
  isFondazioneDiamanteJob,
  isFondazioneDiamanteTrustedDomain,
} from './lib/fondazione-diamante-job-parser.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

runStandardCrawlerPipeline({
  companyKey: FONDAZIONE_DIAMANTE_KEY,
  companyLabel: FONDAZIONE_DIAMANTE_EMPLOYER.name,
  root: ROOT,
  fetchJobs: fetchAllFondazioneDiamanteJobs,
  isCompanyJob: isFondazioneDiamanteJob,
  isTrustedDomain: isFondazioneDiamanteTrustedDomain,
  defaultSourceLang: 'it',
}).catch((error) => {
  console.error(`❌ Fondazione Diamante crawler failed: ${error?.message || error}`);
  process.exit(1);
});
