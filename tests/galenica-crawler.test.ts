/**
 * Galenica crawler — Swiss-item filter tests.
 *
 * Sibling fix of the UBS resolveSwissLocation guard (see
 * tests/ubs-crawler.test.ts) — issue #3055 item 3 (item 2 is the UBS
 * counterpart). Both `inferAnyCanton(city)` branches used to bypass their
 * respective region/state validity check, so a foreign job whose city name
 * happens to alias a Swiss canton could incorrectly survive as Swiss.
 *
 * Importing update-galenica-jobs.mjs is safe: its `main()` call is guarded by
 * `process.argv[1] === fileURLToPath(import.meta.url)`, so importing it for
 * `isSwissGalenicaItem` does not trigger a live crawl.
 */
import { afterEach, describe, it, expect, vi } from 'vitest';

import {
  buildGalenicaJob,
  buildGalenicaSoliqueDescription,
  enrichFromYoustyProfile,
  galenicaHandoffQuarantineBlocksPublication,
  galenicaWorkLocation,
  galenicaWorkplaceLine,
  isGalenicaCompanyBlurb,
  isSwissGalenicaItem,
  mergeGalenicaRecords,
  partitionGalenicaJobs,
  resolveGalenicaCanton,
} from '../scripts/update-galenica-jobs.mjs';
import { SWISS_CANTONS } from '../scripts/lib/crawler-location-config.mjs';
import { buildObservedHttpsApplyUrlHousekeepingProof } from '../scripts/lib/https-url.mjs';

const TRUSTED_TEST_APPLY_URL = 'https://recruitingapp-2883.umantis.com/Vacancies/7417/Application/CheckLogin/1';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('isSwissGalenicaItem (issue #3055 item 3)', () => {
  it('rejects a populated non-Swiss state even when the city aliases a Swiss canton', () => {
    // "Lugano" resolves to TI via the shared inferAnyCanton fuzzy city-name
    // match. "BY" (Bavaria) is a populated, clearly non-Swiss state code.
    // Pre-fix this item would have survived the filter purely on the city
    // alias, ignoring the foreign state. Post-fix it must be rejected.
    const item = { contact: { state: 'BY', city: 'Lugano' } };
    expect(SWISS_CANTONS.BY).toBeUndefined(); // sanity: not a Swiss canton code
    expect(isSwissGalenicaItem(item)).toBe(false);
  });

  it('keeps an item with a recognized Swiss canton state', () => {
    const item = { contact: { state: 'TI', city: 'Bellinzona' } };
    expect(isSwissGalenicaItem(item)).toBe(true);
  });

  it('uses an unambiguous city when the populated contact state conflicts', () => {
    expect(resolveGalenicaCanton({ state: 'TI', city: 'Zürich' })).toBe('ZH');
  });

  it('keeps an item with a blank state and a Swiss city alias (no regression)', () => {
    const item = { contact: { state: '', city: 'Lugano' } };
    expect(isSwissGalenicaItem(item)).toBe(true);
  });

  it('rejects an item with a blank state and a non-Swiss city', () => {
    const item = { contact: { state: '', city: 'Berlin' } };
    expect(isSwissGalenicaItem(item)).toBe(false);
  });

  it('rejects a one-character locality even when the source canton is valid', () => {
    const item = { contact: { state: 'TI', city: 'S' } };
    expect(resolveGalenicaCanton(item.contact)).toBe('');
    expect(isSwissGalenicaItem(item)).toBe(false);
  });

  it('accepts Swiss localities resolved through the source canton', () => {
    expect(isSwissGalenicaItem({ contact: { state: 'VD', city: 'Blonay' } })).toBe(true);
    expect(isSwissGalenicaItem({ contact: { state: 'BE', city: 'Wabern' } })).toBe(true);
  });

  it('rejects an explicit foreign country even when the city aliases Switzerland', () => {
    expect(isSwissGalenicaItem({ contact: { country: 'IT', state: '', city: 'Lugano' } })).toBe(false);
  });
});

