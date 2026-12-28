import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import {
  collectSeiroArchiveContinuityCandidates,
  planSeiroArchiveContinuity,
} from '../scripts/lib/seiro-archive-continuity.mjs';
import {
  extractSeiroListingCandidates,
  seiroCompletePostingIdentities,
  seiroDetailHasExactCanonical,
} from '../scripts/lib/seiro-job-parser.mjs';
import { hasExactCanonicalHref } from '../build-plugins/shared/headLinkPatterns';
import { writeAllKnownJobSlugs } from '../scripts/lib/all-known-job-slugs-store.mjs';

vi.mock('../build-plugins/shared/cantonSection', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../build-plugins/shared/cantonSection')>();
  return { ...actual, ALL_CANTON_CODES: ['TI', 'ZH'] };
});

// Route fields from the exact returned Seiro posting and its historical archive.
const active = {
  "id": "seiro-6d72227d37c4",
  "slug": "specialista-specialista-heimarztpraxis-zurich-seiro-seiro-gmbh-zurich",
  "slugByLocale": {
    "it": "specialista-specialista-heimarztpraxis-zurich-seiro-seiro-gmbh-zurich",
    "en": "facharztin-facharzt-heimarztpraxis-zurich-seiro-zurich-zurich-seiro-ch",
    "de": "facharztin-facharzt-heimarztpraxis-zurich-seiro-zurich-zurich-seiro-ch",
    "fr": "facharztin-facharzt-heimarztpraxis-zurich-seiro-zurich-zurich-seiro-ch"
  },
  "companyKey": "seiro",
  "canton": "ZH",
  "url": "https://seiro.ch/jobs/facharztin-facharzt-heimarztpraxis-zurich-1626-c",
  "previousSlugs": [
    "facharztin-facharzt-heimarztpraxis-zurich-seiro-zurich-zurich-seiro-ch",
    "specialista-specialista-heimarztpraxis-zurich-seiro-seiro-gmbh-zurich-zurich"
  ],
  "previousSlugsByLocale": {
    "it": [
      "facharztin-facharzt-heimarztpraxis-zurich-seiro-zurich-zurich-seiro-ch",
      "specialista-specialista-heimarztpraxis-zurich-seiro-seiro-gmbh-zurich-zurich"
    ]
  },
  "firstSeenAt": "2026-11-15T09:29:16.368Z",
  "seiroExactPosting": {
    "providerId": 269,
    "url": "https://seiro.ch/jobs/facharztin-facharzt-heimarztpraxis-zurich-1626-c"
  }
};
const archived = {
  "id": "seiro-6d72227d37c4",
  "slug": "specialista-specialista-heimarztpraxis-zurich-seiro-seiro-gmbh-zurich-zurich",
  "companyKey": "seiro",
  "canton": "ZH",
  "slugByLocale": {
    "de": "facharztin-facharzt-heimarztpraxis-zurich-seiro-zurich-zurich-seiro-ch",
    "it": "specialista-specialista-heimarztpraxis-zurich-seiro-seiro-gmbh-zurich-zurich",
    "en": "facharztin-facharzt-heimarztpraxis-zurich-seiro-zurich-zurich-seiro-ch",
    "fr": "facharztin-facharzt-heimarztpraxis-zurich-seiro-zurich-zurich-seiro-ch"
  },
  "previousSlugsByLocale": {
    "it": [
      "facharztin-facharzt-heimarztpraxis-zurich-seiro-zurich-zurich-seiro-ch"
    ],
    "en": [
      "specialist-specialist-heimarztpraxis-zurich-seiro-seiro-gmbh-zurich-zurich"
    ],
    "fr": [
      "specialiste-specialiste-heimarztpraxis-zurich-seiro-seiro-gmbh-zurich-zurich"
    ]
  },
  "sourceIdentity": "url:https://seiro.ch/jobs/facharztin-facharzt-heimarztpraxis-zurich-1626-c",
  "firstSeenAt": "2026-11-15T09:29:16.368Z",
  "routeOwners": [
    {
      "locale": "it",
      "slug": "specialista-specialista-heimarztpraxis-zurich-seiro-seiro-gmbh-zurich-zurich",
      "path": "/cerca-lavoro-ticino/specialista-specialista-heimarztpraxis-zurich-seiro-seiro-gmbh-zurich-zurich",
      "canton": "TI"
    },
    {
      "locale": "en",
      "slug": "specialista-specialista-heimarztpraxis-zurich-seiro-seiro-gmbh-zurich-zurich",
      "path": "/en/find-jobs-zurich/specialista-specialista-heimarztpraxis-zurich-seiro-seiro-gmbh-zurich-zurich",
      "canton": "ZH"
    },
    {
      "locale": "de",
      "slug": "specialista-specialista-heimarztpraxis-zurich-seiro-seiro-gmbh-zurich-zurich",
      "path": "/de/jobs-in-zurich/specialista-specialista-heimarztpraxis-zurich-seiro-seiro-gmbh-zurich-zurich",
      "canton": "ZH"
    },
    {
      "locale": "fr",
      "slug": "specialista-specialista-heimarztpraxis-zurich-seiro-seiro-gmbh-zurich-zurich",
      "path": "/fr/trouver-emploi-zurich/specialista-specialista-heimarztpraxis-zurich-seiro-seiro-gmbh-zurich-zurich",
      "canton": "ZH"
    }
  ],
  "previousSlugs": [
    "specialist-specialist-heimarztpraxis-zurich-seiro-seiro-gmbh-zurich-zurich",
    "specialiste-specialiste-heimarztpraxis-zurich-seiro-seiro-gmbh-zurich-zurich"
  ]
};

