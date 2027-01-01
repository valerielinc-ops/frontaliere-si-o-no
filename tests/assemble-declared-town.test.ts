import { describe, expect, it } from 'vitest';
// @ts-expect-error — plain .mjs script, no type declarations
import { applySwissLocationGate, inferCantonForAssembledJob } from '../scripts/assemble-jobs-dataset.mjs';
// @ts-expect-error — plain .mjs lib, no type declarations
import { inferCantonFromJobEvidence, jobAdText } from '../scripts/lib/canton-evidence.mjs';

/**
 * The workplace the ad declares wins over a town its text only mentions.
 *
 * Replaying the 38,942 rows of the crawler slices on 2026-12-30, 135 jobs
 * were published in a canton other than the one of their declared town:
 *  A. the gate compared the label as written («Mendrisio, TI») with the
 *     canton, found no such town there and took one from the prose;
 *  B. the label was an area or a spelling the lookups did not know;
 *  C. the town has namesakes, and the record carried the crawler's guess.
 * Labels and cantons below are the real ones, texts and employers are made up.
 */
type Row = { label: string; canton: string; text: string; title?: string; company?: string; postalCode?: string };

function assemble({ label, canton, text, title = 'Mitarbeiter:in', company = 'Muster AG', postalCode = '' }: Row) {
  const job: Record<string, any> = {
    title, company, postalCode, canton, location: label, addressLocality: label, description: text,
  };
  if (applySwissLocationGate([job]).jobs.length === 0) return null;
  const evidence = inferCantonForAssembledJob(job, { crawlerCanton: canton });
  return { ...evidence, town: job.addressLocality, canton: evidence.canton || canton };
}
const placed = (row: Row) => {
  const result = assemble(row);
  return result && [result.town, result.canton];
};

describe('A. a declared town is not replaced by one the text mentions', () => {
  it.each([
    ['Mendrisio, TI', 'TI', 'Unser Hauptsitz ist in Oerlikon.', 'Mendrisio', 'TI'],
    ['Kantonsspital Münsterlingen', 'TG', 'Zusammenarbeit mit dem Spital in St. Gallen.', 'Münsterlingen', 'TG'],
    ['2540 Grenchen', 'SO', 'Autres sites à Sion et à Moutier.', 'Grenchen', 'SO'],
    ['Genève 13', 'GE', 'Der Hauptsitz ist in Winterthur.', 'Genève', 'GE'],
    ['Hegnau-Volketswil', 'ZH', 'Unser Hauptsitz ist in Luzern.', 'Volketswil', 'ZH'],
    ['Biel', 'BE', 'Unser Hauptsitz ist in Olten.', 'Biel/Bienne', 'BE'],
    ['BUELACH', 'ZH', 'Notre siège se trouve à Crissier.', 'Bülach', 'ZH'],
  ])('%s [%s]', (label, canton, text, town, expected) => {
    expect(placed({ label, canton, text })).toEqual([town, expected]);
  });

  it('keeps the text as judge where the label leaves the choice open', () => {
    // Two towns listed, and the text says which one.
    expect(placed({ label: 'Basel oder Bern', canton: 'BE', text: 'Der Arbeitsort ist Bern.' })).toEqual(['Bern', 'BE']);
    // The declared town is not in the record's canton, the one in the text is.
    expect(placed({ label: 'Rotkreuz Campus', canton: 'BS', text: 'Der Arbeitsort ist Basel.' })).toEqual(['Basel', 'BS']);
    expect(placed({ label: 'Bern (Wankdorf)', canton: 'BE', text: 'Unser Hauptsitz ist in Olten.' })?.[1]).toBe('BE');
  });

  it.each([
    ['Mendrisio, TI', 'ZH', 'Unser Hauptsitz ist in Zürich.', 'Mendrisio', 'TI'],
    ['Mendrisio (TI)', 'ZH', 'Unser Hauptsitz ist in Zürich.', 'Mendrisio (TI)', 'TI'],
    ['6850 Mendrisio', 'ZH', 'Unser Hauptsitz ist in Zürich.', 'Mendrisio', 'TI'],
    ['Mendrisio, Kanton Tessin', 'ZH', 'Unser Hauptsitz ist in Zürich.', 'Mendrisio', 'TI'],
    ['2540 Grenchen', 'GE', 'Notre siège se trouve à Genève.', 'Grenchen', 'SO'],
  ])('%s writes its own canton: the record of %s and a town of it in the text do not count', (label, canton, text, town, expected) => {
    expect(placed({ label, canton, text })).toEqual([town, expected]);
  });

  it('does not move a Ticino job to the second town of its label', () => {
    expect(placed({ label: 'Lugano Ginevra', canton: 'TI', text: 'Cerchiamo personale di vendita.' })).toEqual(['Lugano', 'TI']);
  });
});

