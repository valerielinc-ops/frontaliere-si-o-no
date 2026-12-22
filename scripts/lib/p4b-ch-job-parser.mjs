#!/usr/bin/env node
/**
 * p4b ag job parser — Fetcher and job builder.
 *
 * Source: https://www.p4b.ch/jobs
 *
 * The parsing lives in p34b-agency-parser.mjs, shared with the sister agency.
 *
 * Exports the functions required by the crawler template:
 *   - fetchAllP4bChJobs()  — Fetch and parse all jobs
 *   - isP4bChJob()         — Match jobs belonging to this company
 *   - isTrustedDomain()    — Validate URLs belong to this company
 */
import { createAgencyParser } from './p34b-agency-parser.mjs';

export const P4B_CH_KEY = 'p4b-ch';
export const P4B_CH_COMPANY_NAME = 'p4b ag';
export const P4B_CH_COMPANY_DOMAIN = 'p4b.ch';

const parser = createAgencyParser({
  key: P4B_CH_KEY,
  name: P4B_CH_COMPANY_NAME,
  domain: P4B_CH_COMPANY_DOMAIN,
  careerUrl: 'https://www.p4b.ch/jobs',
  servicePages: ['/jobs/jobsuche-im-urlaub'],
});

export const isTrustedDomain = parser.isTrustedDomain;
export const isP4bChJob = parser.isCompanyJob;
export const extractP4bChDetailFields = parser.extractAgencyDetailFields;
export const isP4bChExpectedDetailFilter = parser.isExpectedDetailFilter;
export const fetchAllP4bChJobs = parser.fetchAllJobs;
