/**
 * Conto svizzero del frontaliere e quadro RW: il sito dava due risposte opposte alla stessa domanda.
 *
 * Regola (riletta sulle fonti il 24.12.2026):
 * - D.L. 78/2010, art. 38, comma 13, lettera b): chi lavora in modo continuativo in zona di frontiera non
 *   dichiara, ai fini del monitoraggio, gli investimenti e le attività finanziarie che ha nel Paese in cui
 *   lavora. Comma 13.1: per il conto dello stipendio «e limitatamente alle predette somme, anche al coniuge e ai
 *   familiari di primo grado del titolare del conto eventualmente cointestatari o beneficiari di procure e deleghe». Dal 2027: D.Lgs. 141/2026, testo unico, art. 60.
 * - Istruzioni Redditi Persone fisiche 2026, fascicolo 2, quadro RW (pp. 48-52): l'esonero vuole la maggior
 *   parte dell'anno e cade se le attività sono ancora all'estero sei mesi dopo la fine del lavoro. Il quadro
 *   serve comunque per l'IVAFE: 34,20 euro per conto, se la giacenza media presso lo stesso intermediario supera 5.000 euro.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { getFaqTranslation } from '@/services/seo/faq-translations';
import SEO_PAGES_METADATA from '@/services/seo/seo-pages';

const LOCALES = ['it', 'en', 'de', 'fr'] as const;
type Locale = (typeof LOCALES)[number];
const DECLARE = 'Devo dichiarare il conto bancario svizzero?';
const FILL_IN = 'Come si compila il quadro RW per il conto svizzero?';

type Question = { name?: string; acceptedAnswer?: { text: string } };
const italianAnswer = (question: string): string => Object.values(SEO_PAGES_METADATA)
  .flatMap((page) => [page.structuredData ?? []].flat() as { mainEntity?: Question | Question[] }[])
  .flatMap((node) => [node.mainEntity ?? []].flat())
  .find((item) => item.name === question)!.acceptedAnswer!.text;
const structuredAnswer = (question: string, locale: Locale) =>
  locale === 'it' ? italianAnswer(question) : getFaqTranslation(question, locale)!.a;
const bundle = async (file: string) =>
  (await import(`../services/locales/${file}.ts`)).default as Record<string, string>;

const RULE: Record<Locale, RegExp[]> = {
  it: [/^Di regola no/, /maggior parte dell'anno/, /sei mesi/, /solo per quelle somme/, /istruzioni dell'Agenzia/, /coniuge e ai familiari di primo grado del titolare/],
  en: [/^As a rule, no/, /most of the year/, /six months/, /only for those sums/, /tax agency's instructions/, /spouse and first-degree relatives/],
  de: [/^In der Regel nein/, /grössten Teil des Jahres/, /sechs Monaten/, /nur für diese Beträge/, /Anleitung der italienischen Steuerbehörde/, /Ehepartner und die Verwandten ersten Grades/],
  fr: [/^En principe non/, /plus grande partie de l'année/, /six mois/, /seulement pour ces sommes/, /instructions de l'administration/, /conjoint et aux membres de la famille au premier degré/],
};
const IVAFE = [/IVAFE/, /34[.,]20/, /5[.,\s]?000/];

describe('conto svizzero: una sola risposta in tutto il sito', () => {
  it.each(LOCALES)('guida, pagina FAQ e dati strutturati dicono la stessa cosa, in %s', async (locale) => {
    const guide = (await bundle(`${locale}-fisco`))['taxReturn.faq.a5'];
    expect((await bundle(`${locale}-ns-faq`))['faq.questions.taxes.a5']).toBe(guide);
    expect(structuredAnswer(DECLARE, locale)).toBe(guide);
    for (const part of [...RULE[locale], ...IVAFE, /78\/2010/, /13\.1/, /141\/2026/]) expect(guide).toMatch(part);
  });

  it.each(LOCALES)('la compilazione parte da chi è esonerato e chiede la giacenza media, in %s', (locale) => {
    const answer = structuredAnswer(FILL_IN, locale);
    for (const part of [...IVAFE, /071/, /pf2_istruzioni_2026/]) expect(answer).toMatch(part);
    // Il valore massimo (colonna 9) si indica solo per i conti in Paesi non collaborativi.
    expect(answer).not.toMatch(/31[/.]12|massimo|maximum|Höchstwert|maximale/);
  });
});

describe('nessun testo del sito manda il conto svizzero nel quadro RW senza dire quando', () => {
  const FILES = [
    'services/seo/seo-pages.ts',
    'services/seo/faq-translations.ts',
    'services/seo/howto-translations.ts',
    'build-plugins/editorialContent.ts',
    'data/faq-hub/category-fisco.ts',
    'public/llms-full.txt',
    'public/en/llms-full.txt',
  ];
  const ACCOUNT_IN_RW = (line: string) =>
    /\bRW\b/.test(line) && /\bcont[oi]\b|\baccounts?\b|kont(?:o|en)|\bcomptes?\b/i.test(line);
  const SAYS_WHEN = /IVAFE|di regola|as a rule|in der Regel|en principe/i;
  const uncovered = (text: string) => text.split('\n')
    .filter((line) => ACCOUNT_IN_RW(line) && !/^\s*(?:\/\/|"name"|q:|"[^"]*": \{$)/.test(line))
    .filter((line) => !SAYS_WHEN.test(line) || /(?:non (?:si )?pag\w+|not pay|keine|pas) (?:l')?IVAFE/i.test(line));

  it.each(FILES)('%s', (file) => {
    const text = readFileSync(resolve(__dirname, '..', file), 'utf8');
    expect(text).toMatch(/\bRW\b/);
    expect(uncovered(text)).toEqual([]);
  });

  it.each(LOCALES)('testi dell\'interfaccia, in %s', async (locale) => {
    for (const name of ['fisco', 'guide', 'ns-faq', 'stats']) {
      const answers = Object.entries(await bundle(`${locale}-${name}`)).filter(([key]) => !/\.q\d+$/.test(key));
      expect(answers.some(([, text]) => /\bRW\b/.test(text)), name).toBe(true);
      expect(answers.flatMap(([, text]) => uncovered(text)), name).toEqual([]);
    }
  });

  it('riconosce le frasi sbagliate che il sito pubblicava', () => {
    for (const wrong of [
      'Sì, il conto svizzero va dichiarato nel quadro RW per il monitoraggio fiscale. Non paghi IVAFE sui conti.',
      'Yes, the Swiss account must be declared in Section RW for tax monitoring purposes. You do not pay IVAFE on bank accounts.',
      'Ja, das Schweizer Konto muss im Abschnitt RW zur steuerlichen Überwachung deklariert werden. Auf Bankkonten zahlt man keine IVAFE.',
      "Oui, le compte suisse doit être déclaré dans la section RW pour le suivi fiscal. Vous ne payez pas l'IVAFE sur les comptes bancaires.",
      '- The Quadro RW declaration may also be required for Swiss bank accounts and pension assets.',
    ]) expect(uncovered(wrong), wrong).toHaveLength(1);
  });
});
