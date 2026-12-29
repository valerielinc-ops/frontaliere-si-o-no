import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { aggregateCareerLandings, _resetCareerJobsAggregateCache } from '../build-plugins/careerJobsAggregate';
import { aggregateAllCities, _resetCityJobsAggregateCache } from '../build-plugins/cityJobsAggregate';
import { renderCostOfLivingFeaturedJobsForTest } from '../build-plugins/costOfLivingLandingsTestExports';
import { buildCareerTemplateBCopy, CAREER_LANDING_COPY } from '../build-plugins/careerLandingsCopy';
import { CAREER_LANDING_IDS, CAREER_LOCALES } from '../build-plugins/careerLandingsData';
import { renderCareerPageForTest } from '../build-plugins/careerLandingsPlugin';
import { buildProfessionLandingFaqs, buildProfessionLandingSections } from '../build-plugins/professionLandingsCopy';
import { PROFESSION_IDS } from '../build-plugins/professionLandingsData';
import { buildHubClosingHtml, buildHubFaqHtml, buildHubMethodologyHtml } from '../build-plugins/seoHubsPlugin';
import { buildJobPostingFaqPairs } from '../build-plugins/shared/jobPostingFaq';
import { buildJobPostingFacts } from '../build-plugins/shared/jobPostingSchema';
import { HOMEPAGE_SEO_BLOCK_HTML, JOBBOARD_SEO_BLOCK_HTML } from '../build-plugins/staticPagesPlugin';
import { G_PERMIT_APPLICATION_TICINO } from '../services/crossBorderEmploymentFacts';
import deCore from '../services/locales/de-core';
import deGuide from '../services/locales/de-guide';
import enCore from '../services/locales/en-core';
import enGuide from '../services/locales/en-guide';
import frCore from '../services/locales/fr-core';
import frGuide from '../services/locales/fr-guide';
import itCore from '../services/locales/it-core';
import itGuide from '../services/locales/it-guide';

const CORE = { it: itCore, en: enCore, de: deCore, fr: frCore } as Record<Locale, Record<string, string>>;
const GUIDE = { it: itGuide, en: enGuide, de: deGuide, fr: frGuide } as Record<Locale, Record<string, string>>;

/**
 * The index and career pages used to print permit times («3-6 weeks»), agency
 * shares («60 % of the jobs»), commissions («15-20 %»), intern pay by sector
 * and conversion rates. Nobody publishes those figures. What stays must come
 * from a law, an authority or our own listings.
 */
const HUBS = ['jobs', 'sectors', 'companies', 'articles'] as const;
const DAY_MS = 86_400_000;
const at = (days: number) => new Date(Date.now() + days * DAY_MS).toISOString();

type Locale = (typeof CAREER_LOCALES)[number];

function careerText(locale: Locale): string {
  return CAREER_LANDING_IDS.map((id) => {
    const copy = CAREER_LANDING_COPY[locale][id];
    const templateB = buildCareerTemplateBCopy(locale, id, {
      liveCount: 12, fresh30Count: 3, medianSalary: null, agencyCount: 12, concorsiCount: 12,
    });
    return [
      copy.title, copy.description, copy.lede,
      ...copy.sections.flatMap((section) => [section.title, ...section.paragraphs]),
      ...copy.faqs.flatMap((faq) => [faq.question, faq.answer]),
      JSON.stringify(templateB),
    ].join('\n');
  }).join('\n');
}

function jobFaqText(locale: Locale): string {
  const facts = buildJobPostingFacts({
    id: 'esempio-1', slug: 'magazziniere-lugano', title: 'Magazziniere', company: 'Officine Esempio SA',
    canton: 'TI', addressLocality: 'Lugano', url: 'https://example.com/1', postedDate: at(-3),
  }, locale);
  return buildJobPostingFaqPairs(facts, {
    locale, jobUrl: 'https://example.com/1', cantonDisplay: 'Ticino', isTicino: true,
  }).map((pair) => pair.a).join('\n');
}

function indexText(locale: Locale): string {
  return [
    ...HUBS.flatMap((hub) => [buildHubMethodologyHtml(locale, hub), buildHubFaqHtml(locale, hub)]),
    buildHubClosingHtml(locale),
    JOBBOARD_SEO_BLOCK_HTML[locale],
    HOMEPAGE_SEO_BLOCK_HTML[locale],
    jobFaqText(locale),
  ].join('\n');
}

function professionText(locale: Locale): string {
  return PROFESSION_IDS.flatMap((id) => [
    ...buildProfessionLandingSections(locale, id).map((section) => JSON.stringify(section)),
    ...buildProfessionLandingFaqs(locale, id).map((faq) => JSON.stringify(faq)),
  ]).join('\n');
}

