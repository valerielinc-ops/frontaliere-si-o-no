#!/usr/bin/env node
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runStandardCrawlerPipeline } from './lib/crawler-template.mjs';
import {
  PHILIP_MORRIS_EMPLOYER,
  PHILIP_MORRIS_KEY,
  fetchAllPhilipMorrisJobs,
  isPhilipMorrisJob,
  isPhilipMorrisTrustedDomain,
} from './lib/philip-morris-job-parser.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

runStandardCrawlerPipeline({
  companyKey: PHILIP_MORRIS_KEY,
  companyLabel: PHILIP_MORRIS_EMPLOYER.name,
  root: ROOT,
  fetchJobs: fetchAllPhilipMorrisJobs,
  isCompanyJob: isPhilipMorrisJob,
  isTrustedDomain: isPhilipMorrisTrustedDomain,
  defaultSourceLang: 'en',
}).catch((error) => {
  console.error(`❌ Philip Morris crawler failed: ${error?.message || error}`);
  process.exit(1);
});
