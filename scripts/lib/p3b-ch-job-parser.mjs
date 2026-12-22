#!/usr/bin/env node
/**
 * p3b ag job parser — Fetcher and job builder.
 *
 * Source: https://www.p3b.ch/jobs
 *
 * The parsing lives in p34b-agency-parser.mjs, shared with the sister agency.
 *
 * Exports the functions required by the crawler template:
 *   - fetchAllP3bChJobs()  — Fetch and parse all jobs
 *   - isP3bChJob()         — Match jobs belonging to this company
 *   - isTrustedDomain()    — Validate URLs belong to this company
 */
import { createAgencyParser } from './p34b-agency-parser.mjs';

export const P3B_CH_KEY = 'p3b-ch';
export const P3B_CH_COMPANY_NAME = 'p3b ag';
export const P3B_CH_COMPANY_DOMAIN = 'p3b.ch';

const parser = createAgencyParser({
  key: P3B_CH_KEY,
  name: P3B_CH_COMPANY_NAME,
  domain: P3B_CH_COMPANY_DOMAIN,
  careerUrl: 'https://www.p3b.ch/jobs',
  servicePages: ['/jobs/jobsuche-im-urlaub', '/jobs/einstieg-ins-berufsleben'],
  poolPages: ['/jobs/gesucht-informatiker-innen'],
});

export const isTrustedDomain = parser.isTrustedDomain;
export const isP3bChJob = parser.isCompanyJob;
export const extractP3bChDetailFields = parser.extractAgencyDetailFields;
export const isP3bChExpectedDetailFilter = parser.isExpectedDetailFilter;
export const fetchAllP3bChJobs = parser.fetchAllJobs;
