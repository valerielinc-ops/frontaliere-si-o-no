import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (rel: string) => readFileSync(new URL(`../../${rel}`, import.meta.url), 'utf8');

describe('premi LAMal per i residenti in Italia', () => {
  it('le pagine citano la tabella UFSP per l’Italia, non i premi del Ticino', () => {
    // La voce del comparatore non fissa più fasce e anno: li espone la tabella
    // costruita dal mirror UE (tests/health-comparison-contract.test.tsx).
    const comparator = read('services/seo/seo-pages.ts');
    expect(comparator).toContain(
      'non quelli del Cantone di lavoro. Consulta la tabella dei premi UFSP per l’Italia con anno e copertura infortuni.',
    );
    expect(read('build-plugins/editorialContent.ts')).toContain('CHF 306.90-509.40/month');
  });

  it('non torna la forchetta senza fonte per i frontalieri', () => {
    for (const rel of ['services/seo/seo-pages.ts', 'services/seo/faq-translations.ts', 'build-plugins/editorialContent.ts']) {
      expect(read(rel), rel).not.toMatch(/270[-–]560/);
    }
  });
});

// BAG, «EU/EFTA/UK premiums 2027», Italy, without accident cover, adults 26+:
// https://www.priminfo.admin.ch/downloads/gesamtbericht_eu-2027.pdf
const LOCALES = ['it', 'en', 'de', 'fr'] as const;
const PREMIUM_SOURCES = [
  'build-plugins/editorialContent.ts',
  'services/seo/seo-pages.ts',
  'services/seo/faq-translations.ts',
  ...LOCALES.flatMap((l) => ['guide', 'stats', 'core'].map((part) => `services/locales/${l}-${part}.ts`)),
];

describe('premi 2027 per chi abita in Italia', () => {
  it.each(PREMIUM_SOURCES)('%s non presenta la forchetta 2026 come attuale', (rel) => {
    const source = read(rel);
    expect(source).not.toMatch(/279[-–]487/);
    expect(source).toContain('306.90');
  });
});

describe('guida LAMal per frontalieri', () => {
  const guide = () => {
    const source = read('build-plugins/editorialContent.ts');
    const start = source.indexOf("'/guida-frontaliere/lamal-frontalieri': {");
    return source.slice(start, source.indexOf("'/vita-in-ticino/outlet-svizzera-fox-town-mendrisio'", start));
  };

  it('non promette la deduzione di 3.000 euro che il resto del sito smentisce', () => {
    expect(guide()).not.toMatch(/deducibili fino a|tax-deductible in Italy up to|bis zu EUR 3\.000|déductibles en Italie jusqu/);
    expect(guide()).toContain('non elencano i premi della LAMal');
  });

  // Art. 7(1)-(2) KVG/LAMal: 31 March for 1 July, 30 November for 1 January.
  it('non inventa la disdetta del 30 settembre', () => {
    expect(guide()).not.toMatch(/30 settembre|30 September/);
    expect(guide()).toContain('entro il 31 marzo per cambiare dal 1° luglio');
  });

  // BAG leaflet for families of cross-border workers resident in Italy, case 2.
  it('dice che i figli restano in Italia se l’altro genitore lavora in Italia', () => {
    expect(read('services/seo/seo-pages.ts')).toContain('i figli restano assicurati in Italia');
  });
});

// Pages that show the premiums outside the dedicated LAMal texts: calculator SEO block,
// salary landings, FAQs. 2026 may appear only on a line that also gives 2027.
describe('nessun blocco presenta solo i premi 2026', () => {
  it.each([
    'build-plugins/staticPagesPlugin.ts',
    'build-plugins/shared/salaryLandingShell.ts',
    'services/seo/seo-pages.ts',
    'services/seo/faq-translations.ts',
  ])('%s', (rel) => {
    const only2026 = read(rel).split('\n').filter((line) => /(CHF |\b)279([.,]00)?(\b|-)/.test(line) && !/306[.,]90|307-509/.test(line));
    expect(only2026.map((line) => line.slice(0, 120))).toEqual([]);
  });

  it('la domanda sul costo in Ticino porta l’anno della risposta', () => {
    expect(read('services/seo/seo-pages.ts')).not.toContain('costa la LAMal per un frontaliere in Ticino nel 2026?');
  });

  it('la disdetta dice quale assicurato riguarda', () => {
    expect(read('build-plugins/editorialContent.ts')).toContain('Se sei un frontaliere assicurato in Svizzera con la LAMal di base');
  });
});
