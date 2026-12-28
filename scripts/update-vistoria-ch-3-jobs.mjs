#!/usr/bin/env node
/**
 * Dedicated Vistoria Group crawler runner.
 *
 * Uses the standard crawler template with the Vistoria Group parser.
 * All fetch/parse logic lives in ./lib/vistoria-ch-3-job-parser.mjs.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runStandardCrawlerPipeline } from './lib/crawler-template.mjs';
import {
  fetchAllVistoriaCh3Jobs,
  isVistoriaCh3Job,
  isTrustedDomain,
  VISTORIA_CH_3_KEY,
  VISTORIA_CH_3_COMPANY_NAME,
} from './lib/vistoria-ch-3-job-parser.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

runStandardCrawlerPipeline({
  companyKey: VISTORIA_CH_3_KEY,
  companyLabel: VISTORIA_CH_3_COMPANY_NAME,
  root: ROOT,
  fetchJobs: fetchAllVistoriaCh3Jobs,
  isCompanyJob: isVistoriaCh3Job,
  isTrustedDomain,
  defaultSourceLang: 'de',
}).catch((err) => {
  console.error(`❌ Vistoria Group crawler failed: ${err?.message || err}`);
  process.exit(1);
});
