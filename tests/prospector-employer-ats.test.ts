import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { loadCandidates, saveCandidates } from '../scripts/lib/prospector/candidate-store.mjs';
import { reconcileEmployerRegistry } from '../scripts/lib/prospector/employer-registry.mjs';
import { planApplicationTenantPrepass, traceWithApplicationTenant } from '../scripts/lib/prospector/trace-candidate.mjs';
import { probeTenant } from '../scripts/lib/prospector/tenant-enum.mjs';

const tenant = 'apply.refline.ch/12345';
const registry = { platforms: {
  'refline.ch': { status: 'confirmed', tenantShape: 'shared', listingPaths: ['/jobs'] },
} };
const coverage = { keys: new Set(), domains: new Set(), names: new Set(), hosts: new Set() };
const seat = (key: string, fields = {}) => ({
  key, name: 'Alpine Widgets', city: 'Lugano', zip: '6900', canton: 'TI',
  country: 'CH', status: 'new', sources: ['seco', 'zefix'], zefixId: 15, ...fields,
});
const verified = seat('donor', {
  tenantHost: tenant, status: 'traced', trailVia: 'seco_apply_tenant',
});
const location = (addressLocality: string, postalCode: string, addressCountry = 'CH', addressRegion = 'TI') =>
  ({ location: addressLocality, addressLocality, postalCode, addressCountry, addressRegion });

function plan(queue: ReturnType<typeof seat>[], donors = [verified], platforms = registry.platforms) {
  const all = [...donors, ...queue];
  const employers = reconcileEmployerRegistry({ candidates: Object.fromEntries(all.map(row => [row.key, row])) }, platforms);
  return planApplicationTenantPrepass(queue, all, { platforms }, employers);
}

it('proposes only the exact first-generation tenant to a known employer and preserves direct P1 precedence', () => {
  const a = seat('a');
  const b = seat('b', { applyTenantPaths: ['apply.refline.ch/22222'] });
  const c = seat('c', { sources: ['seco'] });
  const foreign = seat('foreign', { country: 'IT' });
  const proposal = plan([a, b, c, foreign]);
  expect([...proposal.selected]).toEqual([
    ['b', { tenant: 'apply.refline.ch/22222', inherited: false }],
    ['a', { tenant, inherited: true }],
  ]);
  expect(proposal.inheritedProposed).toBe(1);
  expect(plan([a], [{ ...verified, employerTenantInherited: true }]).selected.size).toBe(0);
  expect(plan([a], [verified, { ...verified, key: 'other', tenantHost: 'apply.refline.ch/67890' }]).selected.size).toBe(0);
  expect(plan([a], [verified, { ...verified, key: 'other', zefixId: 22 }]).selected.size).toBe(0);
});

it('shares one cap of 20 with direct P1 when there is room and when the cap is already exhausted', () => {
  const direct = Array.from({ length: 20 }, (_, index) => seat(`d${index}`, {
    applyTenantPaths: [`apply.refline.ch/${40000 + index}`],
  }));
  const inherited = [seat('a'), seat('b')];
  const saturated = plan([...inherited, ...direct]);
  expect(saturated.selected.size).toBe(20);
  expect(saturated.inheritedProposed).toBe(2);
  expect(saturated.inheritedSelected).toBe(0);
  const room = plan([...inherited, ...direct.slice(1)]);
  expect(room.selected.size).toBe(20);
  expect(room.inheritedSelected).toBe(1);
});

