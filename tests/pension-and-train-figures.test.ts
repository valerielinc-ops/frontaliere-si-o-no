import { readFileSync } from 'node:fs';
// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { JSDOM } from 'jsdom';
import { ARCOBALENO_ANNUAL_FROM_COMO_CHF, ARCOBALENO_ANNUAL_ZONES_CHF, ARCOBALENO_COMPANY_PASS, ARCOBALENO_FARES_VALID_FROM, ARCOBALENO_LUGANO_COMO } from '../services/arcobalenoFares';
import { ALL_FAQ_HUB } from '../data/faq-hub';
import { __renderFaqEntryPageForTest as renderFaqEntryPage } from '../build-plugins/faqHubPlugin';
import { AVS_FULL_CONTRIBUTION_YEARS, AVS_MAX_MONTHLY_CHF } from '../services/pensionParameters';
import SEO_PAGES_METADATA from '../services/seo/seo-pages';
import { formatInteger } from '../services/seo/simulationFaq';
import { META_DESCRIPTION_MAX_CHARS } from '../build-plugins/shared/titleSuffix';
import deFaq from '../services/locales/de-ns-faq';
import enFaq from '../services/locales/en-ns-faq';
import frFaq from '../services/locales/fr-ns-faq';
import itFaq from '../services/locales/it-ns-faq';
import { emitStaticPages } from './utils/emitStaticPages';

const FAQ = { it: itFaq, en: enFaq, de: deFaq, fr: frFaq } as const;
const spaces = (text: string) => text.replace(/[\u00a0\u202f]/g, ' ');

describe('rendita AVS nella voce previdenza', () => {
  const { description, ogDescription } = SEO_PAGES_METADATA.pension;

  it('dichiara per 30 anni il massimo pro rata del dataset ufficiale', () => {
    const ceiling = Math.round((AVS_MAX_MONTHLY_CHF * 30) / AVS_FULL_CONTRIBUTION_YEARS);
    for (const text of [description, ogDescription!]) {
      expect(text).toContain(`Con 30 anni di contributi la rendita AVS è al massimo ${formatInteger(ceiling, 'it')} CHF/mese`);
    }
    expect(description.length).toBeLessThanOrEqual(META_DESCRIPTION_MAX_CHARS);
  });
});

describe('rendita AVS massima nelle FAQ', () => {
  it('dà il massimo singolo a una persona e il 150% alla coppia sposata', () => {
    const texts = JSON.stringify(SEO_PAGES_METADATA);
    expect(texts).not.toMatch(/2\.520\/mese per coppie/);
    expect(texts).toContain(`rendita massima CHF ${formatInteger(AVS_MAX_MONTHLY_CHF, 'it')}/mese per una persona`);
    expect(texts).toContain(`150% della massima: CHF ${formatInteger(AVS_MAX_MONTHLY_CHF * 1.5, 'it')}/mese`);
  });
});