describe('Galenica source city/state consistency (issue #11049)', () => {
  const SION_SOURCE_STATE_MISMATCH = {
    id: '3138488.4071080',
    lang: 'it',
    contact: { firm: 'Galenica AG', street: 'Untermattweg 8', zip: '3001', city: 'Bern', state: 'VD' },
    textblocks: {
      jobtitle: 'Farmacista',
      worklocationaddress: '<b>Farmacia Galenica Sion</b><br/>Rue de Lausanne 12<br/>1950 Sion',
      worklocationbranch: 'Farmacia Galenica Sion',
      georegion: 'CH-VD',
      canton: 'VD',
    },
  };

  const MOUTIER_SOURCE_STATE_MISMATCH = {
    id: '12692287',
    lang: 'it',
    contact: {
      firm: 'Amavita',
      street: 'Centre Coop, Rue Industrielle 16',
      zip: '2740',
      city: 'Moutier',
      state: 'BE',
    },
    textblocks: { jobtitle: 'Assistente di farmacia AFC' },
  };

  it('resolves the Solique Sion address from the city, not the stale source state', () => {
    const location = galenicaWorkLocation(SION_SOURCE_STATE_MISMATCH);
    expect(location).toMatchObject({ city: 'Sion', state: 'VD' });
    expect(resolveGalenicaCanton(location)).toBe('VS');
    expect(buildGalenicaJob([SION_SOURCE_STATE_MISMATCH], { youstyEnrichment: { applyUrl: TRUSTED_TEST_APPLY_URL } }).job).toMatchObject({
      location: 'Sion',
      canton: 'VS',
      addressRegion: 'VS',
    });
  });

  it('resolves the Moutier apprenticeship from the city, not the contact state', () => {
    const location = galenicaWorkLocation(MOUTIER_SOURCE_STATE_MISMATCH);
    expect(location).toMatchObject({ city: 'Moutier', state: 'BE' });
    expect(resolveGalenicaCanton(location)).toBe('JU');
    expect(buildGalenicaJob([MOUTIER_SOURCE_STATE_MISMATCH], { youstyEnrichment: { applyUrl: TRUSTED_TEST_APPLY_URL } }).job).toMatchObject({
      location: 'Moutier',
      canton: 'JU',
      addressRegion: 'JU',
    });
  });
});

// Minimized from the live Solique feed (jobs.galenica.com …/solique/scripts/data.json,
// id 3136693.4067072, 2026-09-29): `contact` is the RECRUITER (always Galenica AG,
// Untermattweg 8, 3001 Bern); the branch and its address live in the textblocks.
const SOLIQUE_VACANCY = {
  id: '3136693.4067072',
  lang: 'de',
  publication: { start: '2026-09-19' },
  contact: { firm: 'Galenica AG', street: 'Untermattweg 8', zip: '3001', city: 'Bern' },
  textblocks: {
    jobtitle: 'Pharma-Assistent / Pharma-Assistentin (w/m/d)',
    introductorytext: '',
    taskstitle: 'Das kannst du bewirken',
    tasks: '<ul><li>Die kompetente Beratung unserer Kundinnen und Kunden liegt dir am Herzen – du gibst ihnen jederzeit ein willkommenes Gefühl</li><li>Dein Fachwissen teilst du gerne mit dem ganzen Team</li></ul>',
    profiletitle: 'Das bringst du mit',
    profile: '<ul><li>Abgeschlossene Ausbildung als Pharma-Assistent/in oder PTA </li><li>Deutsch mindestens Niveau B2</li></ul>',
    additionalinformation: '',
    workingenvironmenttitle: 'Arbeitswelt',
    workingenvironment: '',
    benefitstitle: 'Das bieten wir dir',
    benefit1text: '<b>5 Wochen Ferien</b>, mit der Möglichkeit bis zu 10 Ferientage zusätzlich zu kaufen oder unbezahlten Urlaub zu nehmen',
    benefit2text: '<b>Diverse Rabatte</b> in unseren Apotheken und bei weiteren Top-Marken',
    benefit3text: '',
    benefitstext: 'Benefits können je nach Bereich / Stelle leicht abweichen',
    aboutustitle: 'Über uns',
    aboutus: '<b>Das grösste Apothekennetz</b><br/>Amavita ist ein Unternehmen im Galenica Netzwerk.',
    worklocationtitle: 'Arbeitsort',
    worklocationaddress: '<b>Amavita Apotheke im Bahnhof Thun</b><br/>Seestrasse 2<br/>3600 Thun',
    worklocationbranch: 'Amavita Apotheke im Bahnhof Thun',
    location: '3600 Thun',
    applybuttonlink: 'https://recruitingapp-2883.umantis.com/Vacancies/7417/Application/CheckLogin/1?lang=ger&source=Galenica - Internet&srcText=Galenica - Internet&search=1',
    georegion: '',
    canton: '',
    contacttext: 'Ist das die passende Stelle für dich? Dann bewirb dich direkt über unser Online-Tool.',
    emailsubject: 'Interessante Stellenausschreibung bei Amavita',
  },
};

