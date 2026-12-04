/**
 * Suffix stability of the assembler's slug dedup: an id keeps the route it
 * serves whoever else arrives or expires. Synthetic jobs and a ledger fixture
 * under the OS temporary directory only.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildCanonicalJobDetailPath } from '../../build-plugins/shared/jobDetailPath.ts';
import { deduplicateAssembledJobsBySlug } from '../../scripts/lib/assemble-job-slug-dedup.mjs';
import { deterministicDisambiguatedSlugs } from '../../scripts/lib/job-slug-dedup.mjs';

const BASE_SLUG = 'synthetic-clerk-synthetic-employer-sampletown';

function daysAgo(n: number): string {
  return new Date(Date.now() - n * 86_400_000).toISOString();
}

function posting(key: string, firstSeenDaysAgo: number | null, overrides: Record<string, unknown> = {}) {
  return {
    id: `synthetic-${key}`,
    url: `https://example.invalid/jobs/${key}`,
    slug: BASE_SLUG,
    slugByLocale: { it: BASE_SLUG },
    title: 'Synthetic Clerk',
    titleByLocale: { it: 'Synthetic Clerk' },
    company: 'Synthetic Employer',
    addressLocality: 'Sampletown',
    canton: 'TI',
    ...(firstSeenDaysAgo === null ? {} : { firstSeenAt: daysAgo(firstSeenDaysAgo) }),
    ...overrides,
  };
}

const tmpFiles: string[] = [];
const previousLedgerOverride = process.env.URL_FIRST_SEEN_PATH_OVERRIDE;
let seq = 0;
afterEach(() => {
  for (const file of tmpFiles.splice(0)) fs.rmSync(file, { recursive: true, force: true });
  if (previousLedgerOverride === undefined) delete process.env.URL_FIRST_SEEN_PATH_OVERRIDE;
  else process.env.URL_FIRST_SEEN_PATH_OVERRIDE = previousLedgerOverride;
});

/** `served` lists the Italian slugs whose canonical route reached a sitemap. */
function useLedger(served: string[]) {
  const ledgerPath = path.join(os.tmpdir(), `assemble-dedup-ledger-${process.pid}-${seq++}.json`);
  const entries: Record<string, string> = {};
  for (const slug of served) {
    entries[buildCanonicalJobDetailPath('it', posting('probe', null), slug).replace(/\/$/, '')] = daysAgo(90).slice(0, 10);
  }
  fs.writeFileSync(ledgerPath, JSON.stringify(entries), 'utf8');
  tmpFiles.push(ledgerPath);
  process.env.URL_FIRST_SEEN_PATH_OVERRIDE = ledgerPath;
}

/** What the slice write-back persists: the Italian slot, not the base slug. */
function persisted(job: Record<string, any>) {
  return { ...job, slug: BASE_SLUG, slugByLocale: { ...job.slugByLocale } };
}

