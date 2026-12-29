import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import { expect, it, vi } from 'vitest';
import { staticPagesPlugin } from '../build-plugins/staticPagesPlugin';
import { pensionParametersForDate } from '../services/pensionParameters';
import { buildSimulationFaq } from '../services/seo/simulationFaq';
import { defaultTicinoCalculatorTaxYear } from '../services/ticinoTariffYear';

const site = 'https://frontaliereticino.ch';
const routes = [
  ['/calcola-stipendio/', '/en/calculate-salary/', '/de/gehalt-berechnen/', '/fr/calculer-salaire/'],
  [
    '/tasse-e-pensione/simulazione-tasse-nuovi-frontalieri/',
    '/en/taxes-and-pension/tax-simulation-new-cross-border-workers/',
    '/de/steuern-und-vorsorge/steuerberechnung-neue-grenzgaenger/',
    '/fr/impots-et-retraite/simulation-impots-nouveaux-frontaliers/',
  ],
] as const;

const copy = [
  ['it', 'Quale tariffa usa il calcolatore?', 'Cosa cambia nel 2027 per la tassazione dei nuovi frontalieri?',
    'scaglioni 2027', 'scaglioni dello stesso anno', 'contributi dipendono dai dati inseriti', 'limiti del salario coordinato LPP seguono l\'edizione applicabile'],
  ['en', 'Which tariff does the calculator use?', 'What changes in 2027 for the taxation of new cross-border workers?',
    '2027 brackets', 'IRPEF brackets of that same year', 'depend on the inputs', 'LPP coordinated salary limits follow the applicable edition'],
  ['de', 'Welchen Tarif verwendet der Rechner?', 'Was ändert sich 2027 bei der Besteuerung neuer Grenzgänger?',
    'Tarifstufen 2027', 'IRPEF-Tarifstufen desselben Jahres', 'Beiträge hängen von den Eingaben ab', 'Grenzen des koordinierten BVG-Lohns gelten die Vorsorgeparameter der jeweils anwendbaren Ausgabe'],
  ['fr', 'Quel barème utilise le calculateur ?', 'Que change 2027 pour l\'imposition des nouveaux frontaliers ?',
    'tranches 2027', 'tranches de l’IRPEF de cette même année', 'cotisations dépendent des données saisies', 'limites du salaire coordonné LPP suivent l’édition applicable'],
] as const;

interface Question {
  name: string;
  acceptedAnswer: { text: string };
}

it.each([
  ['2026-12-31T22:59:59Z', 2026],
  ['2027-01-01T00:00:00Z', 2027],
])('serves the simulator FAQ answers in HTML and JSON-LD at %s', async (date, edition) => {
  const destination = mkdtempSync(join(tmpdir(), 'simulator-faq-static-'));
  vi.setSystemTime(new Date(date));
  try {
    expect(defaultTicinoCalculatorTaxYear()).toBe(edition);
    expect(pensionParametersForDate().year).toBe(edition);

    const sitemap = readFileSync('public/sitemap-pages.xml', 'utf8');
    const source = sitemap.match(/<url>[\s\S]*?<\/url>/g)?.filter(block =>
      routes.some(([path]) => block.includes(`<loc>${site}${path}</loc>`)));
    expect(source).toHaveLength(routes.length);
    mkdirSync(join(destination, 'public'));
    mkdirSync(join(destination, 'services/seo'), { recursive: true });
    writeFileSync(join(destination, 'public/sitemap-pages.xml'), `<urlset>${source!.join('')}</urlset>`);
    copyFileSync('services/seo/seo-pages.ts', join(destination, 'services/seo/seo-pages.ts'));

    const closeBundle = staticPagesPlugin(destination).closeBundle as () => Promise<void>;
    await closeBundle();

    for (const [i, [locale, calculatorQuestion, taxQuestion, calculatorBrackets, taxBrackets, ...fragments]] of copy.entries()) {
      for (const [paths, question, brackets] of [[routes[0], calculatorQuestion, calculatorBrackets], [routes[1], taxQuestion, taxBrackets]] as const) {
        const html = readFileSync(join(destination, 'dist', paths[i], 'index.html'), 'utf8');
        const document: Document = new JSDOM(html).window.document;
        const faq = Array.from(document.querySelectorAll('script[type="application/ld+json"]'))
          .map(script => JSON.parse(script.textContent ?? ''))
          .find(schema => schema['@type'] === 'FAQPage');
        const answer = (faq?.mainEntity as Question[] | undefined)
          ?.find(item => item.name === question)?.acceptedAnswer.text;
        const term = Array.from(document.querySelectorAll('dt')).find(item => item.textContent === question);
        const visible = term?.nextElementSibling?.textContent;
        expect(visible, paths[i]).toBe(answer);
        for (const fragment of [brackets, ...fragments]) expect(answer, paths[i]).toContain(fragment);
        if (question === taxQuestion) {
          expect(answer).toBe(buildSimulationFaq(locale).find(item => item.q === question)?.a);
          expect(document.querySelectorAll('#fiscal-examples-2026 tbody tr')).toHaveLength(8);
        }
      }
    }
  } finally {
    vi.useRealTimers();
    rmSync(destination, { recursive: true, force: true });
  }
});
