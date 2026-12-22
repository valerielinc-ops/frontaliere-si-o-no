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
    expect(read('build-plugins/editorialContent.ts')).toContain('CHF 279-487/month');
  });

  it('non torna la forchetta senza fonte per i frontalieri', () => {
    for (const rel of ['services/seo/seo-pages.ts', 'services/seo/faq-translations.ts', 'build-plugins/editorialContent.ts']) {
      expect(read(rel), rel).not.toMatch(/270[-–]560/);
    }
  });
});
