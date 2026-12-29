import { describe, expect, it, vi } from 'vitest';
import { describeRecoveryNoopRoutes, indexCurrentCanonicalRecoveryRoutes } from '../scripts/backfill-prev-slugs-from-loss-events.mjs';
import { classifyPublishedPreviousSlugs, confirmPublishedPreviousSlugs } from '../scripts/lib/prev-slug-publication-proof.mjs';

const owner = { file: 'target.json', jobId: 'posting-a', slugs: ['old-job'] };
const first = { file: 'first.json', commit: 'first-change', jobId: owner.jobId, lost: owner.slugs };
const second = { ...first, file: 'second.json', commit: 'second-change' };
const itRoute = { source: '/cerca-lavoro-ticino/old-job/', targets: ['/cerca-lavoro-berna/new-job/'] };
const deRoute = { source: '/de/jobs-im-tessin/old-job/', targets: ['/de/jobs-in-bern/new-job/'] };
const proof = {
  file: owner.file,
  inputJobId: owner.jobId,
  slug: owner.slugs[0],
  decision: 'noop',
  publishedRouteProof: { ownerId: owner.jobId, events: [first, second], routes: [itRoute, deRoute] },
};

describe('previous slug publication proof', () => {
  it('removes a candidate only after checking every source against its own targets', async () => {
    const verifyRoute = vi.fn(async () => true);
    const result = await classifyPublishedPreviousSlugs({
      candidates: [owner], events: [first, second], planItems: [proof], verifyRoute,
    });
    expect(verifyRoute.mock.calls).toEqual([[itRoute, owner.jobId], [deRoute, owner.jobId]]);
    expect(result).toEqual({
      residual: [],
      confirmed: [{ file: owner.file, jobId: owner.jobId, slug: 'old-job' }],
    });
  });

  it('keeps other slices, new events, and duplicate evidence in the residue', async () => {
    const verifyRoute = vi.fn(async () => true);
    const differentFile = { ...owner, file: 'unrelated.json' };
    const newEvent = { ...second, commit: 'new-change' };
    for (const input of [
      { candidates: [differentFile], events: [first], planItems: [proof] },
      { candidates: [owner], events: [newEvent], planItems: [proof] },
      { candidates: [owner], events: [first], planItems: [proof, proof] },
    ]) {
      expect(await classifyPublishedPreviousSlugs({ ...input, verifyRoute })).toEqual({
        residual: input.candidates, confirmed: [],
      });
    }
    expect(verifyRoute).not.toHaveBeenCalled();
  });

  it('keeps the loss visible if one source fails verification or the request fails', async () => {
    const verifyRoute = vi.fn().mockResolvedValueOnce(true).mockRejectedValueOnce(new Error('timeout'));
    expect(await classifyPublishedPreviousSlugs({
      candidates: [owner], events: [first, second], planItems: [proof], verifyRoute,
    })).toEqual({ residual: [owner], confirmed: [] });
  });
});

describe('live previous slug verification', () => {
  const site = 'https://frontaliereticino.ch';
  const target = itRoute.targets[0];
  const terminal = `<link rel="canonical" href="${site + target}">
    <script type="application/ld+json">{"@type":"JobPosting","identifier":{"value":"${owner.jobId}"},"url":"${site + target}"}</script>`;
  const redirectPage = `<link rel="canonical" href="${site + target}">
    <meta http-equiv="refresh" content="0; url=${target}">`;
  const single = { ...proof, publishedRouteProof: { ownerId: owner.jobId, events: [first], routes: [itRoute] } };

  function simulate(source: Response, destination = new Response(terminal), lastRelease = '123') {
    let markerReads = 0;
    const fetchImpl = vi.fn(async (url: string, options: RequestInit) => {
      expect(options.redirect).toBe('manual');
      const { pathname } = new URL(url);
      if (pathname === '/cdn-build-id.txt') return new Response(++markerReads === 1 ? '123' : lastRelease);
      if (pathname.startsWith('/job-canon/releases/123/v2/')) {
        return Response.json({ 'old-job': { alias: { it: target } } });
      }
      if (pathname === itRoute.source) return source;
      if (pathname === target) return destination;
      throw new Error('Unexpected request');
    });
    return confirmPublishedPreviousSlugs({ candidates: [owner], events: [first], planItems: [single], fetchImpl });
  }

  it.each([
    ['permanent redirect', () => new Response(null, { status: 301, headers: { location: target } })],
    ['static redirect', () => new Response(redirectPage)],
  ])('accepts an exact %s to a live JobPosting', async (_name, source) => {
    const result = await simulate(source());
    expect(result.residual).toEqual([]);
    expect(result.release).toBe('123');
    expect(result.confirmed).toHaveLength(1);
  });

  it('keeps foreign targets, redirect chains, non-posting pages, and mixed releases unresolved', async () => {
    const redirect = () => new Response(null, { status: 301, headers: { location: target } });
    for (const result of await Promise.all([
      simulate(new Response(null, { status: 301, headers: { location: `https://elsewhere.example${target}` } })),
      simulate(redirect(), redirect()),
      simulate(redirect(), new Response('<h1>Offerta non trovata</h1>')),
      simulate(redirect(), new Response(terminal.replace(owner.jobId, 'different-posting'))),
      simulate(redirect(), new Response(terminal), '456'),
    ])) {
      expect(result.residual).toEqual([owner]);
      expect(result.confirmed).toEqual([]);
    }
  });
});