// Apprenticeship items of the same feed carry only a title and a Yousty link;
// their contact IS the branch.
const APPRENTICESHIP_VARIANTS = [
  { id: '12692283', lang: 'de', contact: { firm: 'Amavita', street: 'Place du Lignon 19', zip: '1219', city: 'Le Lignon', state: 'GE' }, textblocks: { jobtitle: 'Fachmann/-frau Apotheke EFZ (alt Pharma-Assistent/in EFZ)', profilelink: 'https://www.yousty.ch/de-CH/lehrstellen/profile/12692283-fachmann-frau-apotheke-efz-le-lignon-ge-amavita' } },
  { id: '12692283', lang: 'it', contact: { firm: 'Amavita', street: 'Place du Lignon 19', zip: '1219', city: 'Le Lignon', state: 'GE' }, textblocks: { jobtitle: 'Assistente di farmacia AFC', profilelink: 'https://www.yousty.ch/de-CH/lehrstellen/profile/12692283-fachmann-frau-apotheke-efz-le-lignon-ge-amavita' } },
];

const SEEWEN_HOMONYM_VARIANTS = [
  {
    id: '12692413',
    lang: 'it',
    contact: {
      firm: 'Coop Vitality',
      street: 'Seewen Markt, Steinbislin 7',
      zip: '6423',
      city: 'Seewen',
      state: 'SZ',
    },
    textblocks: {
      jobtitle: 'Assistente di farmacia AFC',
      profilelink: 'https://www.yousty.ch/it-CH/posti-di-apprendistato/profili/12692413-assistente-di-farmacia-afc-seewen-sz-coop-vitality',
    },
  },
];

// Yousty profile text of 12692278 (Amavita Lausanne), 2026-09-29 — the same text
// Amavita publishes for every Lausanne pharmacy; only the workplace differs.
const YOUSTY_TEXT = [
  'Tu t’intéresses à une place d’apprentissage en tant qu’Assistante / Assistant en pharmacie CFC ? Youpi ! 🥳',
  'Amavita est le plus grand réseau de pharmacies de Suisse et accompagne au quotidien les personnes pour toutes les questions liées à la santé et au bien-être. Grâce à nos nombreux points de vente répartis dans toute la Suisse, nous sommes proches de nos clientes et clients.',
  'Ce qui t’attend chez nous:',
  '- Tu conseilles et accompagnes notre clientèle et lui fais toujours sentir qu’elle est la bienvenue',
  '- Tu renseignes sur les médicaments, les produits de soins ainsi que les remèdes naturels',
].join('\n\n');

const LEGACY_BLURB = 'Assistente di farmacia AFC presso Amavita (Gruppo Galenica), con sede a Lausanne, Place St-François 5, Svizzera. Galenica è il principale gruppo svizzero nel settore sanitario e gestisce la più grande rete di farmacie del Paese, con i marchi Amavita, Sun Store e Coop Vitality.';

function apprenticeship(id: string, street: string, zip: string) {
  const contact = { firm: 'Amavita', street, zip, city: 'Lausanne', state: 'VD' };
  return [
    { id, lang: 'fr', contact, textblocks: { jobtitle: 'Assistant/e en pharmacie CFC', profilelink: `https://www.yousty.ch/fr-CH/places-d-apprentissage/profils/${id}-assistant-e-en-pharmacie-cfc-lausanne-vd-amavita` } },
    { id, lang: 'it', contact, textblocks: { jobtitle: 'Assistente di farmacia AFC', profilelink: `https://www.yousty.ch/de-CH/lehrstellen/profile/${id}-fachmann-frau-apotheke-efz-lausanne-vd-amavita` } },
  ];
}

const withYousty = (variants: ReturnType<typeof apprenticeship>) => buildGalenicaJob(variants, {
  youstyEnrichment: { description: YOUSTY_TEXT, sourceLang: 'fr', applyUrl: TRUSTED_TEST_APPLY_URL, sourceObserved: true },
});

