// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import {
  fetchJyskRequisition,
  jyskSpreitenbachRequisition,
  JYSK_REQUISITION_PAIRS,
  reconcileJyskRequisitions,
  validateJyskRequisitionHandoffs,
} from '../scripts/lib/jysk-requisition-reconciliation.mjs';
import { jobDetailOwnershipRouteClaimsFor } from '../scripts/lib/published-slug-stability.mjs';
import { planJobCantonRelocations } from '../scripts/lib/job-canton-relocation-plan.mjs';

const pair = JYSK_REQUISITION_PAIRS[0];
const sourcePostingUrl = 'https://jobs.de.jysk.ch/offene-stellen/old-jysk';
const application = `https://jobs.smartrecruiters.com/JYSK/${pair.requisitionId}-verkauf`;
const body = 'Unsere Filiale sucht eine qualifizierte Person für die Beratung der Kundschaft und die Bedienung der Kasse. Sie prüfen Lieferungen, organisieren den Warenbestand, präsentieren neue Produkte und unterstützen unsere Kolleginnen und Kollegen. Wir bieten eine gründliche Einarbeitung, planbare Arbeitszeiten, faire Vergütung und regelmässige Schulungen für Ihre berufliche Entwicklung. Interessierte Personen bringen Freude am Verkauf sowie Erfahrung im Detailhandel mit.';
const posting = {
  '@type': 'JobPosting',
  title: 'Verkäufer',
  description: body,
  jobLocation: { address: { addressCountry: 'Switzerland', addressLocality: 'Spreitenbach', postalCode: 8957 } },
};
const detail = (link = application, record = posting) =>
  `<script type="application/ld+json">${JSON.stringify(record)}</script><a href="${link}">Bewerben</a>`;
const owner = {
  id: pair.ownerId, url: sourcePostingUrl, canton: 'JU', slug: 'prior', firstSeenAt: '2026-01-01',
};
const duplicate = {
  id: pair.duplicateId, url: pair.duplicateUrl, canton: 'AG', slug: 'current',
  slugByLocale: { it: 'current', de: 'aktuell', en: 'current-en', fr: 'actuel' },
  description: body, previousSlugsByLocale: { de: ['prior-ag'] },
};
const apprentice = { ...duplicate, id: 'apprentice', url: 'https://jobs.de.jysk.ch/offene-stellen/other', slug: 'other', slugByLocale: {}, previousSlugsByLocale: {} };
const jobs = [owner, duplicate, apprentice];
const moves = [{
  ownerId: pair.ownerId, sourcePostingUrl, fromCanton: 'JU', toCanton: 'AG',
  historicalSlugs: { slug: owner.slug },
  sources: jobDetailOwnershipRouteClaimsFor(owner, { expired: false })
    .filter(({ path }) => path && !path.startsWith('/cerca-lavoro-ticino/'))
    .map(({ locale, path }) => ({ locale, path: `${path}/` })),
  compatibilitySource: '/cerca-lavoro-ticino/prior/',
}];

