/**
 * «Neuenburg am Rhein» is in Germany. Filed under the canton of Neuchâtel by
 * its first word, it was shown as «Neuenburg am Rhein (NE)» and published as a
 * JobPosting in Neuchâtel, Switzerland.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SECTION_LEGACY_TI } from '../build-plugins/shared/cantonResolvers.mjs';
import { buildJobPostingSchema } from '../build-plugins/shared/jobPostingSchema';
import { formatJobLocation } from '../scripts/lib/job-location-display.mjs';

const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();

const germanRow = {
  id: 'fixture-neuenburg-1',
  slug: 'example',
  title: 'Quality Manager Logistics',
  company: 'Migros Gruppe',
  companyKey: 'migros-ticino',
  url: 'https://example.test/jobs/1',
  location: 'Neuenburg am Rhein',
  addressLocality: 'Neuenburg am Rhein',
  canton: 'NE',
  addressRegion: 'NE',
  postalCode: '2000',
  streetAddress: 'Neuenburg am Rhein',
  description: 'Aufbau der Qualitätsorganisation am neuen Logistikstandort, zusammen mit dem Team und dem Betrieb.',
  employmentType: 'FULL_TIME',
  postedDate: daysAgo(3),
  firstSeenAt: daysAgo(3),
  crawledAt: daysAgo(1),
};

const address = (locale: 'it' | 'en' | 'de' | 'fr', job: Record<string, unknown>) =>
  buildJobPostingSchema(job as Parameters<typeof buildJobPostingSchema>[0], {
    locale,
    url: 'https://frontaliereticino.ch/cerca-lavoro-neuchatel/example/',
  }).jobLocation.address;

describe('a work site abroad', () => {
  it.each(['it', 'en', 'de', 'fr'] as const)('publishes the German address in %s, with no Swiss canton', (locale) => {
    expect(address(locale, germanRow)).toEqual({
      '@type': 'PostalAddress',
      streetAddress: 'Hans-Buck-Straße 3',
      postalCode: '79395',
      addressLocality: 'Neuenburg am Rhein',
      addressRegion: 'BW',
      addressCountry: 'DE',
    });
  });

  it('names the country instead of a canton, in each language', () => {
    expect(formatJobLocation('Neuenburg am Rhein', 'NE', 'it')).toBe('Neuenburg am Rhein (Germania)');
    expect(formatJobLocation('Neuenburg am Rhein', 'NE', 'en')).toBe('Neuenburg am Rhein (Germany)');
    expect(formatJobLocation('Neuenburg am Rhein', 'NE', 'de')).toBe('Neuenburg am Rhein (Deutschland)');
    expect(formatJobLocation('Neuenburg am Rhein', 'NE', 'fr')).toBe('Neuenburg am Rhein (Allemagne)');
  });

  it('leaves Neuchâtel itself in Switzerland', () => {
    const swiss = { ...germanRow, location: 'Neuchâtel', addressLocality: 'Neuchâtel', streetAddress: 'Rue Exemple 1' };
    expect(address('it', swiss)).toMatchObject({ addressCountry: 'CH', addressRegion: 'NE', postalCode: '2000' });
    expect(formatJobLocation('Neuchâtel', 'NE', 'it')).toBe('Neuchâtel (NE)');
  });

  it('passes the deployed-page sample check, which reads the Swiss values the record still carries', () => {
    const schema = buildJobPostingSchema(germanRow as Parameters<typeof buildJobPostingSchema>[0], {
      locale: 'it',
      url: 'https://frontaliereticino.ch/cerca-lavoro-neuchatel/example/',
    });
    const root = mkdtempSync(join(tmpdir(), 'foreign-work-site-'));
    try {
      mkdirSync(join(root, 'data'));
      writeFileSync(join(root, 'data/jobs.json'), JSON.stringify([germanRow]));
      for (const [locale, section] of Object.entries(SECTION_LEGACY_TI)) {
        const dir = join(root, 'dist', locale === 'it' ? '' : locale, section as string, 'example');
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, 'index.html'), `<h1>Quality Manager Logistics</h1><script type="application/ld+json">${JSON.stringify(schema)}</script>`);
      }
      const result = spawnSync(process.execPath, [resolve('scripts/validate-jobs-rich-results-sample.mjs')], { cwd: root, encoding: 'utf8' });
      expect(result.status, result.stdout + result.stderr).toBe(0);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
