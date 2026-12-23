/**
 * How a keyword is found in a listing: a word of up to three characters is a
 * whole word, a longer one is a piece of text (German compounds), and
 * "Mitarbeiter" is not an "Arbeiter". Same answer with and without the feature
 * cache and in the candidate index.
 */
import { describe, expect, it } from 'vitest';
import {
  buildAlertProfile,
  compileSearchQuery,
  createAlertScorer,
  createJobFeatureCache,
  jobMatchFeatures,
  keywordInTextParts,
  matchesSearchQuery,
  textHasKeyword,
} from '@/services/jobAlertMatching.mjs';
import { createJobAlertCandidateIndex } from '@/scripts/lib/job-alert-candidate-index.mjs';

describe('textHasKeyword', () => {
  it.each([
    ['oss', 'è possibile lavorare'],
    ['oss', 'abgeschlossene ausbildung'],
    ['oss', 'cerchiamo un bosso'],
    ['it', 'mit erfahrung'],
    ['hr', 'ihre aufgaben'],
    ['bar', 'nach vereinbarung'],
    ['gis', 'logistiker'],
    ['cad', 'academy'],
    ['sap', 'per whatsapp'],
    ['kv', 'denkvermögen'],
    ['oss', 'ossèrvare'],
    ['arbeiter', 'mitarbeiterin im verkauf'],
    ['arbeiter', 'unsere mitarbeiter'],
    ['arbeiter', 'sachbearbeiter'],
    ['it manager', 'credit manager'],
    ['responsabile hr', 'responsabile hrzz'],
  ])('does not find "%s" in "%s"', (keyword, text) => {
    expect(textHasKeyword(text, keyword)).toBe(false);
  });

  it.each([
    ['oss', 'cercasi oss diplomata'],
    ['oss', "ruolo: l'oss."],
    ['oss', 'possibile ruolo oss'],
    ['it', 'it-support (80%)'],
    ['hr', 'hr business partner'],
    ['kv', 'kv-lehre'],
    ['c#', 'entwickler c#, .net'],
    ['.net', 'backend .net'],
    ['pfleger', 'dipl. krankenpfleger'],
    ['pfleger', 'krankenpflegerin'],
    ['koch', 'jungkoch gesucht'],
    ['arbeiter', 'bauarbeiter'],
    ['arbeiter', 'mitarbeiter und lagerarbeiter'],
    ['mitarbeiter', 'mitarbeiterin'],
    ['mechanik', 'polymechaniker efz'],
    ['oss', 'oss'],
    ['it manager', 'senior it manager'],
  ])('finds "%s" in "%s"', (keyword, text) => {
    expect(textHasKeyword(text, keyword)).toBe(true);
  });

  it('gives the same answer for title and description as for the joined text', () => {
    const cases: Array<[string, string, string]> = [
      ['lavoro', 'oss', 'lavoro oss'],
      ['cerchiamo oss', 'diplomata', 'oss diplomata'],
      ['cerchiamo boss', 'diplomata', 'oss diplomata'],
      ['cerchiamo oss', 'sservazione', 'oss s'],
      ['senior it', 'manager zurigo', 'it manager'],
      ['audit', 'manager zurigo', 'it manager'],
      ['it manager', 'altro', 'it manager'],
      ['credit manager', 'altro', 'it manager'],
      ['aiuto', 'it manager', 'it manager'],
      ['mit', 'arbeit im team', 'arbeit im'],
    ];
    for (const [title, description, keyword] of cases) {
      expect(keywordInTextParts(title, description, keyword), `${title} | ${description} | ${keyword}`)
        .toBe(textHasKeyword(`${title} ${description}`, keyword));
    }
  });
});

const NOW = Date.parse('2026-12-23T05:00:00Z');
const listing = (id: string, title: string, description = '', extra: Record<string, unknown> = {}) => ({
  id,
  slug: id,
  title,
  titleByLocale: {},
  description,
  company: 'Azienda Esempio SA',
  canton: 'TI',
  location: 'Lugano',
  firstSeenAt: '2026-12-22T05:00:00Z',
  crawledAt: '2026-12-22T12:00:00Z',
  ...extra,
});
const JOBS = [
  listing('driver', 'Autista furgone', 'È possibile iniziare subito.'),
  listing('oss', 'Operatrice sociosanitaria (OSS)'),
  listing('clerk', 'Kaufmann', 'Du bist Mitarbeiterin in unserem Team mit IT-Kenntnissen.'),
  listing('builder', 'Bauarbeiter'),
  listing('cook', 'Jungkoch', 'Kochen mit Herz.'),
  listing('nurse', 'Krankenpfleger HF'),
  listing('audit', 'Audit Specialist', 'Credit and audit.'),
  listing('support', 'IT Supporter', '', { sector: 'it' }),
  listing('site', 'Bauleiter Tiefbau (m/w)'),
  listing('setup', 'Projektleiterin', 'Ausbau und Aufbau der Abteilung.'),
  listing('drawing', 'Disegnatrice AutoCAD'),
];
const EXPECTED: Array<[string, string[]]> = [
  ['oss', ['oss']],
  ['operatore socio sanitario', ['oss']],
  ['operaio', ['builder']],
  ['it', ['clerk', 'support']],
  ['pfleger', ['nurse']],
  ['koch', ['cook']],
  ['bau', ['builder', 'site']],
  ['cad', ['drawing']],
];

describe('the word rule through the matcher', () => {
  const index = createJobAlertCandidateIndex(JOBS, { nowMs: NOW });
  const cache = createJobFeatureCache();
  const select = (profile: ReturnType<typeof buildAlertProfile>) => index
    .select(profile, { locale: 'it', ownerAlert: true, cursorMs: 0 }).rows.map((row) => row.id);
  const scored = (profile: ReturnType<typeof buildAlertProfile>, featureCache: typeof cache | null = null) => {
    const score = createAlertScorer(profile, 'it', featureCache);
    return JOBS.filter((job) => score(job) > 0).map((job) => job.id);
  };

  it.each(EXPECTED)('"%s" finds the same rows on every path', (keyword, ids) => {
    const profile = buildAlertProfile({ keywords: [keyword] });
    expect(scored(profile)).toEqual(ids);
    expect(scored(profile, cache)).toEqual(ids);
    expect(select(profile)).toEqual(ids);
  });

  it('reads a short word of a recovered board search as a whole word too', () => {
    const profile = {
      ...buildAlertProfile({ keywords: ['specialist'] }),
      hardSearchQueries: ['it supporter'],
    };
    expect(scored(profile)).toEqual(['support']);
    expect(select(profile)).toEqual(['support']);
    const long = compileSearchQuery('support');
    const short = compileSearchQuery('aud');
    const audit = JOBS[6];
    expect(matchesSearchQuery(long, JOBS[7], jobMatchFeatures(JOBS[7], 'it'), 'it')).toBe(true);
    expect(matchesSearchQuery(short, audit, jobMatchFeatures(audit, 'it'), 'it')).toBe(false);
  });

  it('does not find a short sector inside another word', () => {
    const profile = { ...buildAlertProfile({ cantonFilter: ['ti'] }), sectors: ['it'] };
    const ranked = createAlertScorer(profile, 'it');
    const base = createAlertScorer({ ...profile, sectors: [] }, 'it');
    expect(ranked(JOBS[7])).toBeGreaterThan(base(JOBS[7]));
    expect(ranked(JOBS[6])).toBe(base(JOBS[6]));
  });
});