describe('JYSK exact requisition', () => {
  it('requires one exact Swiss posting and an unambiguous primary tenant requisition', () => {
    expect(jyskSpreitenbachRequisition(detail(`${application}?trid=ref`))).toBe(pair.requisitionId);
    expect(jyskSpreitenbachRequisition(detail(application.replace('/JYSK/', '/Other/')))).toBeNull();
    expect(jyskSpreitenbachRequisition(detail(application, { ...posting, description: '<p>Jetzt bewerben</p>' }))).toBeNull();
    expect(jyskSpreitenbachRequisition(detail(application.replace('jobs.smartrecruiters.com', 'other.example')))).toBeNull();
    expect(jyskSpreitenbachRequisition(detail(application.replace('/JYSK/', '/JYSK/referral/')))).toBeNull();
    expect(jyskSpreitenbachRequisition(detail() + `<a href="${application.replace(pair.requisitionId, '744000000000001')}">Other</a>`)).toBeNull();
    expect(jyskSpreitenbachRequisition(detail(application, { ...posting, jobLocation: { address: {
      addressCountry: 'DE', addressLocality: 'Spreitenbach', postalCode: 8957,
    } } }))).toBeNull();
  });

  it('does not follow redirects or turn a timeout into requisition evidence', async () => {
    const fetchImpl = vi.fn(async () => { throw new DOMException('timed out', 'TimeoutError'); });
    expect(await fetchJyskRequisition(sourcePostingUrl, { fetchImpl })).toBeNull();
    expect(fetchImpl).toHaveBeenCalledWith(sourcePostingUrl, expect.objectContaining({ redirect: 'error' }));
    expect(await fetchJyskRequisition(sourcePostingUrl, {
      fetchImpl: async () => ({ status: 200, url: 'https://jobs.de.jysk.ch/offene-stellen/other', text: async () => detail() }),
    })).toBeNull();
  });

  it('retains the stable owner, current AG canonical, and each historical path before removing the duplicate', async () => {
    const input = { jobs, priorJobs: jobs, observedJobs: [{ url: duplicate.url }], moves, archivedJobs: [] };
    const reconciled = await reconcileJyskRequisitions({ ...input, fetchRequisition: async () => pair.requisitionId });
    expect(reconciled.jobs).toEqual([apprentice, expect.objectContaining({
      id: owner.id, url: owner.url, canton: 'AG', slugByLocale: duplicate.slugByLocale,
      firstSeenAt: owner.firstSeenAt,
    })]);
    expect(reconciled.observedJobs).toEqual([expect.objectContaining({ id: owner.id, url: owner.url })]);
    const plan = planJobCantonRelocations({ moves, activeJobs: reconciled.jobs });
    expect(plan.rejected).toEqual([]);
    expect(plan.active).toContainEqual(expect.objectContaining({
      source: moves[0].compatibilitySource, target: '/cerca-lavoro-argovia/current/',
    }));
    const proof = { coalesced: reconciled.coalesced, priorJobs: jobs, finalJobs: reconciled.jobs, archivedJobs: [] };
    expect(validateJyskRequisitionHandoffs(proof)).toEqual([duplicate]);
    expect(() => validateJyskRequisitionHandoffs({ ...proof, finalJobs: [apprentice] })).toThrow('identity drift');
    expect(() => validateJyskRequisitionHandoffs({
      ...proof,
      finalJobs: reconciled.jobs.map((row) => row.id === owner.id ? { ...row, previousSlugs: [], previousSlugsByLocale: {} } : row),
    })).toThrow('missing or competing route');
  });

  it('keeps resolved collisions from an incomplete competitor and scopes unresolved ownership to its locale and slug', async () => {
    const incomplete = { ...apprentice, previousSlugsByLocale: { fr: ['///'] } };
    // Use a historical AG alias, not the canonical target the relocation
    // planner already checks, to exercise the independent transfer census.
    const mixedCompetitor = { ...incomplete, previousSlugsByLocale: { ...incomplete.previousSlugsByLocale, de: ['prior-ag'] } };
    const claims = jobDetailOwnershipRouteClaimsFor(mixedCompetitor, { expired: false });
    expect(claims.some(({ resolved }) => !resolved)).toBe(true);
    expect(claims.some(({ path }) => path === '/de/jobs-im-aargau/prior-ag')).toBe(true);
    const unknownMatching = { ...apprentice, canton: '', previousSlugsByLocale: { de: ['prior-ag'] } };
    const input = { jobs, priorJobs: jobs, observedJobs: [{ url: duplicate.url }], moves, archivedJobs: [],
      fetchRequisition: async () => pair.requisitionId };
    const unrelated = await reconcileJyskRequisitions({ ...input, jobs: [owner, duplicate, incomplete] });
    expect(unrelated.coalesced).toHaveLength(1);
    const proof = { coalesced: unrelated.coalesced, priorJobs: jobs, finalJobs: unrelated.jobs, archivedJobs: [] };
    expect(validateJyskRequisitionHandoffs(proof)).toEqual([duplicate]);
    for (const competitor of [mixedCompetitor, unknownMatching]) {
      const working = [owner, duplicate, competitor];
      expect((await reconcileJyskRequisitions({ ...input, jobs: working })).jobs).toBe(working);
      expect(() => validateJyskRequisitionHandoffs({
        ...proof, finalJobs: unrelated.jobs.map((row) => row.id === apprentice.id ? competitor : row),
      })).toThrow('missing or competing route');
    }
  });

  it('keeps both records when the fresh observation or exact pair evidence is missing', async () => {
    const fetchRequisition = vi.fn(async (url) => url === owner.url ? null : pair.requisitionId);
    const input = { jobs, priorJobs: jobs, observedJobs: [{ url: duplicate.url }], moves, archivedJobs: [], fetchRequisition };
    expect((await reconcileJyskRequisitions({ ...input, observedJobs: [] })).jobs).toBe(jobs);
    expect(fetchRequisition).not.toHaveBeenCalled();
    expect((await reconcileJyskRequisitions(input)).jobs).toBe(jobs);
    expect((await reconcileJyskRequisitions({ ...input, fetchRequisition: async () => '744000000000001' })).jobs).toBe(jobs);
    const thin = [owner, { ...duplicate, sourceLang: 'de', descriptionByLocale: { de: 'Jetzt bewerben' } }, apprentice];
    expect((await reconcileJyskRequisitions({
      ...input, jobs: thin, fetchRequisition: async () => pair.requisitionId,
    })).jobs).toBe(thin);
    const archivedCompetitor = { ...apprentice, canton: 'TI', slug: owner.slug };
    expect((await reconcileJyskRequisitions({
      ...input, archivedJobs: [archivedCompetitor], fetchRequisition: async () => pair.requisitionId,
    })).jobs).toBe(jobs);
  });
});
