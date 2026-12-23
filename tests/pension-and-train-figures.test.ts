// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { ARCOBALENO_ANNUAL_FROM_COMO_CHF, ARCOBALENO_FARES_VALID_FROM, ARCOBALENO_LUGANO_COMO } from '../services/arcobalenoFares';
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

  it('usa il listino nella pagina del costo dell’auto e non inventa le altre tratte', async () => {
    const route = '/guida-frontaliere/costo-auto-pendolare/';
    const html = (await emitStaticPages(route, [route]))[route];
    expect(html).toContain('Lugano-Como, via Chiasso, costa <strong>CHF 1.677</strong>');
    expect(html).toMatch(/Como-Lugano<\/td>(?:<td[^>]*>[^<]*<\/td>){2}<td[^>]*>CHF 1\.677<\/td>/);
    expect(html).not.toMatch(/EUR 1\.(560|320|480|890)|EUR 5\.057|EUR 3\.400/);
  }, 120_000);
});
