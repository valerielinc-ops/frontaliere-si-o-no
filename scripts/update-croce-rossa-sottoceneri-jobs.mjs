#!/usr/bin/env node
import { exitCrawlerOnError, runStandardCrawlerPipeline } from './lib/crawler-template.mjs';
import { EMPLOYERS, fetchEmployerJobs } from './lib/ticino-employers-job-parser.mjs';

const companyKey = 'croce-rossa-sottoceneri';
const config = EMPLOYERS[companyKey];

runStandardCrawlerPipeline({
  companyKey,
  companyLabel: config.name,
  fetchJobs: () => fetchEmployerJobs(companyKey),
  isCompanyJob: (job) => job.companyKey === companyKey,
  isTrustedDomain: (url) => {
    try {
      return new URL(url).origin === new URL(config.url).origin;
    } catch {
      return false;
    }
  },
  defaultSourceLang: config.lang || 'it',
  preserveExistingSlugs: true,
}).catch((error) => exitCrawlerOnError(error, companyKey));
