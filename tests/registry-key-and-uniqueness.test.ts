/**
 * Closes review ❓s left open by the slug-pin PRs:
 *  1. fingerprintJob URL→registry-key derivation
 *     (id|recruitingapp-<tenant>.umantis.com|<id> — per-tenant full host since
 *     the 2026-07-11 cross-tenant collision fix) — the mapping the
 *     harden/merge pins rely on, previously only assumed.
 *  2. registerJobSlug does NOT enforce GLOBAL per-locale slug uniqueness across
 *     fingerprints — it is per-fingerprint immutable only. Documents that
 *     cross-job per-locale uniqueness is a downstream concern (usedSlugs in
 *     mergeAndDeduplicate / regenerate-slugs), not a registration guarantee.
 *  3. registryPinnedLocaleSlug's source-copy decision is fully governed by the
 *     passed sourceLang — a mislabeled source flips the over/under-pin outcome.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  fingerprintJob,
  getRegisteredSlug,
  getRegisteredSlugForWrite,
  mergeAndDeduplicate,
  registerJobSlug,
  registryPinnedLocaleSlug,
} from '../scripts/lib/dedicated-crawler-common.mjs';

describe('fingerprintJob → registry key', () => {
  // Umantis vacancy ids are PER-TENANT sequences: since the cross-tenant
  // collision fix (extractJobIdentityFromUrl keys on the FULL
  // recruitingapp-<tenant>.umantis.com host, mirroring the Workday rule and
  // mergeUrlKey Rule U), two employers sharing a vacancy number no longer
  // collapse onto one registry entry.
  it('derives id|recruitingapp-<tenant>.umantis.com|<id> from a umantis vacancy URL', () => {
    const fp = fingerprintJob({
      url: 'https://recruitingapp-2908.umantis.com/Vacancies/3164/Description/1',
    });
    expect(fp).toBe('id|recruitingapp-2908.umantis.com|3164');
  });

  it('is stable across the trailing path of the same vacancy, distinct across tenants', () => {
    const a = fingerprintJob({ url: 'https://recruitingapp-2908.umantis.com/Vacancies/3164/Description/1' });
    const b = fingerprintJob({ url: 'https://recruitingapp-2908.umantis.com/Vacancies/3164/Application' });
    const otherTenant = fingerprintJob({ url: 'https://recruitingapp-9999.umantis.com/Vacancies/3164/Application' });
    expect(a).toBe(b);
    expect(a).toBe('id|recruitingapp-2908.umantis.com|3164');
    // Same vacancy NUMBER on a different tenant is a DIFFERENT job — the exact
    // cross-tenant collision (GKB vs KSA) the full-host keying exists to prevent.
    expect(otherTenant).toBe('id|recruitingapp-9999.umantis.com|3164');
    expect(otherTenant).not.toBe(a);
  });

  it('falls back to a tl| signature when the URL has no extractable identity', () => {
    const fp = fingerprintJob({ url: '', title: 'Nurse', location: 'Bern', company: 'X' });
    expect(fp.startsWith('tl|')).toBe(true);
  });

  // #2330 item 1: a full UUID slug must NOT collapse onto its leading-digit
  // prefix. Previously `/\/jobs\/(\d+)/` captured `69` from
  // `…/jobs/69b0fccf-…`, collapsing every prospective.ch UUID job sharing that
  // digit run onto ONE registry key (`prospective.ch|69`) — cross-job slug
  // contamination via registryPinnedLocaleSlug.
  it('keys a /jobs/<uuid> URL by the full UUID, not its leading digit prefix', () => {
    const a = fingerprintJob({ url: 'https://ohws.prospective.ch/public/v1/jobs/69b0fccf-bb38-4f6a-b75d-1f4b21e776a0' });
    const b = fingerprintJob({ url: 'https://ohws.prospective.ch/public/v1/jobs/69a1b2c3-1111-4f6a-b75d-aaaaaaaaaaaa' });
    expect(a).toBe('id|prospective.ch|69b0fccf-bb38-4f6a-b75d-1f4b21e776a0');
    expect(a).not.toBe('id|prospective.ch|69');
    // Two distinct UUID jobs sharing a leading-digit prefix stay distinct.
    expect(a).not.toBe(b);
  });

  it('still keys a plain numeric vacancy id (no UUID present) by that number', () => {
    expect(fingerprintJob({ url: 'https://recruitingapp-2908.umantis.com/Vacancies/3164/Description/1' }))
      .toBe('id|recruitingapp-2908.umantis.com|3164');
    expect(fingerprintJob({ url: 'https://example.com/jobs/123456' }))
      .toBe('id|example.com|123456');
  });

  it('keeps ETA requisition fingerprints stable across the index.php path variant', () => {
    const before = 'https://www.eta.ch/en/jobs-careers/vacancies/detail/3770';
    const after = 'https://www.eta.ch/index.php/en/jobs-careers/vacancies/detail/3770';

    expect(fingerprintJob({ url: before })).toBe('id|eta.ch|3770');
    expect(fingerprintJob({ url: after })).toBe('id|eta.ch|3770');
    expect(fingerprintJob({ url: before })).toBe(fingerprintJob({ url: after }));
    // The short numeric leaf is an ETA-specific rule and must not re-key other hosts.
    expect(fingerprintJob({ url: 'https://example.com/careers/vacancies/detail/3770' }))
      .toBe('url|https://example.com/careers/vacancies/detail/3770');
  });

  it('keys a numeric-then-text id by the leading number (not collapsed by the UUID guard)', () => {
    // teamtailor `7887338-projektleiter`, hilti `17627-fr` — the digits ARE the
    // stable id; the leaf is not UUID-shaped so the numeric path rule still wins.
    expect(fingerprintJob({ url: 'https://ckw.teamtailor.com/jobs/7887338-projektleiter-in' }))
      .toBe('id|teamtailor.com|7887338');
    expect(fingerprintJob({ url: 'https://careers.hilti.group/en/jobs/17627-fr/conseiller' }))
      .toBe('id|hilti.group|17627');
  });

  it('keys an ancestor+leaf double-UUID URL by the LEAF (per-job) UUID, not the shared ancestor', () => {
    // cseb shape `…/job-advertisement/<board-uuid>/<job-uuid>`: a blind first-UUID
    // scan of the whole URL would grab the shared board uuid and collapse every
    // cseb job onto one key. Leaf-scoped extraction keeps siblings distinct.
    const a = fingerprintJob({ url: 'https://www.cseb.ch/job-advertisement/aaaaaaaa-1111-4111-8111-111111111111/bbbbbbbb-2222-4222-8222-222222222222' });
    const b = fingerprintJob({ url: 'https://www.cseb.ch/job-advertisement/aaaaaaaa-1111-4111-8111-111111111111/cccccccc-3333-4333-8333-333333333333' });
    expect(a).toBe('id|cseb.ch|bbbbbbbb-2222-4222-8222-222222222222');
    expect(b).toBe('id|cseb.ch|cccccccc-3333-4333-8333-333333333333');
    expect(a).not.toBe(b);
  });

  // #3257: jobs.solina.ch is `/offene-stellen/{category}/details/{hash}` — 3
  // path segments after `offene-stellen/`. The unanchored coop-path rule
  // matched the FIRST 2 segments in from any depth, so it captured the
  // constant literal "details" (the segment right after the category) for
  // every job, regardless of category or hash. All 23 live Solina jobs
  // fingerprinted identically and collapsed onto ONE entry during merge,
  // tripping the 23→1 shrink guard.
  it('#3257: does not collapse Solina TYPO3 jobs onto the literal "details" segment', () => {
    const a = fingerprintJob({ url: 'https://jobs.solina.ch/offene-stellen/pflege-betreuung/details/abc123' });
    const b = fingerprintJob({ url: 'https://jobs.solina.ch/offene-stellen/pflege-betreuung/details/def456' });
    const c = fingerprintJob({ url: 'https://jobs.solina.ch/offene-stellen/hotellerie-gastronomie/details/ghi789' });
    expect(a).not.toBe('id|solina.ch|details');
    expect(a).toBe('id|solina.ch|abc123');
    expect(b).toBe('id|solina.ch|def456');
    expect(c).toBe('id|solina.ch|ghi789');
    expect(a).not.toBe(b);
    expect(a).not.toBe(c);
  });

  it('still keys the flat 2-segment `/offene-stellen/{leaf}/{id}` shape (gemeinde-st-moritz)', () => {
    // gemeinde-st-moritz genuinely terminates 2 segments after `offene-stellen/`
    // (`/aktuelles/aktuelles/offene-stellen/detail/{slug}`) — must keep working
    // via the same (now anchored) coop-path rule since there is no 3rd segment.
    const a = fingerprintJob({ url: 'https://www.gemeinde-stmoritz.ch/aktuelles/aktuelles/offene-stellen/detail/pflegefachperson-fa' });
    const b = fingerprintJob({ url: 'https://www.gemeinde-stmoritz.ch/aktuelles/aktuelles/offene-stellen/detail/lehrperson-primar' });
    expect(a).toBe('id|gemeinde-stmoritz.ch|pflegefachperson-fa');
    expect(b).toBe('id|gemeinde-stmoritz.ch|lehrperson-primar');
    expect(a).not.toBe(b);
  });

  // Issue 5253: a page that lists every ad under its own heading, with no id
  // and no page per ad, addresses one of them by a text fragment (klinik-
  // seeschau since #10334). Read as nothing, every such ad fell back to the
  // hash-stripped canonical URL and shared ONE registry entry: the second
  // posting was pinned to the first posting's slug.
  const PAGE = 'https://www.klinik-seeschau.ch/karriere/offene-stellen.html/59';
  const at = (title: string) => `${PAGE}#:~:text=${encodeURIComponent(title).replace(/-/g, '%2D')}`;

  it('keys two ads of one page that differ only in their text fragment apart', () => {
    const a = fingerprintJob({ url: at('Dipl. Pflegefachfrau/-mann (HF) ab 50 %') });
    const b = fingerprintJob({ url: at('Neu: Ausbildung zur Dipl. Pflegefachperson HF bei uns!') });
    expect(a).toBe('id|klinik-seeschau.ch|/karriere/offene-stellen.html/59#text=dipl. pflegefachfrau/-mann (hf) ab 50 %');
    expect(a).not.toBe(b);
    // prefix / suffix context does not change the posting's identity
    expect(fingerprintJob({ url: `${PAGE}#:~:text=Stellen-,Dipl.%20Pflegefachfrau%2F%2Dmann%20(HF)%20ab%2050%20%25` })).toBe(a);
  });

  it('pins each ad of such a page to its own registry entry', () => {
    const jobs = [
      { url: at('Dipl. Pflegefachfrau/-mann (HF) ab 50 %'), slug: 'dipl-pflegefachfrau-mann-hf-ab-50-klinik-seeschau-kreuzlingen', canton: 'TG' },
      { url: at('Neu: Ausbildung zur Dipl. Pflegefachperson HF bei uns!'), slug: 'neu-ausbildung-zur-dipl-pflegefachperson-hf-bei-uns-klinik-seeschau-kreuzlingen', canton: 'TG' },
    ];
    const registry: Record<string, { canonicalSlug?: string }> = {};
    for (const job of jobs) registerJobSlug(job, registry);
    expect(Object.keys(registry)).toHaveLength(2);
    for (const job of jobs) expect(registry[fingerprintJob(job)].canonicalSlug).toBe(job.slug);
  });

  it('leaves URLs without a text directive, and text fragments behind a meaningful query, keyed as before', () => {
    expect(fingerprintJob({ url: 'https://grischapersonal.ch/stellen/#job-a49cb87c8254' })).toBe('id|grischapersonal.ch|#job-a49cb87c8254');
    expect(fingerprintJob({ url: 'https://grischapersonal.ch/stellen/?jobid=c51cc0441fec#:~:text=CAD%2DZEICHNER' })).toBe('id|grischapersonal.ch|c51cc0441fec');
    expect(fingerprintJob({ url: 'https://www.lafonte.ch/inizia-con-noi?role=stagiaire#:~:text=Stagiaire' }))
      .toBe(fingerprintJob({ url: 'https://www.lafonte.ch/inizia-con-noi?role=stagiaire' }));
    expect(fingerprintJob({ url: 'https://www.ehnv.ch/emplois#offer/4094/une-medecin' })).toBe('id|ehnv.ch|offer-4094');
  });
});

describe('registerJobSlug', () => {
  it('is per-fingerprint immutable — never overwrites an existing entry', () => {
    const registry: Record<string, unknown> = {};
    const job = {
      url: 'https://recruitingapp-1.umantis.com/Vacancies/100/Description/1',
      slug: 'first-slug',
      slugByLocale: { it: 'first-slug', en: 'first-en' },
    };
    registerJobSlug(job, registry);
    registerJobSlug({ ...job, slug: 'second-slug', slugByLocale: { it: 'second-slug', en: 'second-en' } }, registry);
    expect((registry['id|recruitingapp-1.umantis.com|100'] as { canonicalSlug: string }).canonicalSlug).toBe('first-slug');
  });

  it('does NOT enforce global per-locale uniqueness across fingerprints', () => {
    const registry: Record<string, unknown> = {};
    // Two DISTINCT jobs (different fingerprints) registering the SAME en slug.
    registerJobSlug({ url: 'https://recruitingapp-1.umantis.com/Vacancies/100/Description/1', slug: 'a-it', slugByLocale: { it: 'a-it', en: 'shared-en' } }, registry);
    registerJobSlug({ url: 'https://recruitingapp-1.umantis.com/Vacancies/200/Description/1', slug: 'b-it', slugByLocale: { it: 'b-it', en: 'shared-en' } }, registry);
    // Both are registered; the duplicate en slug is NOT rejected at registration.
    // (Cross-job per-locale uniqueness is enforced downstream, not here.)
    expect(Object.keys(registry)).toHaveLength(2);
    expect((registry['id|recruitingapp-1.umantis.com|100'] as { slugByLocale: Record<string, string> }).slugByLocale.en).toBe('shared-en');
    expect((registry['id|recruitingapp-1.umantis.com|200'] as { slugByLocale: Record<string, string> }).slugByLocale.en).toBe('shared-en');
  });
});

describe('registryPinnedLocaleSlug — sourceLang sensitivity', () => {
  // Registry where the EN slot is a byte copy of the DE (source) slot — i.e. no
  // real EN translation was registered (a pre-localization entry).
  const sourceCopyReg = { slugByLocale: { de: 'pflegefachperson-spital', en: 'pflegefachperson-spital' } };

  it('correctly detects the source copy and does NOT pin when sourceLang is right', () => {
    expect(registryPinnedLocaleSlug(sourceCopyReg, 'en', 'de')).toBeNull();
  });

  it('OVER-pins the source copy when sourceLang is mislabeled', () => {
    // Mislabeled source 'it': regSrc = registry.it (absent) → source-copy guard
    // cannot fire → the EN source-copy is wrongly treated as a real translation.
    // Documents why correct titleSourceLang detection matters for the guard.
    expect(registryPinnedLocaleSlug(sourceCopyReg, 'en', 'it')).toBe('pflegefachperson-spital');
  });
});

describe('legacy Sozjobs widget registry migration (#15459)', () => {
  const widgetId = 'C340F41D-F9B5-4321-9E415FE28675D925';
  const j1Url = `https://www.sozjobs.ch/job/role-one/J993250/partnerDetail/easypublish/widgetid/${widgetId}`;
  const j2Url = `https://www.sozjobs.ch/job/role-two/J993249/partnerDetail/easypublish/widgetid/${widgetId}`;
  const legacyKey = `id|sozjobs.ch|${widgetId.toLowerCase()}`;
  const registryPaths: string[] = [];

  afterEach(() => {
    delete process.env.SLUG_REGISTRY_PATH_OVERRIDE;
    for (const file of registryPaths.splice(0)) {
      try { fs.unlinkSync(file); } catch { /* test cleanup */ }
    }
  });

  it('re-keys only the slug-matching sibling and preserves its history', () => {
    const registry = {
      [legacyKey]: {
        canonicalSlug: 'historical-j1',
        slugByLocale: { it: 'historical-j1' },
        previousSlugs: ['legacy-previous-j1'],
        previousSlugsByLocale: { it: ['legacy-previous-it-j1'] },
        createdAt: '2026-10-20',
        canton: 'SZ',
      },
    };
    const registryPath = path.join(os.tmpdir(), `sozjobs-registry-${process.pid}-${Date.now()}.json`);
    fs.writeFileSync(registryPath, JSON.stringify(registry), 'utf8');
    registryPaths.push(registryPath);
    process.env.SLUG_REGISTRY_PATH_OVERRIDE = registryPath;

    const sibling = {
      id: 'sozjobs-j2',
      url: j2Url,
      title: 'Role two',
      company: 'Seniorenzentrum Engelhof',
      location: 'Altendorf',
      canton: 'SZ',
      sourceLang: 'de',
      description: 'B'.repeat(200),
      slug: 'fresh-j2',
      slugByLocale: { it: 'fresh-j2' },
    };
    const mapped = {
      id: 'sozjobs-j1',
      url: j1Url,
      title: 'Role one',
      company: 'Seniorenzentrum Engelhof',
      location: 'Altendorf',
      canton: 'SZ',
      sourceLang: 'de',
      description: 'A'.repeat(200),
      slug: 'fresh-j1',
      slugByLocale: { it: 'fresh-j1' },
      previousSlugs: ['historical-j1', 'previous-j1'],
    };

    const original = structuredClone(mapped);
    expect(getRegisteredSlug(mapped, registry)?.canonicalSlug).toBe('historical-j1');
    expect(mapped).toEqual(original);
    expect(registry[legacyKey]).toBeDefined();
    expect(registry[fingerprintJob(mapped)]).toBeUndefined();

    const matched = getRegisteredSlugForWrite(mapped, registry);
    expect(matched?.canonicalSlug).toBe('historical-j1');
    expect(mapped.previousSlugs).toEqual(expect.arrayContaining(['legacy-previous-j1']));
    expect(mapped.previousSlugsByLocale?.it).toEqual(expect.arrayContaining(['legacy-previous-it-j1']));
    expect(registry[legacyKey]).toBeUndefined();
    expect(registry[fingerprintJob(mapped)]).toBe(matched);
    // The sibling cannot consume the one-to-many legacy alias after migration.
    expect(getRegisteredSlug(sibling, registry)).toBeNull();

    registerJobSlug(sibling, registry);
    expect(Object.keys(registry)).toEqual(expect.arrayContaining([
      fingerprintJob(mapped),
      fingerprintJob(sibling),
    ]));
    expect(fingerprintJob(mapped)).not.toBe(fingerprintJob(sibling));

    const result = mergeAndDeduplicate([], [sibling, mapped], {
      minQualityScore: 0,
      minDescriptionChars: 0,
    });
    const mergedMapped = result.merged.find((job) => job.url === j1Url);
    expect(mergedMapped?.slug).toBe('historical-j1');
    expect(mergedMapped?.previousSlugs).toEqual(expect.arrayContaining(['previous-j1']));
    expect(result.merged.find((job) => job.url === j2Url)?.slug).not.toBe('historical-j1');
  });
});