describe('Galenica Solique content (flat 243/249: the blurb replaced the posting)', () => {
  it('publishes tasks, profile and benefits as markdown lists, without contact/apply chrome', () => {
    const md = buildGalenicaSoliqueDescription(SOLIQUE_VACANCY.textblocks);
    expect(md).toContain('## Das kannst du bewirken\n\n- Die kompetente Beratung unserer Kundinnen und Kunden');
    expect(md).toContain('## Das bringst du mit\n\n- Abgeschlossene Ausbildung als Pharma-Assistent/in oder PTA\n- Deutsch mindestens Niveau B2');
    expect(md).toContain('- 5 Wochen Ferien, mit der Möglichkeit bis zu 10 Ferientage');
    expect(md).not.toMatch(/Online-Tool|Stellenausschreibung bei/);
    expect(isGalenicaCompanyBlurb(md)).toBe(false);
  });

  it('returns nothing for an apprenticeship stub without tasks or profile', () => {
    expect(buildGalenicaSoliqueDescription(APPRENTICESHIP_VARIANTS[0].textblocks)).toBe('');
  });

  it('locates a vacancy at its branch, not at the recruiter address', () => {
    expect(galenicaWorkLocation(SOLIQUE_VACANCY)).toMatchObject({ city: 'Thun', zip: '3600', street: 'Seestrasse 2', branch: 'Amavita Apotheke im Bahnhof Thun' });
    expect(galenicaWorkLocation(APPRENTICESHIP_VARIANTS[0])).toMatchObject({ city: 'Le Lignon', state: 'GE' });
    expect(isSwissGalenicaItem(SOLIQUE_VACANCY)).toBe(true);
  });

  it('opens the vacancy with the branch line in the language of the body', () => {
    const { job } = buildGalenicaJob([SOLIQUE_VACANCY]);
    expect(job.location).toBe('Thun');
    expect(job.canton).toBe('BE');
    expect(job.sourceLang).toBe('de');
    expect(Object.keys(job.descriptionByLocale)).toEqual(['de']);
    expect(job.description).toMatch(/^\*\*Arbeitsort:\*\* Amavita Apotheke im Bahnhof Thun, Seestrasse 2, 3600 Thun\n\n## Das kannst du bewirken/);
    expect(galenicaWorkplaceLine({ branch: 'Amavita', street: 'Place du Lignon 19', zip: '1219', city: 'Le Lignon' }, 'it'))
      .toBe('**Luogo di lavoro:** Amavita, Place du Lignon 19, 1219 Le Lignon');
  });

  it('uses a source-backed HTTPS application link and quarantines a source-confirmed missing handoff', () => {
    const { job } = buildGalenicaJob([SOLIQUE_VACANCY]);
    expect(job.applyUrl).toBe('https://recruitingapp-2883.umantis.com/Vacancies/7417/Application/CheckLogin/1?lang=ger&source=Galenica%20-%20Internet&srcText=Galenica%20-%20Internet&search=1');

    const withoutTrustedHandoff = buildGalenicaJob([{
      ...SOLIQUE_VACANCY,
      textblocks: { ...SOLIQUE_VACANCY.textblocks, applybuttonlink: 'http://apply.example.test/job/7417' },
    }], { youstyEnrichment: { applyUrl: 'https://apply.example.test/job/7417' } });
    expect(withoutTrustedHandoff.job).toMatchObject({ applyUrl: '' });
    expect(withoutTrustedHandoff.skip).toBeUndefined();
    expect(withoutTrustedHandoff.quarantine).toMatchObject({
      reason: 'official source has no trusted HTTPS application destination',
      job: { applyUrl: '' },
    });
  });

  it('quarantines a Yousty vacancy only after its source profile confirms no application handoff', async () => {
    const variants = apprenticeship('12692302', 'Rue de Bourg 8', '1003');
    const profileUrl = variants[0].textblocks.profilelink;
    const profileHtml = `<noscript><h2>Lehrstellenbeschreibung</h2><div>${YOUSTY_TEXT}</div></noscript>`;
    const fetchMock = vi.fn(async () => new Response(profileHtml, { status: 200, headers: { 'content-type': 'text/html' } }));
    vi.stubGlobal('fetch', fetchMock);

    const youstyEnrichment = await enrichFromYoustyProfile(variants, 1000);
    const result = buildGalenicaJob(variants, { youstyEnrichment });

    expect(fetchMock).toHaveBeenCalledWith(profileUrl, expect.objectContaining({ method: 'GET' }));
    expect(result.skip).toBeUndefined();
    expect(result.job.description).toContain('Tu t’intéresses à une place d’apprentissage');
    expect(result.job.applyUrl).toBe('');
    expect(result.quarantine).toMatchObject({ job: { applyUrl: '' } });
  });

  it('uses the explicit Yousty widget URL as the application handoff', async () => {
    const variants = apprenticeship('12692304', 'Rue de Bourg 8', '1003');
    const profileUrl = `${variants[0].textblocks.profilelink}?widget=60fe46a6-e22b-4512-ae18-ab0157fbb01d`;
    variants[0] = { ...variants[0], textblocks: { ...variants[0].textblocks, profilelink: profileUrl } };
    const profileHtml = `<noscript><h2>Lehrstellenbeschreibung</h2><div>${YOUSTY_TEXT}</div></noscript>`;
    vi.stubGlobal('fetch', vi.fn(async () => new Response(profileHtml, { status: 200, headers: { 'content-type': 'text/html' } })));

    const youstyEnrichment = await enrichFromYoustyProfile(variants, 1000);
    const result = buildGalenicaJob(variants, { youstyEnrichment });

    expect(youstyEnrichment).toMatchObject({ applyUrl: profileUrl, sourceObserved: true });
    expect(result.job.applyUrl).toBe(profileUrl);
    expect(result.quarantine).toBeUndefined();
  });

  it('does not treat a failed Yousty profile fetch as proof that the handoff is missing', () => {
    const result = buildGalenicaJob(apprenticeship('12692303', 'Rue de Bourg 8', '1003'), {
      youstyEnrichment: { applyUrl: '', sourceObserved: false },
    });
    expect(result.noSourceDescription).toBe(true);
    expect(result.quarantine).toBeUndefined();
  });

  it('keeps the Yousty text as source-locale content, after the workplace line', () => {
    const { job, thinSourceDescription } = withYousty(apprenticeship('12692278', 'Route des Plaines-du-Loup 2', '1018'));
    expect(thinSourceDescription).toBeUndefined();
    expect(job.title).toBe('Assistente di farmacia AFC');
    expect(job.sourceLang).toBe('fr');
    expect(job.description).toBe(`**Lieu de travail:** Amavita, Route des Plaines-du-Loup 2, 1018 Lausanne\n\n${YOUSTY_TEXT}`);
    expect(job.descriptionByLocale).toEqual({ fr: job.description });
    expect(job.descriptionIt).toBeUndefined();
  });

  it('retains the source canton for the Seewen homonym after locality normalization', () => {
    const { job } = buildGalenicaJob(SEEWEN_HOMONYM_VARIANTS, {
      youstyEnrichment: { description: YOUSTY_TEXT, sourceLang: 'it', applyUrl: TRUSTED_TEST_APPLY_URL },
    });
    expect(job.location).toBe('Seewen');
    expect(job.addressLocality).toBe('Seewen');
    expect(job.canton).toBe('SZ');
    expect(job.sourceLocationCanton).toBe('SZ');
    expect(job.postalCode).toBe('6423');
    expect(job.streetAddress).toBe('Seewen Markt, Steinbislin 7');
  });

  it('never builds a blurb: no source text → flagged, empty description', () => {
    const result = buildGalenicaJob(APPRENTICESHIP_VARIANTS, { youstyEnrichment: { applyUrl: TRUSTED_TEST_APPLY_URL } });
    expect(result.noSourceDescription).toBe(true);
    expect(result.job.description).toBe('');
    expect(result.job.descriptionByLocale).toEqual({});
  });

  it('flags a source text under 50 words as thin', () => {
    const short = buildGalenicaJob(APPRENTICESHIP_VARIANTS, {
      youstyEnrichment: { description: 'Wir bieten eine abwechslungsreiche und spannende Lehrstelle als Drogist/in EFZ.', sourceLang: 'de', applyUrl: TRUSTED_TEST_APPLY_URL },
    });
    expect(short.thinSourceDescription).toBe(true);
  });
});

describe('Galenica run partition and merge', () => {
  it('does not grace-retain a previous record whose location is now empty', () => {
    const valid = withYousty(apprenticeship('12692307', 'Rue de Bourg 8', '1003')).job;
    const staleWithoutLocation = {
      ...valid,
      location: '',
      addressLocality: '',
    };

    const { jobs, stats } = mergeGalenicaRecords([staleWithoutLocation], { jobs: [] });

    expect(jobs).toEqual([]);
    expect(stats.removed).toBe(1);
  });

  it('recovers history when a malformed stored row matches a valid fresh row', { timeout: 30_000 }, () => {
    const fresh = withYousty(apprenticeship('12692308', 'Rue de Bourg 8', '1003')).job;
    const staleWithoutLocation = {
      ...fresh,
      location: '',
      addressLocality: '',
      slug: 'galenica-legacy-slug',
      slugByLocale: { it: 'galenica-legacy-slug' },
    };

    const { jobs } = mergeGalenicaRecords([staleWithoutLocation], { jobs: [fresh] });

    expect(jobs).toHaveLength(1);
    expect(jobs[0].location).toBe(fresh.location);
    expect(JSON.stringify(jobs[0].previousSlugsByLocale || jobs[0].previousSlugs || {}))
      .toContain('galenica-legacy-slug');
  });

  it('recovers source text when a malformed stored row matches a no-source row', () => {
    const fresh = withYousty(apprenticeship('12692309', 'Rue de Bourg 8', '1003')).job;
    const staleWithoutLocation = {
      ...fresh,
      location: '',
      addressLocality: '',
      description: YOUSTY_TEXT,
      sourceLang: 'fr',
      descriptionByLocale: { fr: YOUSTY_TEXT },
    };
    const noSource = { ...fresh, description: '', descriptionByLocale: {}, sourceLang: '' };

    const { jobs } = mergeGalenicaRecords([staleWithoutLocation], { noSource: [noSource] });

    expect(jobs).toHaveLength(1);
    expect(jobs[0].location).toBe(fresh.location);
    expect(jobs[0].description).toBe(YOUSTY_TEXT);
  });

  it('removes a previously published vacancy only when the official source observed it without HTTPS handoff', () => {
    const candidate = buildGalenicaJob([{
      ...SOLIQUE_VACANCY,
      textblocks: { ...SOLIQUE_VACANCY.textblocks, applybuttonlink: '' },
    }]);
    expect(candidate.quarantine).toBeDefined();

    const prior = { ...candidate.job, slug: 'galenica-previous-slug' };
    const { jobs, stats } = mergeGalenicaRecords([prior], {
      jobs: [],
      quarantined: [candidate.job],
    });
    expect(jobs).toEqual([]);
    expect(stats.quarantined).toEqual([candidate.job]);

    const proof = buildObservedHttpsApplyUrlHousekeepingProof({
      priorJobs: [prior],
      observedJobs: [candidate.job],
      keyFor: (job) => job.url,
    });
    expect(proof).toHaveLength(1);
    expect(proof[0]).toMatchObject({ job: prior, definitive: true });
  });

  it('preserves a previously trusted handoff when the Yousty detail fetch failed', () => {
    const candidate = buildGalenicaJob(apprenticeship('12692304', 'Rue de Bourg 8', '1003'), {
      youstyEnrichment: { applyUrl: '', sourceObserved: false },
    });
    const prior = {
      ...candidate.job,
      applyUrl: TRUSTED_TEST_APPLY_URL,
      description: YOUSTY_TEXT,
      sourceLang: 'fr',
      descriptionByLocale: { fr: YOUSTY_TEXT },
    };
    const { jobs } = mergeGalenicaRecords([prior], {
      noSource: [candidate.job],
    });
    expect(jobs[0].applyUrl).toBe(TRUSTED_TEST_APPLY_URL);
  });

  it('blocks handoff quarantine when post-merge no-source rows leave the publishable slice empty', () => {
    const unpublishableA = buildGalenicaJob([{
      ...SOLIQUE_VACANCY,
      textblocks: { ...SOLIQUE_VACANCY.textblocks, applybuttonlink: '' },
    }]);
    const priorA = {
      ...unpublishableA.job,
      applyUrl: TRUSTED_TEST_APPLY_URL,
      description: buildGalenicaSoliqueDescription(SOLIQUE_VACANCY.textblocks),
    };
    const noSourceB = buildGalenicaJob(apprenticeship('12692305', 'Rue de Bourg 8', '1003'), {
      youstyEnrichment: { applyUrl: '', sourceObserved: false },
    });
    const discovery = {
      jobs: [],
      noSource: [noSourceB.job],
      thin: [],
      dropped: [],
      quarantined: [unpublishableA.job],
      handoffQuarantineCount: 1,
      handoffObservedCount: 1,
      handoffQuarantineSystemicBlocked: false,
    };

    const merged = mergeGalenicaRecords([priorA], discovery);
    expect(merged.jobs).toEqual([]);
    expect(galenicaHandoffQuarantineBlocksPublication(discovery, merged.jobs)).toBe(true);
  });

  it('keeps per-record quarantine publishable when post-merge siblings survive', () => {
    const survivor = withYousty(apprenticeship('12692306', 'Rue de Bourg 8', '1003')).job;
    expect(galenicaHandoffQuarantineBlocksPublication({
      handoffQuarantineCount: 1,
      handoffQuarantineSystemicBlocked: false,
    }, [survivor])).toBe(false);
  });

  it('keeps distinct branches of one city apart and collapses a true republication onto the lowest id', () => {
    const a = withYousty(apprenticeship('12692278', 'Route des Plaines-du-Loup 2', '1018'));
    const b = withYousty(apprenticeship('12692200', 'Place St-François 5', '1003'));
    const republished = withYousty(apprenticeship('12692299', 'Place St-François 5', '1003'));
    const { jobs, dropped } = partitionGalenicaJobs([a, republished, b]);
    expect(jobs.map((j) => j.url)).toEqual([a.job.url, b.job.url]);
    expect(dropped.map((d) => [d.dropped.url, d.kept.url])).toEqual([[republished.job.url, b.job.url]]);
  });

  it('keeps a stored source text when none was read, drops blurb-only records, keeps collapsed slugs as redirects', () => {
    const fresh = withYousty(apprenticeship('12692278', 'Route des Plaines-du-Loup 2', '1018'));
    const kept = withYousty(apprenticeship('12692200', 'Place St-François 5', '1003'));
    const republished = withYousty(apprenticeship('12692299', 'Place St-François 5', '1003'));
    const noText = buildGalenicaJob(apprenticeship('12692300', 'Rue de Bourg 8', '1003'), { youstyEnrichment: { applyUrl: TRUSTED_TEST_APPLY_URL } });
    const blurbOnly = buildGalenicaJob(apprenticeship('12692301', 'Rue du Petit-Chêne 38', '1003'), { youstyEnrichment: { applyUrl: TRUSTED_TEST_APPLY_URL } });
    const stored = [
      { ...fresh.job, description: LEGACY_BLURB, descriptionByLocale: { it: LEGACY_BLURB, fr: LEGACY_BLURB }, sourceLang: 'it', slug: 'old-12692278' },
      { ...kept.job, slug: 'kept-12692200' },
      { ...republished.job, slug: 'republished-12692299', slugByLocale: { it: 'republished-12692299' } },
      { ...noText.job, description: YOUSTY_TEXT, sourceLang: 'fr', descriptionByLocale: { fr: YOUSTY_TEXT }, slug: 'notext-12692300' },
      { ...blurbOnly.job, description: LEGACY_BLURB, sourceLang: 'it', descriptionByLocale: { it: LEGACY_BLURB }, slug: 'blurb-12692301' },
    ];
    const discovery = partitionGalenicaJobs([fresh, kept, republished, noText, blurbOnly]);
    const { jobs, stats } = mergeGalenicaRecords(stored, discovery);
    const byId = Object.fromEntries(jobs.map((j) => [j.url.split('=')[1], j]));
    expect(Object.keys(byId).sort()).toEqual(['12692200', '12692278', '12692300']);
    expect(stats.unpublished.map((j: { url: string }) => j.url.split('=')[1])).toEqual(['12692301']);
    expect(byId['12692278'].description.startsWith('**Lieu de travail:**')).toBe(true);
    expect(Object.values(byId['12692278'].descriptionByLocale).some((t) => isGalenicaCompanyBlurb(String(t)))).toBe(false);
    expect(byId['12692300'].description).toBe(YOUSTY_TEXT);
    expect(JSON.stringify(byId['12692200'].previousSlugsByLocale || byId['12692200'].previousSlugs || {})).toContain('republished-12692299');
  });
});
