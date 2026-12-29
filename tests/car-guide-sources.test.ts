import { describe, expect, it } from 'vitest';
import { SECTION_EDITORIAL, findSectionEditorialKey } from '../build-plugins/editorialContent';
import { renderCarTransferEditorial } from '../build-plugins/shared/carTransferEditorial';
import { FAQ_trasporti } from '../data/faq-hub/category-trasporti';
import { getFaqTranslation } from '../services/seo/faq-translations';
import deGuide from '../services/locales/de-guide';
import deNsFaq from '../services/locales/de-ns-faq';
import enGuide from '../services/locales/en-guide';
import enNsFaq from '../services/locales/en-ns-faq';
import frGuide from '../services/locales/fr-guide';
import frNsFaq from '../services/locales/fr-ns-faq';
import itGuide from '../services/locales/it-guide';
import itNsFaq from '../services/locales/it-ns-faq';

const LOCALES = ['it', 'en', 'de', 'fr'] as const;
const GUIDE = { it: itGuide, en: enGuide, de: deGuide, fr: frGuide } as Record<(typeof LOCALES)[number], Record<string, string>>;
const NS_FAQ = { it: itNsFaq, en: enNsFaq, de: deNsFaq, fr: frNsFaq } as Record<(typeof LOCALES)[number], Record<string, string>>;
const faqAnswer = (id: string, locale: (typeof LOCALES)[number]) => {
  const entry = FAQ_trasporti.find((item) => item.id === id);
  if (!entry) throw new Error(`domanda assente: ${id}`);
  return entry.answer[locale];
};
const CAR_PATH = '/guida-frontaliere/trasferire-auto-svizzera/';
const PLATES_QUESTION = "Posso guidare un'auto con targa italiana in Svizzera per andare al lavoro?";

describe('guida al trasferimento dell’auto: solo ciò che dicono le autorità', () => {
  it('il testo sta sotto il percorso che la pagina usa davvero', () => {
    expect(findSectionEditorialKey(CAR_PATH)).toBe('/guida-frontaliere/trasferire-auto-svizzera');
    expect(Object.keys(SECTION_EDITORIAL)).not.toContain('/guida-frontaliere/trasferimento-auto');
    for (const locale of LOCALES) {
      expect(SECTION_EDITORIAL['/guida-frontaliere/trasferire-auto-svizzera'][locale]).toEqual(renderCarTransferEditorial(locale));
    }
  });

  it.each(LOCALES)('%s: passaggi, importi e fonti ufficiali', (locale) => {
    const html = renderCarTransferEditorial(locale).join('\n');
    for (const fact of ['15.30', '18.44', '13.20A', 'COC', 'CHF 80', 'CHF 50', 'CHF 40', 'CHF 30', 'CHF 20', 'REVE']) {
      expect(html).toContain(fact);
    }
    expect(html).toMatch(/www4\.ti\.ch.*aci\.gov\.it/s);
    expect(html).toContain(`https://www.bazg.admin.ch/${locale}/`);
    expect(html).not.toMatch(/TODO|undefined/);
    // Cifre pubblicate in passato senza fonte.
    expect(html).not.toMatch(/2[.,'’ ]?500|5[.,'’ ]?000(?! km)|4\s?[–-]\s?8|1\s?[–-]\s?3/);
  });

  it.each(LOCALES)('%s: nessun tempo di attesa inventato per collaudo e targhe', (locale) => {
    expect(GUIDE[locale]['carTransfer.overview.step3Time']).not.toMatch(/\d/);
    expect(GUIDE[locale]['carTransfer.overview.step4Time']).not.toMatch(/stesso giorno|same day|selben tag|jour même/i);
    expect(GUIDE[locale]['guide.livingIT.check4']).toMatch(/\b3\b/);
    expect(GUIDE[locale]['guide.livingIT.check4']).not.toMatch(/60/);
  });

  it.each(LOCALES)('%s: con targa italiana la risposta cita i sei mesi e il modulo 15.30', (locale) => {
    expect(GUIDE[locale]['carTransfer.faq.a1']).toContain('15.30');
    if (locale === 'it') return;
    expect(getFaqTranslation(PLATES_QUESTION, locale)?.a).toContain('15.30');
  });

  it.each(LOCALES)('%s: franchigie e auto aziendale nella scheda dei valichi', (locale) => {
    const text = SECTION_EDITORIAL['/guida-frontaliere/tempi-attesa-dogana/'][locale].join('\n');
    expect(text).toContain('REVE');
    expect(text).toMatch(/250 (sigarette|cigarettes|Zigaretten)/);
    expect(text).not.toMatch(/250 g|10[.,'’ ]?000|60 (giorni|consecutive|aufeinander|jours)/);
  });

  it.each(LOCALES)('%s: domande frequenti su auto, bollo, assicurazione e acquisto', (locale) => {
    const commute = faqAnswer('trasporti-auto-italiana-lavoro-ch', locale);
    expect(commute).toContain('15.30');
    expect(commute).not.toMatch(/5\s?[–-]\s?10\s?%|\b6 (mesi|months|Monaten|mois)/);

    const tax = faqAnswer('trasporti-bollo-auto-italia', locale);
    for (const fact of ['215', 'REVE', 'Tirano', 'CHF 150', '93-bis']) expect(tax).toContain(fact);
    // Articoli sbagliati: ICI (504/1992, art. 5) e art. 132, che vale per i veicoli dei non residenti.
    expect(tax).not.toMatch(/504\/1992|art\. 132|Art\. 132/);

    const insurance = faqAnswer('trasporti-assicurazione-auto-frontaliere', locale);
    expect(insurance).toMatch(/UCI/);
    expect(insurance).not.toMatch(/15\s?[–-]\s?30\s?%|\b90\b|7[.,]5/);

    const purchase = faqAnswer('trasporti-dogana-acquisto-auto-ch', locale);
    expect(purchase).toContain('1186/2009');
    expect(purchase).not.toMatch(/150\s?[–-]\s?800|6[.,'’  ]?000 km|AIRE/);
  });

  it.each(LOCALES)('%s: condizioni delle masserizie e attestato CO₂', (locale) => {
    const text = renderCarTransferEditorial(locale).join('\n');
    // Modulo 18.44: uso personale all'estero prima del trasferimento, che continua in Svizzera.
    expect(text).toMatch({ it: /usata tu all’estero.*continuerai/, en: /yourself abroad.*keep using/, de: /im Ausland selbst benutzt.*weiter benutzen/, fr: /vous-même à l’étranger.*continuerez/ }[locale]);
    // Sezione della circolazione: richiesto per le auto nuove o quasi nuove.
    expect(text).toMatch(/5[,’]?000 km[^.]*CO₂/);
  });

  it.each(LOCALES)('%s: con il permesso G nessun «modulo 15.20»', (locale) => {
    const answer = NS_FAQ[locale]['faq.questions.daily.a7'];
    expect(answer).not.toContain('15.20');
    expect(answer).toContain('REVE');
  });
});
