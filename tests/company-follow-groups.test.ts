/**
 * Following an employer published under two names — «chi segue coop segue
 * entrambi» (owner, 2026-10-05), one employer since 2027-01-01.
 *
 * The Coop crawler writes «Coop» on half of its ads and «Coop Genossenschaft»
 * on the other half. The second name is now a declared alias of the first
 * (build-plugins/shared/brandCanonicalMap.mjs), but follows saved before keep
 * the key `coop-genossenschaft`: these tests pin every point where a follow is
 * matched, deduplicated or looked up.
 */
import { describe, expect, it } from 'vitest';
import { canonicalCompanyProfileSlug } from '../build-plugins/shared/companyProfileSlug.mjs';
import { buildAlertProfile, scoreJobForAlert } from '@/services/jobAlertMatching.mjs';
import { buildRecipientSections } from '../scripts/send-company-alerts.mjs';
import { findCompanyAlertForKey } from '@/services/jobAlertService';
import { rankEmployerSuggestions } from '@/services/employerSuggestions';

const NOW = Date.now();
const hoursAgo = (h: number) => new Date(NOW - h * 3600_000).toISOString();

const alertDoc = (id: string, slug: string, extra: Record<string, unknown> = {}) => ({
  id,
  ref: { id: `ref-${id}` },
  email: 'a@b.ch',
  locale: 'it',
  frequency: 'immediate',
  specificCompanyKey: slug,
  ...extra,
});
const jobDoc = (id: string, company: string, ageHours = 1) => ({
  id,
  title: `Verkäufer:in ${id}`,
  company,
  companyKey: 'coop-ticino',
  location: 'Lugano',
  canton: 'TI',
  firstSeenAt: hoursAgo(ageHours),
  url: `https://frontaliereticino.ch/lavoro/${id}/`,
});
const pinProfile = (slug: string) => buildAlertProfile(
  { keywords: [], locations: [], sectors: [], contractTypes: [], cantonFilter: null, specificCompanyKey: slug },
  {},
);

describe('one employer, two display names', () => {
  it('gives both names the same page, and leaves the other Coop formats alone', () => {
    for (const name of ['Coop', 'Coop Genossenschaft', 'coop-genossenschaft']) {
      expect(canonicalCompanyProfileSlug(name, 'coop-ticino')).toBe('coop');
    }
    for (const [name, slug] of [['Coop City', 'coop-city'], ['Coop Ristorante', 'coop-ristorante'], ['Coop Pronto AG', 'coop-pronto-ag']]) {
      expect(canonicalCompanyProfileSlug(name, 'coop-ticino')).toBe(slug);
    }
  });
});

describe('matcher: following either Coop slug matches both display names', () => {
  it.each(['coop', 'coop-genossenschaft'])('pin %s', (slug) => {
    const profile = pinProfile(slug);
    expect(scoreJobForAlert(jobDoc('j1', 'Coop'), profile)).toBeGreaterThan(0);
    expect(scoreJobForAlert(jobDoc('j2', 'Coop Genossenschaft'), profile)).toBeGreaterThan(0);
    // Same crawler key, different employer label: still not followed.
    expect(scoreJobForAlert(jobDoc('j3', 'Coop City'), profile)).toBe(0);
    expect(scoreJobForAlert({ ...jobDoc('j4', 'Migros Ticino'), companyKey: 'migros-ticino' }, profile)).toBe(0);
  });
});

