import { expect, it, vi } from 'vitest';
import { resolveDomain } from '../scripts/lib/prospector/domain-resolve.mjs';
import { applicationDomainHints, indexApplicationHostOwners, indexApplicationTenants, traceWithApplicationTenant } from '../scripts/lib/prospector/trace-candidate.mjs';

const registry = { platforms: {
  'refline.ch': { status: 'confirmed', tenantShape: 'shared', listingPaths: ['/jobs'] },
} };
const coverage = { keys: new Set(), domains: new Set(), names: new Set(), hosts: new Set() };
const candidate = {
  key: 'sample', name: 'Alpine Widgets', status: 'new', sources: ['seco'],
  applyHosts: ['own.ch', 'shared.ch', 'jobs.ch', 'apply.refline.ch'],
};

it('only offers domains held by one employer across the whole store', () => {
  const owners = indexApplicationHostOwners([candidate, { name: 'Another Employer', domain: 'shared.ch' }]);
  expect(applicationDomainHints(candidate, owners, registry)).toEqual(['own.ch']);
});

it('verifies ownership on the suggested home before consulting Places', async () => {
  const reserve = vi.fn();
  const html = '<title>Alpine Widgets</title><h1>Alpine Widgets</h1>'.repeat(20);
  const result = await resolveDomain({ ...candidate, applyDomainHints: ['own.ch'] }, {
    fetchImpl: async (url) => new Response(
      String(url).endsWith('/robots.txt') ? 'User-agent: *\nAllow: /' : html,
      { status: 200 },
    ),
    googlePlaces: { apiKey: 'mock', budget: { reserve } },
  });
  expect(result).toMatchObject({ domain: 'own.ch', source: 'seco_apply_host' });
  expect(reserve).not.toHaveBeenCalled();
});

it('requires a concrete path on Refline and deduplicates an occupied tenant', () => {
  expect(indexApplicationTenants([candidate], registry).size).toBe(0);
  const observed = { ...candidate, applyTenantPaths: ['apply.refline.ch/12345'] };
  expect(indexApplicationTenants([observed], registry).get(candidate.key)).toBe('apply.refline.ch/12345');
  expect(indexApplicationTenants([observed, { tenantHost: 'apply.refline.ch/12345', status: 'promoted' }], registry).size).toBe(0);
});

it('returns a verified tenant seed without calling the regular resolver', async () => {
  const resolveDomain = vi.fn();
  const probeApplicationTenant = vi.fn(async () => ({
    live: true, company: candidate.name, vacancyCount: 1,
    url: 'https://apply.refline.ch/12345/jobs?session=drop#top',
  }));
  const result = await traceWithApplicationTenant(candidate, {
    registry, coverage, applicationTenant: 'apply.refline.ch/12345', resolveDomain, probeApplicationTenant,
  });
  expect(probeApplicationTenant).toHaveBeenCalledExactlyOnceWith('apply.refline.ch/12345', { paths: ['/jobs'] });
  expect(result).toMatchObject({
    verdict: 'application_tenant',
    tenantPatch: {
      platform: 'refline.ch',
      tenantHost: 'apply.refline.ch/12345',
      careersUrl: 'https://apply.refline.ch/12345/jobs',
      vacancyCount: 1,
    },
  });
  expect(result.tenantPatch).not.toHaveProperty('domain');
  expect(resolveDomain).not.toHaveBeenCalled();
});

it('falls back to ordinary tracing when a Refline tenant resolves to a different path', async () => {
  const resolveDomain = vi.fn(async () => ({ domain: null, retryable: true }));
  const result = await traceWithApplicationTenant(candidate, {
    registry, coverage, applicationTenant: 'apply.refline.ch/12345', resolveDomain,
    probeApplicationTenant: async () => ({
      live: true, company: candidate.name, vacancyCount: 1,
      url: 'https://apply.refline.ch/56789/jobs',
    }),
  });
  expect(resolveDomain).toHaveBeenCalledOnce();
  expect(result).toMatchObject({ verdict: 'retry' });
});

it('preserves ordinary retry when the tenant evidence is inconclusive', async () => {
  const resolveDomain = vi.fn(async () => ({ domain: null, retryable: true }));
  const result = await traceWithApplicationTenant(candidate, {
    registry, coverage, applicationTenant: 'apply.refline.ch/12345', resolveDomain,
    probeApplicationTenant: async () => ({ live: false }),
  });
  expect(resolveDomain).toHaveBeenCalledOnce();
  expect(result).toMatchObject({ verdict: 'retry', reason: 'dominio temporaneamente non verificabile' });
});
