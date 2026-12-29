import { describe, expect, it } from 'vitest';
import { renderLocationFrontalierContext } from '../../build-plugins/shared/locationFrontalierContext';

const LOCALES = ['it', 'en', 'de', 'fr'] as const;
const TYPES = ['apprenticeship', 'internship', 'partTime'] as const;
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

describe('what a cross-border worker should check on a town page', () => {
  it('titles the section after the list of the page', () => {
    const heading = (locale: typeof LOCALES[number], offers: string) =>
      renderLocationFrontalierContext({ locale, offers, location: 'Lugano' }).match(/<h2[^>]*>([^<]+)</)?.[1];
    expect(heading('it', 'Offerte nella sanità a Lugano')).toBe('Offerte nella sanità a Lugano per i frontalieri');
    expect(heading('en', 'Health jobs in Lugano')).toBe('Health jobs in Lugano for cross-border workers');
    expect(heading('de', 'Stellen im Gesundheitswesen in Lugano')).toBe('Stellen im Gesundheitswesen in Lugano für Grenzgänger');
    expect(heading('fr', 'Offres dans la santé à Lugano')).toBe('Offres dans la santé à Lugano pour les frontaliers');
  });

  it('says that the pension threshold is a yearly salary, never a share of full time', () => {
    const [it_, en, de, fr] = LOCALES.map((locale) =>
      text(renderLocationFrontalierContext({ locale, typeKey: 'partTime', offers: 'x', location: 'Lugano' })));
    expect(it_).toContain('conta il salario annuo presso ogni datore di lavoro, non la percentuale');
    expect(en).toContain('what counts is the yearly salary with each employer, not the percentage');
    expect(de).toContain('zählt der Jahreslohn bei jedem Arbeitgeber, nicht das Pensum');
    expect(fr).toContain('c’est le salaire annuel auprès de chaque employeur qui compte, pas le pourcentage');
  });

  it('keeps every text long enough, sourced and free of undocumented figures', () => {
    for (const locale of LOCALES) {
      for (const typeKey of [...TYPES, undefined]) {
        const html = renderLocationFrontalierContext({ locale, typeKey, offers: 'x', location: 'Lugano' });
        const label = `${locale} ${typeKey ?? 'sector'}`;
        expect(text(html).split(' ').length, label).toBeGreaterThan(120);
        expect(html, label).toContain('href="https://www4.ti.ch/di/spop/');
        expect(text(html), label).not.toMatch(/35-50|18-28|CHF \d|undefined/);
        // External sources and the simulator of the page's own language.
        const internal = [...html.matchAll(/href="(\/[^"]*)"/g)].map((match) => match[1]);
        expect(internal, label).toHaveLength(1);
        expect(internal[0], label).toMatch(locale === 'it' ? /^\/calcola-stipendio\/$/ : new RegExp(`^/${locale}/[a-z-]+/$`));
      }
    }
  });

  it('escapes the names it receives', () => {
    const html = renderLocationFrontalierContext({ locale: 'it', offers: 'Stage <b>', location: 'A & B' });
    expect(html).toContain('Stage &lt;b&gt; per i frontalieri');
    expect(html).toContain('viaggio verso A &amp; B:');
  });
});
