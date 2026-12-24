import { describe, expect, it } from 'vitest';
import { PROFESSION_TAXONOMY } from '../scripts/lib/profession-taxonomy.mjs';
import { JOB_ROLE_LABELS } from '../build-plugins/shared/jobRoleLabels';
import {
  LANDING_MIN_JOBS, placeNamedBy, roleNamedBy, UnresolvedJobLandings, type LandingLocale, type LandingRequest,
} from '../build-plugins/shared/unresolvedJobLanding';
import { countHtmlBodyWords } from '../build-plugins/constants';
import { extractActiveJobLinks } from '../components/community/JobOrphanView';

type Job = { title: string; company: string; location: string; canton: string | null; slug: string; expired?: boolean };
const LOCALES: LandingLocale[] = ['it', 'en', 'de', 'fr'];

const job = (title: string, company: string, location: string, canton: string | null, expired = false): Job => ({
  title, company, location, canton, expired, slug: `${title}-${company}-${location}`.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
});
const jobs: Job[] = [
  job('Cassiera 60%', 'Bottega Uno', 'Lugano', 'TI'),
  job('Cassiere', 'Bottega Due', 'Lugano', 'TI'),
  job('Kassierin', 'Bottega Tre', 'Lugano', 'TI'),
  job('Cuoco', 'Osteria Uno', 'Bellinzona', 'TI'),
  job('Koch', 'Osteria Due', 'Locarno', 'TI'),
  job('Sous chef', 'Osteria Tre', 'Lugano', 'TI'),
  job('Schreiner', 'Holz Eins', 'Wil', 'SG'),
  job('Schreinerin', 'Holz Zwei', 'Wil', 'SG'),
  job('Tischler', 'Holz Drei', 'Wil', 'SG'),
  job('Maler', 'Farbe & Söhne <AG>', 'Wil', 'ZH'),
  job('Cassiere', 'Bottega Chiusa', 'Lugano', 'TI', true),
];
const landings = (list: Job[] = jobs, locales = LOCALES) => new UnresolvedJobLandings<Job>({
  locales,
  jobs: list,
  titleFor: (row) => row.title,
  hrefFor: (row, locale) => `https://example.test/${locale}/${row.slug}/`,
  linkAttrsFor: (row) => ` data-job-id="${row.slug}"`,
  cantonFor: (row) => row.canton,
  boardPathFor: (locale, canton) => `/${locale}/board-${canton ?? 'ch'}/`,
  esc: (value) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'),
});

describe('facts a job URL proves on its own', () => {
  it('names every taxonomy role in the four languages', () => {
    expect(Object.keys(JOB_ROLE_LABELS).sort()).toEqual(PROFESSION_TAXONOMY.map((entry) => entry.id).sort());
    for (const labels of Object.values(JOB_ROLE_LABELS)) expect(Object.values(labels).every((label) => label.trim().length > 1)).toBe(true);
  });

  it.each([
    ['cassiera-60-bottega', 'cassiere'],
    ['koch-m-w-d-osteria', 'cuoco'],
    ['aide-de-cuisine-hotel', 'aiuto-cucina'],
    // Neighbouring roles must not borrow a label.
    ['consulenti-di-vendita-m-f-d', null],
    ['night-concierge-hotel', null],
    ['cucina-di-un-aiuto', null],
    ['projektleiter-hochbau', null],
  ])('reads the role of %s as %s', (slug, role) => {
    expect(roleNamedBy(slug)).toBe(role);
  });

  it.each([
    ['cassiera-lugano', 'lugano', 'TI'],
    ['cassiera-lugano-3e787204', 'lugano', 'TI'],
    ['koch-zurigo', 'zurich', 'ZH'],
    ['pflegefachfrau-basel', 'basel', 'BASILEA'],
    ['schreiner-wil', 'wil', null],
    ['schreiner-wil-sg', 'wil@SG', 'SG'],
    ['verkaeufer-spreitenbach-aargau-switzerland', 'spreitenbach', 'AG'],
    ['vendeuse-martigny-cd08td', 'martigny', 'VS'],
    // The canton's name is also a town: the town written before it wins.
    ['verkaeufer-affoltern-am-albis-zurich', 'affoltern-am-albis', 'ZH'],
    ['affoltern-am-albis-zurich', 'affoltern-am-albis', 'ZH'],
    ['magazziniere-wil-zurich', 'wil@ZH', 'ZH'],
    ['maler-wil-sg-st-gallen', 'wil@SG', 'SG'],
    // A place of another canton does not: Roche is also a village in Vaud.
    ['analyst-roche-basel', 'basel', 'BASILEA'],
    ['koch-zurich-zurich', 'zurich', 'ZH'],
  ])('reads the place of %s', (slug, place, canton) => {
    expect(placeNamedBy(slug)?.place).toMatchObject({ slug: place, canton });
  });

  it.each([
    ['maler-meilen-zurich', 'ZH'],
    ['maler-langnau-zurich', 'ZH'],
    ['konditor-pfaffikon-sz-schwyz', 'SZ'],
  ])('keeps only the canton of %s: the town before it is not certain', (slug, canton) => {
    expect(placeNamedBy(slug)).toMatchObject({ place: null, canton });
  });

  it.each(['verkaeufer-coop', 'mitarbeiter-alle', 'export-manager-port', 'roche-ch-85', 'holzbau-wil-ag'])('claims no place for %s', (slug) => {
    expect(placeNamedBy(slug)).toBeNull();
  });

  it('keeps the canton a slug names when it names no town', () => {
    expect(placeNamedBy('trattorista-ticino')).toEqual({ place: null, canton: 'TI', rest: 'trattorista' });
    // Two letters alone may be any word.
    expect(placeNamedBy('ingenieur-ne')).toBeNull();
  });
});