it('fails closed without exact evidence, on duplicate provider ownership and on any competing route', () => {
  const [plan] = planSeiroArchiveContinuity([active], [archived]);
  expect(plan?.routes).toHaveLength(11);
  expect(plan?.routes.find(({ source }) => source.startsWith('/cerca-lavoro-ticino/'))?.target)
    .toBe('/cerca-lavoro-zurigo/' + active.slugByLocale.it + '/');
  expect(planSeiroArchiveContinuity([{ ...active, seiroExactPosting: undefined }], [archived])).toEqual([]);
  expect(planSeiroArchiveContinuity([active, { ...active, id: 'other-owner' }], [archived])).toEqual([]);
  const unrelatedOwner = {
    ...active, id: 'other-active', url: 'https://example.org/job', seiroExactPosting: null,
  };
  expect(planSeiroArchiveContinuity([active, unrelatedOwner], [archived])).toEqual([]);
  expect(planSeiroArchiveContinuity([active], [
    archived, { ...unrelatedOwner, canton: 'XX', slug: archived.slug },
  ])).toEqual([]);
  const collision = { ...archived, id: 'other-archive', sourceIdentity: 'url:https://example.org/job' };
  expect(planSeiroArchiveContinuity([active], [archived, collision])).toEqual([]);
  const sampled = collectSeiroArchiveContinuityCandidates([active], [archived])!;
  sampled.observe(archived, false);
  sampled.observe(structuredClone(archived), true);
  expect(sampled.plans()).toEqual([plan]);
  sampled.observe(collision, true);
  expect(sampled.plans()).toEqual([]);
});

it('preserves case from the listing to exact detail and continuity evidence', () => {
  const payload = JSON.stringify({
    currentPage: 1, lastPage: 1, perPage: 25, total: 1,
    records: [{ path: '/Role-Zurich', id: 555, title: 'Role Zurich' }],
  });
  const expectedUrl = 'https://seiro.ch/jobs/Role-Zurich';
  const [listed] = extractSeiroListingCandidates(payload);
  expect(listed.url).toBe(expectedUrl);
  const { url } = listed;
  const lowerCaseUrl = 'https://seiro.ch/jobs/role-zurich';
  const canonical = (href: string) => `<link rel="canonical" href="${href}">`;
  const identities = seiroCompletePostingIdentities(payload, 'https://seiro.ch/api/vacancies?taxonomies=8');
  expect(identities.get(url)).toBe(555);
  expect(identities.has(lowerCaseUrl)).toBe(false);
  expect(seiroDetailHasExactCanonical(canonical(url), lowerCaseUrl, url)).toBe(false);
  expect(seiroDetailHasExactCanonical(canonical(lowerCaseUrl), url, url)).toBe(false);
  const detailMatches = seiroDetailHasExactCanonical(canonical(url), url, url);
  expect(detailMatches).toBe(true);
  const providerId = detailMatches && identities.get(url);
  const live = {
    id: 'seiro-other-exact-owner', companyKey: 'seiro', url, canton: 'ZH',
    firstSeenAt: '2026-10-01T01:01:01.000Z', slug: 'current-practice',
    seiroExactPosting: { providerId, url },
  };
  const old = {
    id: live.id, companyKey: live.companyKey, canton: live.canton,
    firstSeenAt: live.firstSeenAt, sourceIdentity: 'url:' + url,
    slug: 'old-practice', slugByLocale: { en: 'old-practice-en' },
  };
  expect(planSeiroArchiveContinuity([live], [old])).toEqual([{
    ownerId: live.id, canton: 'ZH', routes: [
      { locale: 'it', source: '/cerca-lavoro-zurigo/old-practice/', target: '/cerca-lavoro-zurigo/current-practice/' },
      { locale: 'en', source: '/en/find-jobs-zurich/old-practice-en/', target: '/en/find-jobs-zurich/current-practice/' },
    ],
  }]);
  expect(planSeiroArchiveContinuity([live], [{ ...old, sourceIdentity: 'url:' + lowerCaseUrl }])).toEqual([]);
  expect(planSeiroArchiveContinuity([{ ...live, seiroExactPosting: { providerId, url: lowerCaseUrl } }], [old])).toEqual([]);
  expect(planSeiroArchiveContinuity([live], [{
    ...old, routeOwners: [{
      canton: 'TI', locale: 'it', slug: 'old-practice',
      path: '/cerca-lavoro-ticino/old-practice/',
    }],
  }])).toEqual([]);
});