describe('immediate sender: one recipient never gets the same job twice', () => {
  const jobs = [jobDoc('j-coop', 'Coop', 1), jobDoc('j-gen', 'Coop Genossenschaft', 2)];

  it('a single Coop follow delivers both display names', () => {
    const sections = buildRecipientSections([alertDoc('a1', 'coop-genossenschaft')], jobs, NOW);
    expect(sections).toHaveLength(1);
    expect(sections[0].jobs.map((j: { id: string }) => j.id).sort()).toEqual(['j-coop', 'j-gen']);
  });

  it('two members of the group followed by one address: each job once', () => {
    const sections = buildRecipientSections([alertDoc('a1', 'coop'), alertDoc('a2', 'coop-genossenschaft')], jobs, NOW);
    const ids = sections.flatMap((s: { jobs: Array<{ id: string }> }) => s.jobs.map((j) => j.id));
    expect(ids.sort()).toEqual(['j-coop', 'j-gen']);
  });

  it('a job one member already delivered is not mailed again by the other', () => {
    const sections = buildRecipientSections(
      [
        alertDoc('a1', 'coop', { sentJobIds: { 'j-coop': NOW - 1000, 'j-gen': NOW - 1000 } }),
        alertDoc('a2', 'coop-genossenschaft'),
      ],
      jobs,
      NOW,
    );
    expect(sections).toEqual([]);
  });

  it('a job in flight on one member (ambiguous ledger) is not selected through the other', () => {
    const sections = buildRecipientSections(
      [
        alertDoc('a1', 'coop', { deliveryLedger: { 'j-coop': { state: 'ambiguous', at: NOW - 1000 } } }),
        alertDoc('a2', 'coop-genossenschaft'),
      ],
      jobs,
      NOW,
    );
    const ids = sections.flatMap((s: { jobs: Array<{ id: string }> }) => s.jobs.map((j) => j.id));
    expect(ids).not.toContain('j-coop');
    expect(ids).toContain('j-gen');
  });

  it('two identical pins of one address (measured in production) send each job once', () => {
    const bellinzona = [
      { ...jobDoc('j-b1', 'Città di Bellinzona'), companyKey: 'citta-di-bellinzona' },
    ];
    const sections = buildRecipientSections(
      [alertDoc('a1', 'citta-di-bellinzona'), alertDoc('a2', 'citta-di-bellinzona')],
      bellinzona,
      NOW,
    );
    expect(sections).toHaveLength(1);
    expect(sections[0].jobs).toHaveLength(1);
  });

  it('keeps each section writing back its OWN sentJobIds map', () => {
    const sections = buildRecipientSections(
      [alertDoc('a1', 'coop', { sentJobIds: { 'j-old': NOW - 1000 } }), alertDoc('a2', 'coop-genossenschaft')],
      jobs,
      NOW,
    );
    const byId = new Map(sections.map((s: { alert: { id: string }; sentMap: object }) => [s.alert.id, s.sentMap]));
    expect(byId.get('a1')).toEqual({ 'j-old': NOW - 1000 });
    expect([...byId.keys()]).toEqual(['a1']);
  });
});

describe('one follow per employer on the site', () => {
  const rows = [
    { id: 'r-city', specificCompanyKey: 'coop-city', active: true },
    { id: 'r-gen', specificCompanyKey: 'coop-genossenschaft', active: true },
  ];

  it('the Coop page sees the Coop Genossenschaft follow as «following»', () => {
    expect(findCompanyAlertForKey(rows, 'coop')?.id).toBe('r-gen');
  });

  it('prefers the exact pin and ignores inactive rows', () => {
    expect(findCompanyAlertForKey([...rows, { id: 'r-coop', specificCompanyKey: 'coop', active: true }], 'coop')?.id)
      .toBe('r-coop');
    expect(findCompanyAlertForKey([{ id: 'off', specificCompanyKey: 'coop-genossenschaft', active: false }], 'coop'))
      .toBeNull();
    expect(findCompanyAlertForKey(rows, 'migros')).toBeNull();
  });

  it('never suggests an employer followed under its former name', () => {
    const counts = { coop: 1580, 'coop-city': 70, migros: 300 };
    const slugs = rankEmployerSuggestions(counts, ['coop'], { limit: 10, minActiveJobs: 1 }).map((s) => s.slug);
    expect(slugs).not.toContain('coop');
    expect(slugs).toContain('migros');
    expect(rankEmployerSuggestions(counts, ['coop-genossenschaft'], { limit: 10, minActiveJobs: 1 }).map((row) => row.slug)).not.toContain('coop');
  });
});