describe('prezzo dell’abbonamento transfrontaliero', () => {
  it('fissa le cifre lette sul listino Arcobaleno', () => {
    expect(ARCOBALENO_LUGANO_COMO).toEqual({ validFrom: '2026-12-13', monthlyCHF: 177, annualCHF: 1677 });
  });

  it.each(['it', 'en', 'de', 'fr'] as const)('usa il listino nella FAQ quotidiana (%s)', (locale) => {
    const answer = spaces((FAQ[locale] as Record<string, string>)['faq.questions.daily.a6']);
    const [year, month, day] = ARCOBALENO_FARES_VALID_FROM.split('-');
    expect(answer).toContain(`CHF ${ARCOBALENO_LUGANO_COMO.monthlyCHF} `);
    expect(answer).toContain(`CHF ${spaces(formatInteger(ARCOBALENO_LUGANO_COMO.annualCHF, locale))} `);
    expect(answer).toContain(`CHF ${ARCOBALENO_ANNUAL_FROM_COMO_CHF.chiassoOrMendrisio} `);
    expect(answer).toContain(`${day}.${month}.${year}`);
    expect(answer).not.toMatch(/2[.,’ ]500|abzugsfähig|[Dd]educ|Déductible/);
  });

  it('fissa le cifre dell’abbonamento annuale a zone e di quello aziendale', () => {
    expect(ARCOBALENO_ANNUAL_ZONES_CHF).toEqual({
      adult: { one: 504, two: 751, allFromEight: 2299 },
      youth: { one: 285, allFromEight: 1290 },
    });
    expect(ARCOBALENO_COMPANY_PASS).toEqual({ employerMinPercent: 15, networkPercent: 15, minPasses: 5 });
  });

  it.each(['it', 'en', 'de', 'fr'] as const)('usa il listino nella domanda sull’abbonamento Arcobaleno (%s)', (locale) => {
    const answer = spaces(ALL_FAQ_HUB.find(({ id }) => id === 'trasporti-arcobaleno-abbonamento-ticino')!.answer[locale]);
    const { adult, youth } = ARCOBALENO_ANNUAL_ZONES_CHF;
    for (const fare of [adult.one, adult.two, adult.allFromEight, youth.one, youth.allFromEight, ARCOBALENO_ANNUAL_FROM_COMO_CHF.chiassoOrMendrisio, ARCOBALENO_LUGANO_COMO.annualCHF]) {
      expect(answer).toContain(`CHF ${spaces(formatInteger(fare, locale))} `);
    }
    expect(answer).toContain(ARCOBALENO_FARES_VALID_FROM.split('-').reverse().join('.'));
  });

  it('non ripete in nessuna risposta le tariffe 2025 né la tessera di cui non c’è fonte', () => {
    for (const { id, answer } of ALL_FAQ_HUB) {
      expect(Object.values(answer).join(' '), id).not.toMatch(/Binario 7|2[.,’' \u00a0]545|Tessera Mobilità|Mobility Card|Mobilitätskarte|Carte mobilité/i);
    }
  });

  it('usa il listino nel confronto tra offerte di lavoro e il netto torna con le voci', async () => {
    const route = '/compara-servizi/confronta-offerte-lavoro/';
    const html = (await emitStaticPages(route, [route]))[route];
    expect(html).toContain('Arcobaleno Como-Mendrisio CHF 765,');
    // Netto del calcolatore (vecchio frontaliere, 30 anni): 69.600 − 765 − 4.620 e 69.600 − 4.200 € − 1.800 − 15.400.
    expect(html).toContain('circa CHF 69.600/anno');
    expect(html).toContain('circa CHF 53.900');
    expect(html).toContain('~CHF 64.200/anno');
    expect(html).toContain('~CHF 48.500/anno');
    expect(html).toContain('CHF 15.700 in più');
    expect(html).not.toMatch(/CHF 1\.450|64\.300/);
  }, 120_000);

  it('descrive il quiz fiscale com’è: tante domande quante ne ha l’archivio, senza revisori inventati', async () => {
    const route = '/tasse-e-pensione/quiz-fiscale/';
    const html = (await emitStaticPages(route, [route]))[route];
    const pool = readFileSync('components/fisco/WeeklyQuiz.tsx', 'utf8').match(/questionKey: 'quiz\.q\./g)!.length;
    expect(html).toContain(`da un insieme di ${pool}`);
    expect(html).not.toMatch(/consulenti specializzati|20 domande|Esperto Fiscale Frontaliere|tabella A0N/);
  }, 120_000);

  it('usa il listino nella pagina del costo dell’auto e non inventa le altre tratte', async () => {
    const route = '/guida-frontaliere/costo-auto-pendolare/';
    const html = (await emitStaticPages(route, [route]))[route];
    expect(html).toContain('Lugano-Como, via Chiasso, costa <strong>CHF 1.677</strong>');
    expect(html).toMatch(/Como-Lugano<\/td>(?:<td[^>]*>[^<]*<\/td>){2}<td[^>]*>CHF 1\.677<\/td>/);
    expect(html).not.toMatch(/EUR 1\.(560|320|480|890)|EUR 5\.057|EUR 3\.400/);
  }, 120_000);
});

describe('FAQ Arcobaleno: dati strutturati e risposta visibile', () => {
  const IDS = ['trasporti-arcobaleno-abbonamento-ticino', 'trasporti-carpooling-parcheggi'] as const;
  const LOCALES = ['it', 'en', 'de', 'fr'] as const;
  // Le citazioni «[fonte: …]» nella pagina diventano link: senza parentesi e, in francese,
  // senza lo spazio prima dei due punti.
  const plain = (text: string) => text.replace(/[[\]]/g, '').replace(/\bsource :/g, 'source:').replace(/\s+/g, ' ').trim();

  it.each(IDS.flatMap((id) => LOCALES.map((locale) => [id, locale] as const)))('%s (%s): stesso testo', (id, locale) => {
    const entry = ALL_FAQ_HUB.find((candidate) => candidate.id === id)!;
    const { html } = renderFaqEntryPage(entry, locale, new Set<string>(), new Set<string>(LOCALES));
    const page = new JSDOM(html).window.document;
    const faq = Array.from(page.querySelectorAll('script[type="application/ld+json"]'), (node) => JSON.parse(node.textContent!))
      .find((data) => data['@type'] === 'FAQPage');
    const visible = page.querySelector('.fh-qa')!.textContent!;
    expect(visible.length).toBeGreaterThan(200);
    expect(plain(faq.mainEntity[0].acceptedAnswer.text)).toBe(plain(visible));
  });
});
