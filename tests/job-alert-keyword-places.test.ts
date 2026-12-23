/**
 * «mestiere + città» in one keyword («infermiere lugano»): the town is read out
 * of the keyword, the role is matched as usual in the town's canton, the town's
 * jobs go first and, below five, the rest of the canton completes the email.
 *
 * Invented alerts, companies and listings; addresses on `@example.test`.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTownMatcher, readKeywordPlaces, splitAlertKeyword } from '../services/jobAlertKeywordParts.mjs';
import { buildAlertProfile, createAlertScorer, GEO_PREFERENCE_MIN_LOCAL } from '../services/jobAlertMatching.mjs';
import { createJobAlertCandidateIndex } from '../scripts/lib/job-alert-candidate-index.mjs';
import { buildAlertEmail, planAlertMatch } from '../scripts/send-job-alerts.mjs';
import { JOB_EMAIL_RANKING_VARIANTS, rankEmailJobs } from '../functions/src/lib/jobEmailRanking.js';

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse('2026-11-14T05:00:00Z');

let nextId = 0;
function job(patch: Record<string, unknown> = {}) {
  const id = `kp-${nextId++}`;
  return {
    id,
    slug: id,
    slugByLocale: {},
    titleByLocale: {},
    title: 'Infermiere diplomato',
    description: 'Cerchiamo personale curante per reparto di cure.',
    company: `Azienda ${id}`,
    category: 'sanità',
    sector: 'healthcare',
    location: 'Lugano',
    addressLocality: 'Lugano',
    canton: 'TI',
    contract: 'full-time',
    firstSeenAt: new Date(NOW - 10 * DAY).toISOString(),
    crawledAt: new Date(NOW - DAY / 2).toISOString(),
    ...patch,
  };
}
const inTown = (town: string, canton: string, count: number, patch: Record<string, unknown> = {}) =>
  Array.from({ length: count }, () => job({ location: town, addressLocality: town, canton, ...patch }));

const alert = (patch: Record<string, unknown> = {}) => ({
  id: 'alert-kp', email: 'kp@example.test', locale: 'it', keywords: ['infermiere lugano'], ...patch,
});

const context = (extra: Record<string, unknown> = {}): any => ({
  behaviorProfiles: new Map(),
  lastClickedUrlByEmail: new Map(),
  locationIndex: new Map(),
  cityToCanton: new Map(),
  subscriberProfiles: new Map(),
  now: NOW,
  compactMatches: true,
  allowDiscovery: false,
  ...extra,
});

const matches = (keywords: string[], row: object, patch: Record<string, unknown> = {}) =>
  createAlertScorer(buildAlertProfile(alert({ keywords, ...patch })), 'it')(row) > 0;

describe('splitAlertKeyword', () => {
  it.each([
    ['infermiere lugano', 'infermiere', ['Lugano']],
    ['infermiere a lugano', 'infermiere', ['Lugano']],
    ['Krankenpfleger in Bern', 'krankenpfleger', ['Bern']],
    ['infirmier à genève', 'infirmier', ['Genève']],
    ['nurse in zurich', 'nurse', ['Zürich']],
    ['developer zurigo', 'developer', ['Zurigo']],
    ['c++ developer zürich', 'c++ developer', ['Zürich']],
    ['lugano infermiere', 'infermiere', ['Lugano']],
    ['cuoco lugano e dintorni', 'cuoco', ['Lugano']],
    ['infermiere lugano ticino', 'infermiere', ['Lugano']],
    ['infermiere lugano mendrisio', 'infermiere', ['Lugano', 'Mendrisio']],
    ['infermiere (lugano)', 'infermiere', ['Lugano']],
    ['developer lugano 100%', 'developer', ['Lugano']],
    ['developer lugano.', 'developer', ['Lugano']],
    ['cuoco la chaux-de-fonds', 'cuoco', ['La Chaux-de-Fonds']],
    ['contabile san gallo', 'contabile', ['San Gallo']],
    ['pflege muri bei bern', 'pflege', ['Muri bei Bern']],
  ])('%s → %s', (keyword, role, labels) => {
    const split = splitAlertKeyword(keyword);
    expect(split.role).toBe(role);
    expect(split.towns.map((town) => town.label)).toEqual(labels);
  });

  it.each([
    'infermiere', 'social worker', 'it lugano', 'zurich insurance',
    // Ordinary words and employers that are also municipality names.
    'sales manager', 'addetto alle vendite', 'responsabile rolle', 'infirmier ems', 'laborant roche', 'operaio bosco',
  ])('leaves «%s» as typed', (keyword) => {
    expect(splitAlertKeyword(keyword)).toEqual({ role: keyword, towns: [], cantonOnly: false });
  });

  it.each(['lugano', 'zona Lugano', 'lugano ticino'])('«%s» is only a town: left as typed, and reported', (keyword) => {
    const split = splitAlertKeyword(keyword);
    expect(split.role).toBe(keyword);
    expect(split.towns).toEqual([]);
    expect(split.place?.towns.map((town) => town.label)).toEqual(['Lugano']);
  });

  it('a keyword that is only a town gives it to the others', () => {
    const towns = [{ name: 'lugano', label: 'Lugano' }];
    expect(readKeywordPlaces(['infermiere', 'lugano'])).toEqual({ roles: ['infermiere'], cantons: ['ti'], towns });
    expect(readKeywordPlaces(['infermiere', 'cuoco', 'lugano'])?.roles).toEqual(['infermiere', 'cuoco']);
    // Towns alone are words searched in the text, as before.
    expect(readKeywordPlaces(['lugano', 'mendrisio'])).toBeNull();
    expect(readKeywordPlaces(['lugano'])).toBeNull();
    expect(readKeywordPlaces(['infermiere', 'lugano'], ['zh'])).toBeNull();
  });

  it('a canton code after the town picks the town\'s canton', () => {
    expect(splitAlertKeyword('cuoco wil sg').towns).toEqual([{ name: 'wil', label: 'Wil', cantons: ['sg'] }]);
  });

  it('«canton berna» asks for the canton, not the city', () => {
    expect(readKeywordPlaces(['autista canton berna'])).toEqual({ roles: ['autista'], cantons: ['be'], towns: [] });
  });
});

describe('profile and hard filter', () => {
  it('«infermiere lugano» stays in Ticino and finds the role in other languages', () => {
    expect(matches(['infermiere lugano'], job({ title: 'Pflegefachperson HF', description: '' }))).toBe(true);
    expect(matches(['infermiere lugano'], job({ location: 'Genève', addressLocality: 'Genève', canton: 'GE' }))).toBe(false);
    expect(matches(['infermiere lugano'], job({ location: 'Locarno', addressLocality: 'Locarno' }))).toBe(true);
  });

  it('a role the taxonomy does not know is searched as typed, without the town', () => {
    const developer = job({ title: 'Frontend Developer', description: '', category: 'IT', sector: 'IT' });
    expect(matches(['developer lugano'], developer)).toBe(true);
    expect(matches(['developer lugano'], job())).toBe(false);
  });

  it('a backfilled board search reads the town the same way', () => {
    const profile = buildAlertProfile(
      alert({ keywords: ['developer lugano'], backfilled_from: 'newsletter_subscribers:test' }),
      { job_search_query: 'developer lugano' },
    );
    expect(profile.hardSearchQueries).toEqual(['developer']);
    expect(profile.cantons).toEqual(['ti']);
  });

  it('«infermiere», «lugano» reads like «infermiere lugano»', () => {
    const profile = buildAlertProfile(alert({ keywords: ['infermiere', 'lugano'] }));
    expect(profile.cantons).toEqual(['ti']);
    expect(profile.preferredTowns.map((town) => town.label)).toEqual(['Lugano']);
    const clerk = job({ title: 'Contabile', description: 'Ufficio a Lugano.', category: 'finanza', sector: 'finance' });
    expect(matches(['infermiere', 'lugano'], clerk)).toBe(false);
    expect(matches(['infermiere', 'lugano'], job())).toBe(true);
    // On its own the town is still a word of the listing.
    expect(matches(['lugano'], clerk)).toBe(true);
  });

  it('keeps the keywords as typed when not every keyword names a town', () => {
    const profile = buildAlertProfile(alert({ keywords: ['infermiere lugano', 'cuoco'] }));
    expect(profile.cantons).toEqual([]);
    expect(profile.preferredTowns).toEqual([]);
  });

  it('an explicit canton or city is never widened by the keyword', () => {
    const otherCanton = buildAlertProfile(alert({ cantonFilter: ['ZH'] }));
    expect(otherCanton.cantons).toEqual(['zh']);
    expect(otherCanton.preferredTowns).toEqual([]);

    const otherCity = buildAlertProfile(alert({ locations: ['Mendrisio'] }));
    expect(otherCity.cantons).toEqual([]);
    expect(otherCity.preferredTowns).toEqual([]);

    const twoCantons = buildAlertProfile(alert({ cantonFilter: ['TI', 'ZH'] }));
    expect(twoCantons.preferredTowns).toEqual([]);
  });

  it('a pinned alert ignores the keyword', () => {
    const profile = buildAlertProfile(alert({ specificCompanyKey: 'azienda-esempio' }));
    expect(profile.cantons).toEqual([]);
    expect(profile.preferredTowns).toEqual([]);
  });

  it('town field and canton: town or canton still passes, and the town goes first', () => {
    const patch = { locations: ['Lugano'], cantonFilter: ['TI'] };
    const only = (row: object) => matches(['infermiere'], row, patch);
    expect(only(job())).toBe(true);
    expect(only(job({ location: 'Locarno', addressLocality: 'Locarno' }))).toBe(true);
    expect(only(job({ location: 'Basel', addressLocality: 'Basel', canton: 'BS' }))).toBe(false);
    const profile = buildAlertProfile(alert({ keywords: ['infermiere'], ...patch }));
    expect(profile.preferredTowns.map((town) => town.label)).toEqual(['Lugano']);
  });

  it.each([
    ['without a canton the town field stays a filter', { locations: ['Lugano'] }],
    ['a canton outside the town', { locations: ['Lugano'], cantonFilter: ['ZH'] }],
    ['a second canton the town is not part of', { locations: ['Lugano'], cantonFilter: ['TI', 'ZH'] }],
    ['a value that is not a town', { locations: ['Lugano', 'Ticino'], cantonFilter: ['TI'] }],
  ])('no town goes first: %s', (_name, patch) => {
    expect(buildAlertProfile(alert({ keywords: ['infermiere'], ...patch })).preferredTowns).toEqual([]);
  });

  it('the town matcher reads the locality, not the region', () => {
    const inZurich = createTownMatcher([{ name: 'zurigo' }]);
    expect(inZurich({ location: 'Zürich', canton: 'ZH' })).toBe(true);
    expect(inZurich({ location: 'Winterthur', addressRegion: 'Zürich', canton: 'ZH' })).toBe(false);
  });
});

describe('same plan with and without the candidate index and the fast path', () => {
  const rows = [
    ...inTown('Lugano', 'TI', 2),
    ...inTown('Locarno', 'TI', 4),
    ...inTown('Zürich', 'ZH', 3),
    ...inTown('Lugano', 'TI', 2, { title: 'Frontend Developer', description: '', category: 'IT', sector: 'IT' }),
    ...inTown('Bellinzona', 'TI', 2, { title: 'Frontend Developer', description: '', category: 'IT', sector: 'IT' }),
  ];

  it.each([
    ['town in the keyword', {}],
    ['unknown role and town', { keywords: ['developer lugano'] }],
    ['town field and canton', { keywords: ['infermiere'], locations: ['Lugano'], cantonFilter: ['TI'] }],
    ['town as its own keyword', { keywords: ['infermiere', 'lugano'] }],
    ['city chosen, keyword with town', { locations: ['Lugano'] }],
  ])('%s', (_name, patch) => {
    const candidateIndex = createJobAlertCandidateIndex(rows, { nowMs: NOW });
    const run = (extra: Record<string, unknown>) => planAlertMatch(alert(patch), context(extra));
    const legacy = run({ recentJobs: rows });
    const indexed = run({ candidateIndex, candidateCursorMs: 0, planningFastpath: false });
    const fast = run({ candidateIndex, candidateCursorMs: 0 });
    const ids = (plan: any) => plan.matched.map((row: any) => row.id);

    expect(ids(legacy).length).toBeGreaterThan(0);
    expect(ids(indexed)).toEqual(ids(legacy));
    expect(ids(fast)).toEqual(ids(legacy));
    expect(fast.planningFastpath).toBe(true);
    expect(indexed.townPreference).toEqual(legacy.townPreference);
    expect(fast.townPreference).toEqual(legacy.townPreference);
  });
});

describe('town first survives the final ranking', () => {
  const preferred = createTownMatcher([{ name: 'lugano' }]);
  // The rest of the canton is newer, more relevant and preferred by affinity.
  const local = inTown('Lugano', 'TI', 2, { relevanceScore: 3, newnessAt: NOW - 30 * DAY, category: 'a' });
  const rest = inTown('Locarno', 'TI', 4, { relevanceScore: 9, newnessAt: NOW - DAY, category: 'b' });
  const config = { enabled: true, rollout: 1, affinityWeight: 1, treatmentVariant: 'affinity' };
  const options = { preferred, preferredFloor: GEO_PREFERENCE_MIN_LOCAL, limit: 10, now: NOW, config };

  it.each(Object.values(JOB_EMAIL_RANKING_VARIANTS))('variant %s', (variant) => {
    const ranked = rankEmailJobs([...rest, ...local], {
      ...options,
      variant,
      affinityScorer: (attributes: { category: string }) => (attributes.category === 'b' ? 1 : 0),
    });
    expect(ranked.map((row: any) => row.location)).toEqual(['Lugano', 'Lugano', 'Locarno', 'Locarno', 'Locarno', 'Locarno']);
    expect(ranked.map((row: any) => row.ranking.position)).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it('five in town: the rest is left out; four: it completes the list', () => {
    const five = inTown('Lugano', 'TI', 5);
    expect(rankEmailJobs([...rest, ...five], options).map((row: any) => row.id)).toEqual(five.map((row) => row.id));
    expect(rankEmailJobs([...rest, ...five.slice(1)], options)).toHaveLength(8);
  });

  it('counts the town jobs left by the per-employer cap', () => {
    const oneEmployer = inTown('Lugano', 'TI', 6, { company: 'Unico SA' });
    const ranked = rankEmailJobs([...oneEmployer, ...rest], options);
    expect(ranked.filter(preferred)).toHaveLength(3);
    expect(ranked).toHaveLength(7);
  });

  it('without a town nothing changes', () => {
    const list = [...rest, ...local];
    expect(rankEmailJobs(list, { limit: 10, now: NOW }).map((row: any) => row.id)).toEqual(list.map((row) => row.id));
  });
});

describe('email', () => {
  let previousSecret: string | undefined;
  beforeEach(() => {
    previousSecret = process.env.NEWSLETTER_SECRET;
    process.env.NEWSLETTER_SECRET = 'test-secret-for-autologin';
  });
  afterEach(() => {
    if (previousSecret === undefined) delete process.env.NEWSLETTER_SECRET;
    else process.env.NEWSLETTER_SECRET = previousSecret;
  });

  const townPreference = { towns: [{ name: 'lugano', label: 'Lugano' }], cantons: ['ti'] };
  const build = (jobs: object[], locale = 'it') =>
    buildAlertEmail(alert({ locale }), jobs, true, null, null, { townPreference });
  const lugano = () => job({ title: 'Infermiere a Lugano' });
  const locarno = () => job({ title: 'Infermiere a Locarno', location: 'Locarno', addressLocality: 'Locarno' });

  it.each([
    ['it', 'Poche novità a Lugano: ecco anche quelle nel resto del Canton Ticino.'],
    ['en', 'Few new jobs in Lugano: here are also those elsewhere in the canton of Ticino.'],
    ['de', 'Wenig Neues in Lugano: Hier sind auch Stellen aus dem übrigen Kanton Tessin.'],
    ['fr', 'Peu de nouveautés à Lugano\u00a0: voici aussi les offres ailleurs dans le canton du Tessin.'],
  ])('%s says when the canton completes the town', (locale, sentence) => {
    const email = build([lugano(), locarno()], locale);
    expect(email.html).toContain(sentence);
    expect(email.text).toContain(sentence);
  });

  it('says so when the town has nothing new, and stays silent when all is in town', () => {
    expect(build([locarno()]).html).toContain('Nessuna novità a Lugano: ecco quelle nel resto del Canton Ticino.');
    expect(build([lugano()]).html).not.toContain('novità a Lugano');
    expect(buildAlertEmail(alert(), [locarno()]).html).not.toContain('novità a Lugano');
  });

  it('contracts the French article of a town and names several cantons', () => {
    const inFrench = (label: string, cantons: string[]) => buildAlertEmail(
      alert({ locale: 'fr' }), [locarno()], true, null, null,
      { townPreference: { towns: [{ name: label.toLowerCase(), label }], cantons } },
    ).text;
    expect(inFrench('Le Locle', ['ne'])).toContain('Pas de nouveautés au Locle\u00a0: voici les offres ailleurs dans le canton de Neuchâtel.');
    expect(inFrench('Les Bois', ['ju'])).toContain('Pas de nouveautés aux Bois');
    expect(inFrench('La Chaux-de-Fonds', ['ne', 'be'])).toContain('à La Chaux-de-Fonds\u00a0: voici les offres ailleurs dans les cantons (Neuchâtel, Berne).');
  });

  it('leads with a town job in the reader language, then with any job in it', () => {
    const english = job({ title: 'We are looking for an experienced sales manager' });
    const town = job({ title: 'Infermiere per il reparto di medicina' });
    const outside = job({ title: 'Infermiere per il reparto notturno', location: 'Locarno', addressLocality: 'Locarno' });
    expect(build([english, town, outside]).subject).toContain('medicina');
    expect(build([english, outside]).subject).toContain('notturno');
  });

  it('keeps auto-login on every job link', () => {
    const germanTitle = job({ title: 'Pflegefachperson für die Nachtschicht gesucht' });
    const other = locarno();
    const email = build([germanTitle, other]);
    for (const row of [germanTitle, other]) {
      const links = email.html.match(new RegExp(`href="[^"]*${row.slug}[^"]*"`, 'g')) || [];
      expect(links.length).toBeGreaterThan(0);
      for (const link of links) expect(link).toContain('ac=');
    }
  });
});