describe('B. an area bounds the workplace', () => {
  it.each([
    ['Kanton Aargau', 'AG', 'Mit dem Zug schnell in Zürich.'],
    ['Kanton Thurgau', 'TG', 'Mit dem Zug schnell in Zürich.'],
    ['canton de Vaud', 'VD', 'Notre siège se trouve à Fribourg.'],
    ['Neuenburg, Schweiz', 'NE', 'Der Hauptsitz ist in Lugano.'],
    ['Berner Oberland', 'BE', 'Unser Büro in Baden berät dich gern.'],
    ['Viamala', 'GR', 'Der Hauptsitz ist in Baar.'],
  ])('%s [%s] keeps its canton', (label, canton, text) => {
    expect(placed({ label, canton, text })?.[1]).toBe(canton);
  });

  it('takes a town of the text that lies in the area, or that the text announces as the area', () => {
    expect(placed({ label: 'Kanton Aargau', canton: 'AG', text: 'Der Arbeitsort ist Lenzburg.' })).toEqual(['Lenzburg', 'AG']);
    expect(placed({ label: 'AG-Aargau', canton: 'AG', text: 'Für den Grossraum Niedergösgen, SO suchen wir dich.' })?.[1]).toBe('SO');
  });

  it('does not read a town in the name of an area, nor drop the job for it', () => {
    // Two districts of Solothurn, not the village of Thal (SG).
    expect(placed({ label: 'Thal-Gäu', canton: 'SO', text: 'Wir suchen dich.' })).toEqual(['Thal-Gäu', 'SO']);
    expect(placed({ label: 'Kanton Zürich', canton: 'ZH', text: 'Wir suchen dich.' })).toEqual(['Kanton Zürich', 'ZH']);
    // Six cantons: the area alone is no reason to pick the record's.
    expect(placed({ label: 'Zentralschweiz', canton: 'LU', text: 'Wir suchen dich.' })).toBeNull();
  });

  it('reads the title of a macro-region job, unless it names two cantons', () => {
    const at = (title: string) => placed({
      label: 'Suisse romande', canton: 'VD', title, text: 'La banque est basée à Zurich, en Suisse.',
    });
    expect(at('Conseiller Affluent - Bulle (80-100%)')).toEqual(['Bulle', 'FR']);
    expect(at('Responsable de succursale Genève')).toEqual(['Genève', 'GE']);
    expect(at('Conseiller - Lausanne / Genève')).toEqual(['Suisse romande', 'VD']);
    expect(at('Conseiller - 40% - 80%')).toEqual(['Suisse romande', 'VD']);
  });

  it('places an employer building by its own postal code', () => {
    expect(placed({
      label: 'Musterklinik Clinique des Grange', canton: 'GE', postalCode: '1224', company: 'Musterklinik Genève',
      text: 'La clinique des Grangettes recrute.',
    })).toEqual(['Chêne-Bougeries', 'GE']);
  });

  it('still drops a label that is no Swiss place', () => {
    expect(placed({ label: 'Baden-Württemberg', canton: 'AG', text: 'Wir suchen dich.' })).toBeNull();
  });
});

describe('C. namesakes are settled by the ad, never guessed', () => {
  it.each([
    ['Brügg', 'AG', 'Wir suchen dich.', 'BE'],
    ['Thürnen', 'BE', 'Wir suchen dich.', 'BL'],
    ['Abtwil', 'AG', 'Arbeitsort: 9030 Abtwil', 'SG'],
    ['Wohlen', 'VD', 'Arbeitsort: 5610 Wohlen', 'AG'],
    ['Wohlen', '', 'Arbeitsort: 5610 Wohlen', 'AG'],
    ['Buchs', 'SG', 'Arbeitsort: 5033 Buchs', 'AG'],
    ['Seewen', 'SO', 'Arbeitsort: 6423 Seewen', 'SZ'],
    ['Nussbaumen', 'FR', 'Arbeitsort: 5415 Nussbaumen', 'AG'],
    // 4105 runs across a cantonal border: the municipality decides.
    ['Biel-Benken', 'BE', 'Arbeitsort: 4105 Biel-Benken', 'BL'],
  ])('%s [%s] with «%s» is in %s', (label, canton, text, expected) => {
    const result = assemble({ label, canton, text });
    expect(result?.canton).toBe(expected);
    expect(result?.settled).toBe(true);
    // The wrong stamp no longer counts against the pin ledger.
    expect(result?.crawlerCanton).toBe('');
  });

  it.each([
    ['Brugg', 'AG', 'Wir suchen dich.'],
    ['Brugg', 'BE', 'Wir suchen dich.'], // sources drop accents: may be Brügg
    ['Abtwil', 'AG', 'Arbeitsort: 5646 Abtwil'],
    ['Buchs', 'SG', 'Wir suchen dich.'],
    ['Buchs', 'SG', 'Filialen: 9470 Buchs und 5033 Buchs'], // both: settles nothing
    ['Buchs', 'SG', 'Arbeitsort: 5033 Buchsweg'], // another word
    ['Wohlen', 'BE', 'Wir suchen dich.'],
    ['Gossau', 'ZH', 'Wir suchen dich.'],
  ])('%s [%s] with «%s» stays', (label, canton, text) => {
    const result = assemble({ label, canton, text });
    expect(result?.canton).toBe(canton);
    expect(result?.crawlerCanton).toBe(canton);
  });

  it('gives the location audit and repair the same answer as the assembly', () => {
    const job = { description: '', descriptionByLocale: { de: 'Arbeitsort: 9030 Abtwil' } };
    const evidence = { cityText: 'Abtwil', locationText: 'Abtwil', crawlerCanton: 'AG' };
    expect(inferCantonFromJobEvidence({ ...evidence, adText: jobAdText(job) })).toBe('SG');
    expect(inferCantonFromJobEvidence(evidence)).toBe('AG');
    expect(jobAdText({})).toBe('');
  });

  it('does not take a name the lists do not know for a town that looks like it', () => {
    // Rosé (FR) is a colour, a name and a hamlet: the record's canton stays.
    expect(placed({ label: 'Rosé', canton: 'FR', postalCode: '1754', text: 'Wir suchen dich.' })).toEqual(['Rosé', 'FR']);
  });

  it('leaves a homonym without canton unknown when nothing settles it', () => {
    expect(assemble({ label: 'Wohlen', canton: '', text: 'Wir suchen dich.' })?.canton).toBe('');
  });
});
