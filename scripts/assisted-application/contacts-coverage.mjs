#!/usr/bin/env node
/**
 * How often «Chi contattare in azienda» finds someone, measured on a list of employers before the switch goes on.
 *
 *   node scripts/assisted-application/contacts-coverage.mjs --file employers.json
 *
 * `employers.json`: an array of `{ "company": "...", "jobTitle": "...", "location": "...", "language": "it" }`
 * (only `company` is required; real employers, never candidates). It runs the real search and the real verification
 * (the source is opened and must name the person, the company and the role) as a dry run: no Firestore, no
 * message, nothing saved. It needs the Codex broker of a job or of the Swiss runner (`CODEX_AUTH_BROKER_SOCKET`).
 *
 * The report holds counts only: how many employers have at least one verified person, how many have none, and why
 * proposals were discarded. Never a name, a role or a link: this repository is public and so are CI logs.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { isInvokedDirectly } from '../lib/is-invoked-directly.mjs';
import { researchContacts } from '../../functions/src/applicationContactsResearch.js';
import { readPublicPage, officialPageReader, resolveEmployerDomain, searchPeopleWithCodex } from './lib/contacts.mjs';

/**
 * @param {Array<{company:string, jobUrl?:string, jobTitle?:string, location?:string, language?:string}>} employers
 */
export async function measureCoverage(employers, { search, readPage, makeOfficialReader = readPage === readPublicPage ? officialPageReader : () => null }) {
  const report = { employers: 0, withContact: 0, withoutContact: 0, failed: 0, people: 0, peopleBySource: { posting: 0, official_page: 0, broker: 0 }, employersBySource: { posting: 0, official_page: 0, broker: 0 }, rejected: {}, finalReasons: {}, byEmployer: {} };
  for (const employer of employers) {
    const company = String(employer?.company || '').trim();
    if (!company) continue;
    const key = createHash('sha256').update(company.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ')).digest('hex');
    if (Object.hasOwn(report.byEmployer, key)) continue;
    report.employers += 1;
    const employerDomain = await resolveEmployerDomain({ ...employer, companyName: company });
    const result = await researchContacts({
      order: { companyName: company, jobUrl: employer.jobUrl, jobId: employer.jobId, applyUrl: employer.applyUrl, jobTitle: employer.jobTitle || '', location: employer.location || '' },
      draft: { language: employer.language || 'it' },
      search, readPage, dryRun: true,
      employerDomain, readOfficialPage: makeOfficialReader(employerDomain),
    });
    const outcome = result.finalOutcome || { status: 'unknown' };
    report.byEmployer[key] = outcome;
    if (result.found > 0) {
      report.withContact += 1;
      report.employersBySource[outcome.source] += 1;
    } else {
      if (result.status === 'failed') report.failed += 1;
      else report.withoutContact += 1;
      report.finalReasons[outcome.status] = (report.finalReasons[outcome.status] || 0) + 1;
    }
    report.people += result.found;
    for (const { source, status } of result.outcomes || []) {
      if (status === 'found') report.peopleBySource[source] += 1;
    }
    for (const [reason, count] of Object.entries(result.rejected)) report.rejected[reason] = (report.rejected[reason] || 0) + count;
  }
  return report;
}

async function main() {
  const { values } = parseArgs({ options: { file: { type: 'string' } } });
  if (!values.file) throw new Error('usage: contacts-coverage.mjs --file employers.json');
  const employers = JSON.parse(readFileSync(values.file, 'utf8'));
  if (!Array.isArray(employers)) throw new Error('the file must hold an array of employers');
  const report = await measureCoverage(employers, { search: searchPeopleWithCodex(), readPage: readPublicPage });
  const share = report.employers ? Math.round((report.withContact / report.employers) * 100) : 0;
  console.log(JSON.stringify({ ...report, coveragePercent: share }, null, 2));
}

if (isInvokedDirectly(import.meta.url)) main().catch(() => {
  console.error('[contacts-coverage] failed (expected --file with a JSON array of employers)');
  process.exitCode = 1;
});