describe('released canonical routes', () => {
  const slug = 'old-job';
  const claimant = {
    id: owner.jobId, canton: 'BE', slug: 'claimant-master',
    slugByLocale: { en: slug }, url: 'https://jobs.example/claimant',
  };
  const sibling = { ...claimant, id: 'posting-b', slug: 'sibling-master' };
  const item = { ...proof, decision: 'reject', reason: 'ambiguous_historical_posting', publishedRouteProof: undefined };

  const plan = async (currentJobs = [sibling], parentJobs = [claimant, sibling]) => (
    await describeRecoveryNoopRoutes(
      [item], [first], async () => parentJobs,
      indexCurrentCanonicalRecoveryRoutes([{ jobs: currentJobs }], new Set([slug])),
    )
  )[0];

  it('proves the exact canonical path at the loss boundary and checks its current owner', async () => {
    const planned = await plan();
    expect(planned).toMatchObject({
      decision: 'noop', reason: 'canonical_route_released',
      publishedRouteProof: {
        ownerId: sibling.id,
        events: [{ file: first.file, commit: first.commit }],
        routes: [{ source: '/en/find-jobs-bern/old-job/', targets: ['/en/find-jobs-bern/old-job/'] }],
      },
    });

    const path = planned.publishedRouteProof.routes[0].source;
    async function confirm(id: string) {
      return confirmPublishedPreviousSlugs({
        candidates: [owner], events: [first], planItems: [planned],
        fetchImpl: async (url: string) => {
          const { pathname } = new URL(url);
          if (pathname === '/cdn-build-id.txt') return new Response('123');
          if (pathname.startsWith('/job-canon/releases/123/v2/')) {
            return Response.json({ [slug]: { en: path.slice(0, -slug.length - 2) } });
          }
          if (pathname !== path) throw new Error('Unexpected request');
          return new Response(`<link rel="canonical" href="https://frontaliereticino.ch${path}">
            <script type="application/ld+json">{"@type":"JobPosting","identifier":{"value":"${id}"},"url":"https://frontaliereticino.ch${path}"}</script>`);
        },
      });
    }

    expect((await confirm(sibling.id)).residual).toEqual([]);
    expect((await confirm(claimant.id)).residual).toEqual([owner]);
  });

  it('keeps missing, ambiguous and reused routes unresolved', async () => {
    for (const result of await Promise.all([
      plan([{ ...sibling, canton: 'ZH' }]),
      plan([sibling, { ...sibling, id: 'other-owner' }]),
      plan([{ ...sibling, url: 'https://jobs.example/new-posting' }]),
      plan([{ ...sibling, slugByLocale: { fr: slug } }]),
      plan([sibling], [claimant]),
      plan([sibling], [{ ...claimant, url: 'https://jobs.example/different-claimant' }, sibling]),
      plan([sibling], [{ ...claimant, previousSlugsByLocale: { fr: [slug] } }, sibling]),
    ])) {
      expect(result).toEqual(item);
    }
  });
});