const request = (over: Partial<LandingRequest> = {}): LandingRequest => ({ routeCanton: null, hasDemand: true, ...over });

describe('page of a job URL without a proven posting', () => {
  it('heads the page with the role and the town when enough vacancies match both', () => {
    const page = landings().page('it', 'cassiera-60-bottega-lugano', request());
    expect(page.heading).toBe('Lavoro da cassiere a Lugano: offerte attive');
    expect(extractActiveJobLinks(page.sectionsHtml).map((link) => link.title)).toEqual(['Cassiera 60%', 'Cassiere', 'Kassierin']);
    expect(page.sectionsHtml).not.toContain('Bottega Chiusa');
  });

  it('widens the heading to the list it can fill, never the other way round', () => {
    const index = landings();
    expect(index.page('it', 'cuoco-osteria-lugano', request()).heading).toBe('Lavoro da cuoco nel Canton Ticino: offerte attive');
    expect(index.page('it', 'idraulico-lugano', request()).heading).toBe('Lavoro a Lugano: offerte attive');
    expect(index.page('it', 'idraulico-bellinzona', request()).heading).toBe('Lavoro nel Canton Ticino: offerte attive');
    expect(index.page('it', 'xyz', request()).heading).toBe('Lavoro in Svizzera: offerte attive');
    expect(index.page('de', 'xyz', request({ routeCanton: 'TI' })).heading).toBe('Stellen im Kanton Tessin: offene Angebote');
    expect(index.pagesByScope).toEqual({ 'role-canton': 1, 'any-town': 1, 'any-canton': 2, 'any-country': 1 });
  });

  it('keeps towns with the same name apart', () => {
    const index = landings();
    const page = index.page('de', 'schreiner-wil', request({ routeCanton: 'SG' }));
    expect(page.heading).toBe('Stellen als Schreiner in Wil: offene Angebote');
    expect(page.sectionsHtml).not.toContain('Maler');
    expect(index.page('de', 'schreiner-wil', request()).heading).toBe('Stellen als Schreiner in der Schweiz: offene Angebote');
  });

  it('lists the town before the canton, never the main town', () => {
    const inTown = (town: string) => ['Uno', 'Due', 'Tre'].map((name) => job(`Magazziniere ${town}`, `Ditta ${name}`, town, 'ZH'));
    const index = landings([...inTown('Zürich'), ...inTown('Affoltern am Albis'), ...inTown('Wil')]);
    const affoltern = index.page('it', 'affoltern-am-albis-zurich', request());
    expect(affoltern.heading).toBe('Lavoro a Affoltern am Albis: offerte attive');
    expect(affoltern.sectionsHtml).not.toContain('Magazziniere Zürich');
    const wil = index.page('it', 'magazziniere-wil-zurich', request());
    expect(wil.heading).toBe('Lavoro da magazziniere a Wil: offerte attive');
    expect(wil.sectionsHtml).not.toContain('Magazziniere Zürich');
    expect(index.page('it', 'magazziniere-meilen-zurich', request()).heading).toBe('Lavoro da magazziniere nel Canton Zurigo: offerte attive');
  });

  it.each([
    ['Zürich', 'ZH', 'zurich', { it: 'a Zurigo', en: 'in Zurich', de: 'in Zürich', fr: 'à Zurich' }],
    ['Genève', 'GE', 'geneve', { it: 'a Ginevra', en: 'in Geneva', de: 'in Genf', fr: 'à Genève' }],
    ['Neuchâtel', 'NE', 'neuchatel', { it: 'a Neuchâtel', en: 'in Neuchâtel', de: 'in Neuenburg', fr: 'à Neuchâtel' }],
    ['Winterthur', 'ZH', 'winterthur', { it: 'a Winterthur', en: 'in Winterthur', de: 'in Winterthur', fr: 'à Winterthour' }],
  ])('writes %s like the page of the town does', (town, canton, slug, names) => {
    const index = landings(['Uno', 'Due', 'Tre'].map((name) => job('Magazziniere', `Ditta ${name}`, town, canton)));
    for (const locale of LOCALES) expect(index.page(locale, `xyz-${slug}`, request()).heading).toContain(names[locale]);
  });

  it('names an employer only above its own open vacancies', () => {
    const index = landings();
    const page = index.page('it', 'xyz-lugano', request({ employer: 'osteria uno' }));
    expect(page.sectionsHtml).toContain('<h2>Annunci aperti di Osteria Uno</h2><ul><li><a href="https://example.test/it/cuoco-osteria-uno-bellinzona/"');
    expect(index.page('it', 'xyz-lugano', request({ employer: 'Azienda Senza Annunci' })).sectionsHtml).not.toContain('Senza Annunci');
  });

  it('prints fewer links, without the save attributes, on a page nobody reached', () => {
    const many = Array.from({ length: 12 }, (_, i) => job(`Mestiere ${i}`, `Azienda ${i}`, 'Lugano', 'TI'));
    const index = landings(many);
    const links = (hasDemand: boolean) => index.page('it', 'xyz-lugano', request({ hasDemand })).sectionsHtml;
    expect(links(true).match(/<li>/g)).toHaveLength(10);
    expect(links(true)).toContain('data-job-id=');
    expect(links(false).match(/<li>/g)).toHaveLength(4);
    expect(links(false)).not.toContain('data-job-id=');
  });

  it.each(LOCALES)('says nothing about the original listing in %s and carries readable text', (locale) => {
    const page = landings().page(locale, 'cassiera-lugano', request());
    const text = `${page.heading} ${page.description} ${page.sectionsHtml}`;
    expect(text).not.toMatch(/verificat|unverified|unbestätigt|vérifié|scadut|expired|abgelaufen|expirée|archiv|non (?:è )?più|no longer|nicht mehr|n’est plus/i);
    expect(countHtmlBodyWords(page.sectionsHtml.replace(/<ul>.*?<\/ul>/gs, ''))).toBeGreaterThan(50);
  });

  it('escapes crawled text and shares one body between URLs with the same list', () => {
    const index = landings();
    const first = index.page('de', 'xyz', request());
    expect(first.sectionsHtml).toContain('Farbe &amp; Söhne &lt;AG&gt;');
    expect(index.page('de', 'abc', request())).toBe(first);
    // Employers are too many to keep one copy of the list each.
    const withEmployer = () => index.page('de', 'xyz', request({ employer: 'Osteria Uno' }));
    expect(withEmployer()).not.toBe(withEmployer());
    expect(withEmployer()).toEqual(withEmployer());
  });

  it('skips vacancies without a page in that language and never prints an empty list', () => {
    const index = new UnresolvedJobLandings<Job>({
      locales: ['fr'], jobs, titleFor: (row) => row.title, hrefFor: () => null, linkAttrsFor: () => '',
      cantonFor: (row) => row.canton, boardPathFor: () => '/fr/board/', esc: String,
    });
    const page = index.page('fr', 'cassiera-lugano', request());
    expect(page.heading).toBe('Emploi en Suisse : offres ouvertes');
    expect(page.sectionsHtml).not.toContain('<ul>');
    expect(LANDING_MIN_JOBS).toBeGreaterThan(1);
  });
});
