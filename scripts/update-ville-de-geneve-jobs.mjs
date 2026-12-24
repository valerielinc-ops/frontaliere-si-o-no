#!/usr/bin/env node
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runStandardCrawlerPipeline } from './lib/crawler-template.mjs';
import {
  fetchAllVilleDeGeneveJobs,
  isVilleDeGeneveJob,
  isTrustedDomain,
  VILLE_DE_GENEVE_KEY,
  VILLE_DE_GENEVE_EMPLOYER,
} from './lib/ville-de-geneve-job-parser.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
runStandardCrawlerPipeline({
  companyKey: VILLE_DE_GENEVE_KEY,
  companyLabel: VILLE_DE_GENEVE_EMPLOYER.name,
  root: path.resolve(__dirname, '..'),
  fetchJobs: fetchAllVilleDeGeneveJobs,
  isCompanyJob: isVilleDeGeneveJob,
  isTrustedDomain,
  defaultSourceLang: 'fr',
}).catch((err) => { console.error(`❌ Ville de Genève crawler failed: ${err?.message || err}`); process.exit(1); });