it('revalidates multi-site vacancy evidence and preserves TRACE fallback for unsupported or foreign seats', async () => {
  const reserve = vi.fn();
  const resolveDomain = vi.fn(async () => ({ domain: null, retryable: true }));
  const probeApplicationTenant = vi.fn(async () => ({
    live: true, company: 'Alpine Widgets', vacancyCount: 4, url: `https://${tenant}/jobs`,
    vacancies: [
      { via: 'jsonld', url: `https://${tenant}/jobs/9`, locationCandidates: [
        location('Lugano', '6900'), location('Locarno', '6600'),
      ] },
      { via: 'jsonld', url: `https://${tenant}/jobs/10`, locationCandidates: [
        location('Lugano', '6900'), location('Como', '22100', 'IT', 'CO'),
      ] },
      { via: 'microdata', url: 'https://apply.refline.ch/67890/jobs/9', locationCandidates: [location('Lugano', '6900')] },
      { via: 'template', url: `https://${tenant}/jobs/11`, locationCandidates: [location('Lugano', '6900')] },
    ],
  }));
  const deps = { registry, coverage, applicationTenant: tenant, inheritedApplicationTenant: true,
    resolveDomain, probeApplicationTenant, googlePlaces: { budget: { reserve } } };
  const included = await traceWithApplicationTenant(seat('a'), deps);
  expect(included).toMatchObject({ verdict: 'application_tenant',
    tenantPatch: { vacancyCount: 1, tenantHost: tenant, trailVia: 'seco_apply_tenant', employerTenantInherited: true } });
  expect(resolveDomain).not.toHaveBeenCalled();
  const otherSeat = await traceWithApplicationTenant(seat('b', { city: 'Bellinzona', zip: '6500' }), deps);
  expect(otherSeat.verdict).toBe('retry');
  expect(otherSeat).not.toHaveProperty('tenantPatch');
  const foreign = await traceWithApplicationTenant(seat('foreign', { country: 'IT' }), deps);
  expect(foreign.verdict).toBe('retry');
  expect(foreign).not.toHaveProperty('tenantPatch');
  expect(probeApplicationTenant).toHaveBeenCalledTimes(2);
  expect(probeApplicationTenant).toHaveBeenCalledWith(tenant, { paths: ['/jobs'], includeVacancies: true });
  expect(resolveDomain).toHaveBeenCalledTimes(2);
  expect(reserve).not.toHaveBeenCalled();
});

it('returns the optional evidence within the same probe budget', async () => {
  const url = `https://${tenant}/jobs`;
  const doc = { '@type': 'JobPosting', title: 'Example role', url,
    hiringOrganization: { name: 'Alpine Widgets' },
    jobLocation: { address: { addressLocality: 'Lugano', postalCode: '6900', addressCountry: 'CH' } } };
  const body = `<title>Alpine Widgets - Jobs</title><script type="application/ld+json">${JSON.stringify(doc)}</script>${'vacancies '.repeat(60)}`;
  const fetcher = vi.fn(async () => ({ ok: true, status: 200, url, body }));
  const plain = await probeTenant(tenant, { fetcher });
  const evidence = await probeTenant(tenant, { fetcher, includeVacancies: true });
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(plain).not.toHaveProperty('vacancies');
  expect(evidence.vacancies).toMatchObject([{ via: 'jsonld', url, locationCandidates: [{ postalCode: '6900' }] }]);
});

it('retains the marker through store normalization after the original donor leaves', () => {
  const dir = mkdtempSync(join(tmpdir(), 'p6-ats-'));
  const file = join(dir, 'candidates.json');
  const a = seat('a', { ...verified, key: 'a', employerTenantInherited: true });
  try {
    saveCandidates({ version: 1, updatedAt: null, candidates: { a }, candidateAliases: {}, rejectedTombstones: {} }, file);
    const loaded = loadCandidates(file);
    expect(loaded.candidates.a).toMatchObject({ trailVia: 'seco_apply_tenant', employerTenantInherited: true });
    expect(plan([seat('b')], Object.values(loaded.candidates)).selected.size).toBe(0);
  } finally {
    rmSync(dir, { recursive: true });
  }
});


it('requires a dedicated subdomain or the exact shared-host path for inherited evidence', () => {
  const host = 'tenant.dualoo.com';
  const donor = { ...verified, tenantHost: host };
  const a = seat('a');
  const platforms = { ...registry.platforms, 'dualoo.com': {
    status: 'confirmed', tenantShape: 'subdomain', hostSamples: [host], listingPaths: [],
  } };
  expect(plan([a], [donor], platforms).selected.get(a.key)).toEqual({ tenant: host, inherited: true });
  const mixed = { ...platforms, 'dualoo.com': { ...platforms['dualoo.com'], tenantShape: 'mixed' } };
  expect(plan([a], [donor], mixed).selected.size).toBe(0);
  const multiOwner = { ...platforms, 'dualoo.com': {
    ...platforms['dualoo.com'], hostEmployers: { [host]: ['a.example', 'b.example'] },
  } };
  expect(plan([a], [donor], multiOwner).selected.size).toBe(0);
});
