#!/usr/bin/env node
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runStandardCrawlerPipeline } from './lib/crawler-template.mjs';
import {
  fetchAllEtatDeGeneveJobs,
  isEtatDeGeneveJob,
  isTrustedDomain,
  ETAT_DE_GENEVE_KEY,
  ETAT_DE_GENEVE_EMPLOYER,
} from './lib/etat-de-geneve-job-parser.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
runStandardCrawlerPipeline({
  companyKey: ETAT_DE_GENEVE_KEY,
  companyLabel: ETAT_DE_GENEVE_EMPLOYER.name,
  root: path.resolve(__dirname, '..'),
  fetchJobs: fetchAllEtatDeGeneveJobs,
  isCompanyJob: isEtatDeGeneveJob,
  isTrustedDomain,
  defaultSourceLang: 'fr',
}).catch((err) => { console.error(`❌ État de Genève crawler failed: ${err?.message || err}`); process.exit(1); });