const RANGE = /\d+\s*(?:-|–|a|to|bis|à)\s*\d+\s*(?:%|settiman|week|Woche|semaine|giorni lavorativi|business day|working day|Arbeitstag|Werktag|jours ouvr|mesi|month|Monat|mois|CHF|agenzie|agencies|Agenturen|agences)/;

describe('index and career page copy', () => {
  it.each([
    ['it', 'cercare lavoro in Italia?'],
    ['en', 'versus working in Italy?'],
    ['de', 'im Vergleich zu einer Stelle in Italien?'],
    ['fr', 'plutôt que de travailler en Italie ?'],
  ] as const)('renders the archived jobs comparison question without a year (%s)', (locale, ending) => {
    const html = buildHubFaqHtml(locale, 'jobs');
    const questions = Array.from(html.matchAll(/<h3[^>]*>(.*?)<\/h3>/g), match => match[1]);
    expect(questions).toHaveLength(5);
    expect(questions[2]).toContain(ending);
    expect(questions[2]).not.toMatch(/\b20\d{2}\b/);
  });

  it.each(CAREER_LOCALES)('prints no range of times, shares or fees (%s)', (locale) => {
    expect(careerText(locale)).not.toMatch(RANGE);
    expect(indexText(locale)).not.toMatch(RANGE);
    expect(professionText(locale)).not.toMatch(RANGE);
  });

  it.each(CAREER_LOCALES)('states no processing time for any permit and no extra holidays over 50 (%s)', (locale) => {
    const permits = ['g', 'b', 'c', 'l'].map((permit) => GUIDE[locale][`permits.${permit}.processingTime`]);
    for (const text of [...permits, CORE[locale]['faq.questions.permits.a6']]) {
      expect(text).toBeTruthy();
      expect(text).not.toMatch(/\d+\s*(?:[-–]\s*\d+\s*)?(?:settiman|week|Woche|semaine|giorn|day|Tag|jour|mes|month|Monat|mois)/);
    }
    // CO art. 329a: four weeks, five up to age 20. The sixth week over 50 is not in the law.
    expect(`${professionText(locale)}\n${careerText(locale)}`).not.toMatch(/(?:6|sei|six|sechs) (?:settimane|weeks|Wochen|semaines)?\s*(?:dopo i|oltre i|after|over|ab|dès|après|à partir de) 50/i);
  });

  it.each(CAREER_LOCALES)('names only the agency fees set by the federal tariff (%s)', (locale) => {
    const agencies = JSON.stringify(CAREER_LANDING_COPY[locale]['agenzie-lavoro-lugano']);
    expect(agencies).toMatch(/45 (?:CHF|franchi|Franken|francs)|CHF 45/);
    const shares = [...agencies.matchAll(/(\d+(?:[.,]\d+)?)\s*%/g)].map((match) => match[1].replace(',', '.'));
    // 5 % placement fee (tariff of the LC); 25 % overtime, 8.33 % and 10.6 % holidays (CCL Prestito
    // di personale); 80 % of the source tax for new cross-border workers (2020 agreement).
    expect(shares).toEqual(expect.arrayContaining(['5', '25', '8.33', '10.6']));
    expect(shares.filter((share) => !['5', '25', '8.33', '10.6', '80'].includes(share))).toEqual([]);
  });

  it.each(CAREER_LOCALES)('explains the G permit application in one place, without a processing time (%s)', (locale) => {
    expect(G_PERMIT_APPLICATION_TICINO[locale]).not.toMatch(/\d+\s*(?:settiman|week|Woche|semaine|giorn|day|Tag|jour|mes|month|Monat|mois)/);
    expect(jobFaqText(locale)).toContain(G_PERMIT_APPLICATION_TICINO[locale]);
  });

  it.each(CAREER_LOCALES)('quotes no fixed number of listings or sources (%s)', (locale) => {
    const text = `${indexText(locale)}\n${careerText(locale)}`;
    expect(text).not.toMatch(/\b40\+/);
    expect(text).not.toMatch(/(?:oltre|over|über|plus de) [46][., \u00a0']?000/i);
  });

  it('keeps the S1 form for people insured in Switzerland, not for those who stay with the Italian service', () => {
    for (const locale of CAREER_LOCALES) {
      const contracts = CAREER_LANDING_COPY[locale]['contratti-lavoro-frontalieri'].sections
        .flatMap((section) => section.paragraphs)
        .find((paragraph) => paragraph.includes('S1'));
      expect(HOMEPAGE_SEO_BLOCK_HTML[locale], locale).not.toMatch(/S1 \(per chi ha optato per il SSN/);
      expect(contracts, locale).toMatch(/S1[^.]*(?:caso opposto|opposite case|umgekehrten Fall|cas inverse)/);
    }
  });
});

const roots: string[] = [];
function rootFor(jobs: unknown[]): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agency-listings-'));
  roots.push(root);
  fs.mkdirSync(path.join(root, 'data'), { recursive: true });
  fs.writeFileSync(path.join(root, 'data', 'jobs.json'), JSON.stringify(jobs));
  // The hand-made register must not reach the page any more.
  fs.writeFileSync(path.join(root, 'data', 'seco-staffing-registry.json'), JSON.stringify({
    agencies: [{ name: 'Agenzia Scritta A Mano SA', city: 'Lugano' }],
  }));
  _resetCareerJobsAggregateCache();
  _resetCityJobsAggregateCache();
  return root;
}

function staffingFor(jobs: unknown[]) {
  return aggregateCareerLandings(rootFor(jobs))['agenzie-lavoro-lugano'];
}

function job(id: string, over: Record<string, unknown> = {}) {
  return {
    id, slug: `annuncio-${id}`, title: `Magazziniere ${id}`, company: 'Randstad (Schweiz) AG', companyKey: 'randstad',
    canton: 'TI', addressLocality: 'Lugano', url: `https://example.com/${id}`,
    crawledAt: at(-1), postedDate: at(-3), description: 'Lavoro in magazzino.', ...over,
  };
}

function render(locale: Locale, snapshot: ReturnType<typeof staffingFor>) {
  return renderCareerPageForTest({
    locale, id: 'agenzie-lavoro-lugano', dateStamp: at(0).slice(0, 10), snapshot,
    agencyCount: snapshot.liveCount, concorsiCount: 0,
  }).html;
}

afterEach(() => {
  _resetCareerJobsAggregateCache();
  _resetCityJobsAggregateCache();
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

describe('agency listings on the staffing landing', () => {
  it('counts the open Ticino listings published by agencies, and nothing else', () => {
    const snapshot = staffingFor([
      job('1'), job('2'),
      job('3', { company: 'OK Job SA', companyKey: 'ok-job' }),
      job('employer', { company: 'Officine Esempio SA', companyKey: 'officine-esempio' }),
      job('zurich', { canton: 'ZH', addressLocality: 'Zürich' }),
    ]);
    expect(snapshot.liveCount).toBe(3);
    expect(snapshot.employerCount).toBe(2);
    expect(snapshot.featured.map((featured) => featured.company)).not.toContain('Officine Esempio SA');
    const html = render('it', snapshot);
    expect(html).toContain('Annunci di agenzie in Ticino');
    expect(html).not.toContain('Agenzia Scritta A Mano');
  });

  it('shows no other employer when no agency is hiring', () => {
    const snapshot = staffingFor([job('employer', { company: 'Officine Esempio SA', companyKey: 'officine-esempio' })]);
    expect(snapshot.liveCount).toBe(0);
    expect(snapshot.featured).toEqual([]);
    expect(snapshot.topEmployers).toEqual([]);
    expect(render('it', snapshot)).not.toContain('Officine Esempio');
  });

  it.each(CAREER_LOCALES)('promises no number on a button that opens the whole job board (%s)', (locale) => {
    const html = render(locale, staffingFor([job('1'), job('2'), job('3')]));
    expect(html).not.toMatch(/(?:tutti i|all|Alle|toutes les|les) 3 (?:annunci|jobs|Stellen|offres|annonces|listings)/);
  });
});

describe('featured openings on the city pages', () => {
  it('lists the jobs of the rest of the canton under their own heading', () => {
    const cities = aggregateAllCities(rootFor([
      job('chiasso', { addressLocality: 'Chiasso', title: 'Impiegato doganale' }),
      job('bellinzona', { addressLocality: 'Bellinzona', title: 'Cuoco' }),
    ]));
    const html = renderCostOfLivingFeaturedJobsForTest('chiasso', 'it', cities.chiasso);
    const [inCity, elsewhere] = html.split('Altre offerte nel resto del Ticino');
    expect(inCity).toContain('Impiegato doganale');
    expect(inCity).not.toContain('Cuoco');
    expect(elsewhere).toContain('Cuoco');
  });

  it('says there are none in the city before the jobs of the rest of the canton', () => {
    const cities = aggregateAllCities(rootFor([job('bellinzona', { addressLocality: 'Bellinzona', title: 'Cuoco' })]));
    const html = renderCostOfLivingFeaturedJobsForTest('chiasso', 'it', cities.chiasso);
    expect(html.indexOf('s-card')).toBeGreaterThan(-1);
    expect(html.indexOf('s-card')).toBeLessThan(html.indexOf('Altre offerte nel resto del Ticino'));
  });
});
