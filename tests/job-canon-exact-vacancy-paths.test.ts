import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { canonicalJobCanonExactVacancyPaths } from '../scripts/lib/job-canon-exact-vacancy-paths.mjs';
import { bindExactVacancyClaims, parseExactVacancyClaims, stampExactVacancyDestination } from '../build-plugins/shared/jobCanonExactVacancyPaths';

const source = '/cerca-lavoro-sciaffusa/previous-vacancy/';
const destination = '/cerca-lavoro-sciaffusa/current-vacancy/';
const ownerUrl = 'https://ats.example.invalid/vacancies/exact-token/';
const ownerId = 'fixture-current-owner';
const policy = { source, destination, ownerId, ownerUrl };
const raw = { id: ownerId, url: ownerUrl, canton: 'SH', previousSlugsByLocale: { it: ['previous-vacancy'] } };
const current = { id: ownerId, canton: 'SH', slug: 'current-vacancy' };

function withAggregate(rows: unknown[], check: (file: string) => void) {
  const dir = mkdtempSync(path.join(tmpdir(), 'job-canon-exact-vacancy-'));
  try {
    const file = path.join(dir, 'jobs.json');
    writeFileSync(file, JSON.stringify(rows));
    check(file);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('exact job-canon vacancy paths', () => {
  it('retains two independently scoped localized paths for one source leaf', () => {
    const deSource = '/de/jobs-in-schaffhausen/previous-vacancy/';
    const deTarget = '/de/jobs-in-schaffhausen/current-vacancy/';
    const redirects = canonicalJobCanonExactVacancyPaths({ [deSource]: {destination: deTarget, ownerId}, [source]: {destination, ownerId} }, 'previous-vacancy');
    expect(Object.keys(redirects)).toEqual([source, deSource]);
    expect(redirects[source]).toEqual({destination, ownerId});
    expect(redirects[deSource]).toEqual({destination:deTarget, ownerId});
  });

  it('carries proof mode only from an exact understood source claim into canonical release bytes', () => {
    withAggregate([raw], (aggregate) => {
      const withProof = parseExactVacancyClaims([{ ...policy, proof: 'shard-v1' }]);
      const binding = bindExactVacancyClaims(withProof, aggregate, (value) => value === destination, new Set());
      binding.observeActiveRow(current);
      const canonical = canonicalJobCanonExactVacancyPaths(binding.finish().get('previous-vacancy'), 'previous-vacancy');
      expect(canonical).toEqual({ [source]: { destination, ownerId, proof: 'shard-v1' } });
      const old = canonicalJobCanonExactVacancyPaths({ [source]: { destination, ownerId } }, 'previous-vacancy');
      expect(JSON.stringify(canonical)).not.toBe(JSON.stringify(old));
      for (const proof of ['', 'Shard-v1', true, null]) {
        expect(() => parseExactVacancyClaims([{ ...policy, proof }])).toThrow();
        expect(() => canonicalJobCanonExactVacancyPaths({ [source]: { destination, ownerId, proof } }, 'previous-vacancy')).toThrow();
      }
    });
  });

  it.each([
    '/de/jobs-in-schaffhausen/current-vacancy/',
    '/cerca-lavoro-zurigo/current-vacancy/',
    '/cerca-lavoro-sciaffusa/azienda-company/',
    '/cerca-lavoro-sciaffusa/current-vacancy/?override=1',
    '/cerca-lavoro-sciaffusa/current-vacancy/42/',
    '/cerca-lavoro-sciaffusa/%63urrent-vacancy/',
    source,
  ])('rejects a destination outside the exact owner scope: %s', (invalid) => {
    expect(() => parseExactVacancyClaims([{ ...policy, destination: invalid }])).toThrow();
  });

  it('rejects duplicate and chained source authorities', () => {
    expect(() => parseExactVacancyClaims([policy, policy])).toThrow('Duplicate');
    expect(() => parseExactVacancyClaims([policy, {
      ...policy, source: destination, destination: '/cerca-lavoro-sciaffusa/final-vacancy/',
    }])).toThrow('Chained');
  });

  it('requires unique matched raw ATS and same rendered owner', () => {
    withAggregate([raw], (aggregate) => {
      const claims = parseExactVacancyClaims([policy]);
      const bind = () => bindExactVacancyClaims(claims, aggregate, (value) => value === destination, new Set());
      const actual = bind();
      actual.observeActiveRow(current);
      expect(actual.finish().get('previous-vacancy')).toEqual({ [source]: {destination, ownerId} });
      expect(() => bind().finish()).toThrow('absent');
      actual.observeActiveRow({ ...current, id: 'competing-owner' });
      expect(() => actual.finish()).toThrow('Competing');
      expect(() => bindExactVacancyClaims(claims, aggregate, () => true, new Set())).toThrow('Unproven');
      expect(() => bindExactVacancyClaims(claims, aggregate, () => false, new Set())).toThrow('Unproven');
      expect(() => bindExactVacancyClaims(
        claims, aggregate, (value) => value === destination, new Set(['previous-vacancy']),
      )).toThrow('Unproven');
    });
  });

  it('moves only scoped localized Worker history and a duplicated flat leaf', () => {
    withAggregate([raw], (aggregate) => {
      const binding = bindExactVacancyClaims(
        parseExactVacancyClaims([policy]), aggregate, (value) => value === destination, new Set(),
      );
      const original = { ...current, previousSlugs: ['previous-vacancy', 'genuine-global'],
        previousSlugsByLocale: { it: ['previous-vacancy', 'other'], de: ['previous-vacancy'] } };
      expect(binding.scopeProjectedHistory(original)).toEqual({
        ...original, previousSlugs: ['genuine-global'],
        previousSlugsByLocale: { it: ['other'], de: ['previous-vacancy'] },
      });
      expect(original.previousSlugs).toEqual(['previous-vacancy', 'genuine-global']);
    });
  });

  it('stamps a single build id after cached reuse and preserves metadata opt-out', () => {
    const content = '<html><head><meta name="ft-build-id" content="123"></head><body>job</body></html>';
    const strip = (value: string) => value.replace('<meta name="ft-build-id" content="123">', '');
    expect(stampExactVacancyDestination(content, '234', strip))
      .toBe('<html><head><meta name="ft-build-id" content="234"></head><body>job</body></html>');
    expect(stampExactVacancyDestination(content, null, strip)).toBe(content);
  });

  it.each([
    [{ ...raw, url: 'https://ats.example.invalid/vacancies/wrong-token/' }],
    [raw, { ...raw, id: 'competing-owner' }],
    [raw, { ...raw, id: 'competing-owner', url: 'https://ats.example.invalid/vacancies/competitor/' }],
    [raw, raw],
    [{ ...raw, previousSlugsByLocale: { de: ['previous-vacancy'] }, previousSlugs: ['previous-vacancy'] }],
    [{ ...raw, previousSlugsByLocale: {} }],
  ])('rejects wrong ATS or ambiguous aggregate: %j', (...rows) => {
    withAggregate(rows, (aggregate) => {
      expect(() => bindExactVacancyClaims(
        parseExactVacancyClaims([policy]), aggregate, (value) => value === destination, new Set(),
      )).toThrow('Unproven');
    });
  });
});