it('resolves all eleven historical paths to four current active pages while retaining the archive', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'seiro-archive-render-'));
  const data = path.join(root, 'data');
  const dist = path.join(root, 'dist');
  const slice = path.join(data, 'jobs/expired/by-crawler');
  const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
  const description = 'Unsere Praxis sucht eine erfahrene Fachperson für die allgemeine innere Medizin. Sie betreuen die Patientinnen und Patienten, koordinieren die ambulante Versorgung und unterstützen unser Team bei der Planung und Weiterentwicklung. Wir bieten eine gründliche Einführung und regelmässige Weiterbildung im interdisziplinären Team.';
  const shared = {
    title: 'Facharzt für allgemeine innere Medizin', company: 'Seiro GmbH',
    location: 'Zürich', addressLocality: 'Zürich', postalCode: '8001',
    sourceLang: 'de', datePosted: daysAgo(3), crawledAt: daysAgo(1),
    postingDateSource: 'reported', description, employmentType: 'FULL_TIME',
    titleByLocale: { it: 'Medico internista', en: 'Internal medicine doctor', de: 'Facharzt', fr: 'Médecin interniste' },
    descriptionByLocale: { it: description, en: description, de: description, fr: description },
  };
  const archive = { ...shared, ...archived, expiredAt: daysAgo(2) };
  const [plan] = planSeiroArchiveContinuity([active], [archived]);
  try {
    fs.mkdirSync(slice, { recursive: true });
    fs.mkdirSync(dist);
    fs.symlinkSync(path.resolve('scripts'), path.join(root, 'scripts'), 'dir');
    fs.copyFileSync(path.resolve('data/canton-url-slugs.json'), path.join(data, 'canton-url-slugs.json'));
    fs.writeFileSync(path.join(dist, 'index.html'),
      '<!doctype html><html><head><script type="module" src="/assets/index-test.js"></script></head><body><div id="root"></div></body></html>');
    fs.writeFileSync(path.join(data, 'jobs.json'), JSON.stringify([{ ...shared, ...active }]));
    fs.writeFileSync(path.join(data, 'expired-jobs.json'), JSON.stringify([archive]));
    fs.writeFileSync(path.join(slice, 'seiro.json'), JSON.stringify([archive]));
    const tracked: Record<string, Record<string, string>> = {};
    for (const { source, locale } of plan.routes) {
      const leaf = source.split('/').at(-2)!;
      (tracked[leaf] ??= {})[locale] ??= source;
    }
    writeAllKnownJobSlugs(tracked, root);
    vi.stubEnv('BUILD_LOCALE', '');
    const { employerProfilePagesPlugin } = await import('../build-plugins/employerProfilePagesPlugin');
    const { localeJobsSplitPlugin } = await import('../build-plugins/localeJobsSplitPlugin');
    const { jobsSeoPagesPlugin } = await import('../build-plugins/jobsSeoPagesPlugin');
    await (employerProfilePagesPlugin(root).closeBundle as () => Promise<void>)();
    (localeJobsSplitPlugin(root).closeBundle as () => void)();
    await (jobsSeoPagesPlugin(root).closeBundle as () => Promise<void>)();

    const read = (route: string) => fs.readFileSync(path.join(dist, route, 'index.html'), 'utf8');
    expect(new Set(plan.routes.map(({ target }) => target)).size).toBe(4);
    expect(plan.routes.filter(({ source, target }) => source !== target)).toHaveLength(8);
    for (const { source, target } of plan.routes) {
      const canonical = 'https://frontaliereticino.ch' + target;
      const sourceHtml = read(source);
      expect(hasExactCanonicalHref(sourceHtml, canonical), source).toBe(true);
      expect(sourceHtml).not.toContain('__EXPIRED_JOB_DATA__');
      if (source !== target) expect(sourceHtml).toContain(`location.replace("${canonical}"`);
      expect(read(target)).toContain('"value":"' + active.id + '"');
    }
    expect(JSON.parse(fs.readFileSync(path.join(slice, 'seiro.json'), 'utf8'))).toEqual([archive]);
  } finally {
    vi.unstubAllEnvs();
    fs.rmSync(root, { recursive: true, force: true });
  }
}, 120_000);