describe('assembler slug dedup keeps served routes stable', () => {
  it('gives the suffix to the posting seen last, and keeps it when the other expires or a newcomer arrives', () => {
    useLedger([BASE_SLUG]);
    const a = posting('a', 60);
    const b = posting('b', 30);

    // The assembler orders newest posted first, so B comes before A. A served
    // the plain route, so B takes the suffix.
    const first = deduplicateAssembledJobsBySlug([b, a]);
    const [bAfter, aAfter] = first.jobs;
    expect(aAfter.slug).toBe(BASE_SLUG);
    expect(bAfter.slug).not.toBe(BASE_SLUG);
    expect(bAfter.slug).toMatch(/-[0-9a-f]{10}$/);
    const bRoute = bAfter.slug;
    expect(deterministicDisambiguatedSlugs(b)).toContain(bRoute);

    // The suffixed route is now served; A expires. B keeps its suffix.
    useLedger([BASE_SLUG, bRoute]);
    const bPersisted = persisted({ ...b, slugByLocale: { it: bRoute } });
    const afterExpiry = deduplicateAssembledJobsBySlug([bPersisted]);
    expect(afterExpiry.jobs).toHaveLength(1);
    expect(afterExpiry.jobs[0].slug).toBe(bRoute);
    expect(afterExpiry.jobs[0].slugByLocale.it).toBe(bRoute);

    // C arrives with the same base slug while A and B are alive: C takes a new
    // suffix, A and B stay as they are.
    const c = posting('c', null);
    const withNewcomer = deduplicateAssembledJobsBySlug([c, bPersisted, a]);
    const bySlug = new Map(withNewcomer.jobs.map((job: any) => [job.id, job.slug]));
    expect(bySlug.get('synthetic-a')).toBe(BASE_SLUG);
    expect(bySlug.get('synthetic-b')).toBe(bRoute);
    const cRoute = bySlug.get('synthetic-c') as string;
    expect(cRoute).toMatch(/-[0-9a-f]{10}$/);
    expect(new Set([BASE_SLUG, bRoute, cRoute]).size).toBe(3);
  });

  it('keeps the established suffix even when the plain route is free', () => {
    const b = posting('b', 30);
    const bRoute = deterministicDisambiguatedSlugs(b)[0];
    useLedger([bRoute]);
    const result = deduplicateAssembledJobsBySlug([persisted({ ...b, slugByLocale: { it: bRoute } })]);
    expect(result.jobs[0].slug).toBe(bRoute);
  });

  it('keeps a served suffix when the title changed but the source identity is the same', () => {
    const original = posting('b', 30);
    const route = deterministicDisambiguatedSlugs(original)[0];
    useLedger([route]);
    // Same URL and id; the Italian title moved after the suffix was served.
    const retitled = persisted({
      ...original,
      title: 'Synthetic Senior Clerk',
      titleByLocale: { it: 'Synthetic Senior Clerk' },
      slugByLocale: { it: route },
    });
    expect(deterministicDisambiguatedSlugs(retitled)).not.toContain(route);
    const result = deduplicateAssembledJobsBySlug([retitled]);
    expect(result.jobs[0].slug).toBe(route);
    expect(result.jobs[0].slugByLocale.it).toBe(route);
  });

  it('gives the plain route to the only claimant that served it, whatever the order or the dates', () => {
    const seen = daysAgo(30);
    const servedClaimant = posting('served', null, { firstSeenAt: seen });
    const otherCanton = posting('unserved', null, {
      firstSeenAt: seen,
      canton: 'AG',
      location: 'Sampletown East',
      addressLocality: 'Sampletown East',
    });
    // Only the TI route is in the ledger.
    useLedger([BASE_SLUG]);
    const result = deduplicateAssembledJobsBySlug([otherCanton, servedClaimant]);
    const bySlug = new Map(result.jobs.map((job: any) => [job.id, job.slug]));
    expect(bySlug.get('synthetic-served')).toBe(BASE_SLUG);
    expect(bySlug.get('synthetic-unserved')).not.toBe(BASE_SLUG);
    expect(bySlug.get('synthetic-unserved')).toMatch(/-[0-9a-f]{10}$/);
  });

  it('does not treat a retitled Italian slug as an established suffix', () => {
    const retitled = posting('b', 30, { slugByLocale: { it: 'synthetic-clerk-retitled-sampletown' } });
    useLedger([BASE_SLUG, 'synthetic-clerk-retitled-sampletown']);
    const result = deduplicateAssembledJobsBySlug([retitled]);
    expect(result.jobs[0].slug).toBe(BASE_SLUG);
  });

  it('follows today\'s order for a route that was never served', () => {
    useLedger([]);
    const older = posting('a', 60);
    const newer = posting('b', 30);
    const result = deduplicateAssembledJobsBySlug([newer, older]);
    expect(result.jobs[0].slug).toBe(BASE_SLUG);
    expect(result.jobs[1].slug).not.toBe(BASE_SLUG);
  });

  it('follows today\'s order when the checkout has no ledger', () => {
    process.env.URL_FIRST_SEEN_PATH_OVERRIDE = path.join(os.tmpdir(), `assemble-dedup-absent-${process.pid}.json`);
    const result = deduplicateAssembledJobsBySlug([posting('b', 30), posting('a', 60)]);
    expect(result.jobs[0].slug).toBe(BASE_SLUG);
    expect(result.jobs[1].slug).not.toBe(BASE_SLUG);
  });
});
