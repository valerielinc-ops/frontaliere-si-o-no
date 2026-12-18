import { describe, expect, it, vi } from 'vitest';
import {
  STYLE_LINT_KEY, fold, lintStyle, sentencesOf, styleLintMode, styleLintPass, styleLintSummary,
} from '../functions/src/assistedApplicationStyleLint.js';
// @ts-expect-error: the runner helper is plain .mjs
import { previousApplicationTexts } from '../scripts/assisted-application/lib/style-lint.mjs';

type Example = { text: string; kinds: string[]; previous?: string[] };

// Invented sentences only: no line of a real CV or letter.
const EXAMPLES: Record<string, Example[]> = {
  it: [
    { text: 'Gentile Direzione,\nCon la presente mi candido per il posto di magazziniere.', kinds: ['empty_phrase'] },
    { text: 'Sono una persona dinamica e porto valore aggiunto a ogni squadra.', kinds: ['empty_phrase', 'empty_phrase'] },
    { text: 'Mi descrivo come motivata, flessibile e puntuale nel lavoro quotidiano.', kinds: ['adjective_triplet'] },
    { text: 'Ho gestito il magazzino — con ordine — e le consegne — ogni giorno.', kinds: ['dash_chain'] },
    { text: 'Ho imballato i colli. Ho caricato i furgoni. Ho contato le scorte. Ho chiuso il turno.', kinds: ['same_opening'] },
    { text: 'Ho caricato i furgoni del mattino e controllato le bolle di consegna.', kinds: ['same_opening'], previous: ['Ho caricato i furgoni del mattino e controllato le bolle di consegna ogni giorno.'] },
    { text: 'Gentile Direzione,\nDal 2019 preparo ordini in un magazzino di medie dimensioni e conosco il carrello elevatore.', kinds: [] },
    { text: 'Lavoro con attenzione e dico subito quando una consegna non torna.', kinds: [] },
    { text: 'Sono precisa e puntuale, e imparo in fretta i programmi nuovi.', kinds: [] },
    { text: 'Resto a disposizione per un colloquio nella settimana che preferite.', kinds: [] },
  ],
  en: [
    { text: 'Dear Sir or Madam,\nI am writing to express my interest in the stockroom role.', kinds: ['empty_phrase'] },
    { text: 'I am a team player and a perfect fit for a fast-paced warehouse.', kinds: ['empty_phrase', 'empty_phrase', 'empty_phrase'] },
    { text: 'I am motivated, flexible and punctual in my daily work.', kinds: ['adjective_triplet'] },
    { text: 'I managed the stock — with care — and the deliveries — every day.', kinds: ['dash_chain'] },
    { text: 'I packed the parcels. I loaded the vans. I counted the shelves. I checked the labels.', kinds: ['same_opening'] },
    { text: 'I loaded the morning vans and checked every delivery note for errors.', kinds: ['same_opening'], previous: ['I loaded the morning vans and checked every delivery note for errors last year.'] },
    { text: 'Since 2019 I have picked orders in a mid-sized warehouse and hold a forklift licence.', kinds: [] },
    { text: 'I work carefully and say at once when a delivery does not add up.', kinds: [] },
    { text: 'I am precise and learn new systems quickly.', kinds: [] },
    { text: 'I am available for an interview any afternoon next week.', kinds: [] },
  ],
  de: [
    { text: 'Sehr geehrte Damen und Herren,\nHiermit bewerbe ich mich auf die Stelle im Lager.', kinds: ['empty_phrase'] },
    { text: 'Ich bin ein Teamplayer und suche ein dynamisches Umfeld.', kinds: ['empty_phrase', 'empty_phrase', 'empty_phrase'] },
    { text: 'Ich arbeite motiviert, zuverlässig und engagiert im Alltag.', kinds: ['adjective_triplet'] },
    { text: 'Ich führte das Lager — mit Sorgfalt — und die Lieferungen — täglich.', kinds: ['dash_chain'] },
    { text: 'Ich packte die Pakete. Ich lud die Lieferwagen. Ich zählte die Regale. Ich prüfte die Etiketten.', kinds: ['same_opening'] },
    { text: 'Ich belud die Lieferwagen am Morgen und prüfte jeden Lieferschein auf Fehler.', kinds: ['same_opening'], previous: ['Ich belud die Lieferwagen am Morgen und prüfte jeden Lieferschein auf Fehler im Jahr davor.'] },
    { text: 'Seit 2019 kommissioniere ich Aufträge in einem mittelgrossen Lager und fahre Stapler.', kinds: [] },
    { text: 'Ich arbeite genau und melde sofort, wenn eine Lieferung nicht stimmt.', kinds: [] },
    { text: 'Ich lerne neue Programme schnell und rechne sorgfältig.', kinds: [] },
    { text: 'Für ein Gespräch bin ich nächste Woche an jedem Nachmittag frei.', kinds: [] },
  ],
  fr: [
    { text: 'Madame, Monsieur,\nJe me permets de vous adresser ma candidature pour le poste au dépôt.', kinds: ['empty_phrase'] },
    { text: 'Je suis une personne dynamique avec un esprit d’équipe.', kinds: ['empty_phrase', 'empty_phrase'] },
    { text: 'Je me décris comme motivée, flexible et ponctuelle au quotidien.', kinds: ['adjective_triplet'] },
    { text: 'J’ai tenu le stock — avec soin — et les livraisons — chaque jour.', kinds: ['dash_chain'] },
    { text: 'J’ai emballé les colis. J’ai chargé les camionnettes. J’ai compté les rayons. J’ai vérifié les étiquettes.', kinds: ['same_opening'] },
    { text: 'J’ai chargé les camionnettes du matin et vérifié chaque bon de livraison avec soin.', kinds: ['same_opening'], previous: ['J’ai chargé les camionnettes du matin et vérifié chaque bon de livraison avec soin l’an dernier.'] },
    { text: 'Depuis 2019, je prépare des commandes dans un dépôt de taille moyenne et je conduis un chariot élévateur.', kinds: [] },
    { text: 'Je travaille avec attention et je signale tout de suite une livraison qui ne correspond pas.', kinds: [] },
    { text: 'J’apprends vite les nouveaux outils et je compte avec précision.', kinds: [] },
    { text: 'Je suis disponible pour un entretien tous les après-midi de la semaine prochaine.', kinds: [] },
  ],
};

describe('style lint: ten invented examples per language', () => {
  for (const [language, examples] of Object.entries(EXAMPLES)) {
    describe(language, () => {
      it('has ten examples', () => expect(examples).toHaveLength(10));
      it.each(examples.map((example, index) => [index, example] as const))('example %i', (_index, example) => {
        const result = lintStyle({ texts: { coverLetter: example.text }, language, previous: example.previous || [] });
        expect(result.issues.map((issue: { kind: string }) => issue.kind).sort()).toEqual([...example.kinds].sort());
        expect(result.ok).toBe(example.kinds.length === 0);
      });
    });
  }
});

describe('style lint: salutations and reused wording', () => {
  it.each([
    ['it', 'Gentile responsabile del reparto di selezione', 'Oggi preparo ordini a mano.',
      'Verifico le bolle di consegna.', 'Resto a disposizione per un colloquio.',
      'Da 8 anni sono saldatore presso Brinovela e ho un diploma tecnico.'],
    ['en', 'Dear members of the recruitment committee', 'Today I pack crates by hand.',
      'My shift starts before dawn.', 'I look forward to hearing from you.',
      'For 8 years I worked as a welder at Brinovela and hold a technical degree.'],
    ['de', 'Sehr geehrte Mitglieder der zuständigen Auswahlkommission', 'Heute verpacke ich Kisten von Hand.',
      'Meine Schicht beginnt vor Sonnenaufgang.', 'Ich freue mich auf ein persönliches Gespräch.',
      'Seit 8 Jahren arbeite ich als Schweisser bei Brinovela und habe einen technischen Abschluss.'],
    ['fr', 'Madame, Monsieur', 'Chaque matin je prépare les caisses.',
      'Mon service débute avant l’aube.', 'Je reste à votre disposition pour un entretien.',
      'Depuis 8 ans je suis soudeur chez Brinovela et je possède un diplôme technique.'],
  ])('%s distinguishes salutations, formulas and facts', (language, greeting, first, second, formula, facts) => {
    const compare = (current: string, earlier: string) =>
      lintStyle({ texts: { t: current }, language, previous: [earlier] }).issues.map(({ kind }: { kind: string }) => kind);

    expect(compare(`${greeting}, ${first}`, `${greeting},\n${second}`)).toEqual([]);
    expect(compare(`${first} ${formula}`, `${second} ${formula}`)).toEqual(['repeated_across']);
    expect(compare(`${greeting}: ${facts}`, `${greeting},\n${facts}`)).toEqual([]);
  });
});

describe('style lint: details', () => {
  it('reads the switch: off unless exactly shadow or on', () => {
    expect(styleLintMode({})).toBe('off');
    expect(styleLintMode({ [STYLE_LINT_KEY]: '' })).toBe('off');
    expect(styleLintMode({ [STYLE_LINT_KEY]: 'true' })).toBe('off');
    expect(styleLintMode({ [STYLE_LINT_KEY]: ' Shadow ' })).toBe('shadow');
    expect(styleLintMode({ [STYLE_LINT_KEY]: 'ON' })).toBe('on');
  });

  it('folds accents, the German double s and typographic apostrophes', () => {
    expect(fold('  Über GROSSEM Interesse, c’est ')).toBe("uber grossem interesse, c'est");
  });

  it('drops the salutation and the closing from the sentences', () => {
    expect(sentencesOf('Gentile Direzione,\nScrivo per il posto. Lavoro bene.\nCordiali saluti,')).toEqual(['Scrivo per il posto.', 'Lavoro bene.']);
  });

  it('flags two long dashes in a sentence, or three in a text, not one', () => {
    const one = lintStyle({ texts: { t: 'Ho lavorato in un negozio — ogni sabato.' } });
    expect(one.ok).toBe(true);
    const spread = lintStyle({ texts: { t: 'Uno — due. Tre — quattro. Cinque — sei.' } });
    expect(spread.issues.map((issue: { kind: string }) => issue.kind)).toEqual(['dash_chain']);
  });

  it('matches whole words only: no phrase inside another word', () => {
    expect(lintStyle({ texts: { t: 'Il resynergy non è una parola.' }, language: 'en' }).ok).toBe(true);
  });

  it('flags an opening equal to an earlier letter of the same candidate', () => {
    const previous = ['Gentile Direzione,\nMi candido con entusiasmo per la posizione aperta presso la vostra sede.'];
    const text = 'Gentile Direzione,\nMi candido con entusiasmo per il posto di autista.';
    const result = lintStyle({ texts: { coverLetter: text }, language: 'it', previous });
    expect(result.issues.map((issue: { kind: string }) => issue.kind)).toEqual(['same_opening']);
  });

  it('compares with nothing when there are no earlier texts', () => {
    expect(lintStyle({ texts: { t: 'Ho caricato i furgoni del mattino e controllato le bolle.' }, previous: [] }).ok).toBe(true);
  });

  it('caps the findings and counts them per kind without keeping any text', () => {
    const text = Array.from({ length: 30 }, () => 'team player').join('. ');
    const { issues } = lintStyle({ texts: { a: text, b: text, c: text }, language: 'en' });
    expect(issues.length).toBeLessThanOrEqual(12);
    const summary = styleLintSummary(issues);
    expect(summary.found).toBe(issues.length);
    expect(Object.keys(summary.kinds)).toEqual(['empty_phrase']);
    expect(JSON.stringify(summary)).not.toContain('team');
  });
});

describe('styleLintPass: one rewrite, never blocking', () => {
  const issuesOf = (version: { issues: number }) => Array.from({ length: version.issues }, () => ({ field: 'x', kind: 'empty_phrase', token: 't', context: 'c' }));

  it('does nothing when off', async () => {
    const rewrite = vi.fn();
    const result = await styleLintPass({ mode: 'off', current: { issues: 3 }, issuesOf, rewrite });
    expect(result).toEqual({ version: { issues: 3 }, report: null });
    expect(rewrite).not.toHaveBeenCalled();
  });

  it('measures in shadow and keeps the first version', async () => {
    const rewrite = vi.fn();
    const result = await styleLintPass({ mode: 'shadow', current: { issues: 2 }, issuesOf, rewrite });
    expect(result.version).toEqual({ issues: 2 });
    expect(result.report).toEqual({ mode: 'shadow', found: 2, kinds: { empty_phrase: 2 }, rewritten: false, after: null });
    expect(rewrite).not.toHaveBeenCalled();
  });

  it('writes nothing again when the first version is clean', async () => {
    const rewrite = vi.fn();
    const result = await styleLintPass({ mode: 'on', current: { issues: 0 }, issuesOf, rewrite });
    expect(result.report).toMatchObject({ found: 0, rewritten: false });
    expect(rewrite).not.toHaveBeenCalled();
  });

  it('asks once, with the points, and keeps a better second version', async () => {
    const rewrite = vi.fn(async (_issues: unknown[]) => ({ issues: 1 }));
    const result = await styleLintPass({ mode: 'on', current: { issues: 3 }, issuesOf, rewrite });
    expect(rewrite).toHaveBeenCalledTimes(1);
    expect(rewrite.mock.calls[0][0]).toHaveLength(3);
    expect(result.version).toEqual({ issues: 1 });
    expect(result.report).toMatchObject({ found: 3, after: 1, rewritten: true });
  });

  it.each([
    ['not better', async () => ({ issues: 3 })],
    ['worse', async () => ({ issues: 5 })],
    ['empty', async () => null],
    ['failing', async () => { throw new Error('boom'); }],
  ])('keeps the first version when the second is %s', async (_name, rewrite) => {
    const result = await styleLintPass({ mode: 'on', current: { issues: 3 }, issuesOf, rewrite });
    expect(result.version).toEqual({ issues: 3 });
    expect(result.report).toMatchObject({ found: 3, rewritten: false });
  });

  it('drops a better second version the fact gate refuses', async () => {
    const result = await styleLintPass({ mode: 'on', current: { issues: 3 }, issuesOf, rewrite: async () => ({ issues: 0 }), acceptable: () => false });
    expect(result.version).toEqual({ issues: 3 });
    expect(result.report?.rewritten).toBe(false);
  });

  it('never throws, even when the check itself breaks', async () => {
    const result = await styleLintPass({ mode: 'on', current: { issues: 1 }, issuesOf: () => { throw new Error('x'); }, rewrite: async () => ({ issues: 0 }) });
    expect(result).toEqual({ version: { issues: 1 }, report: null });
  });
});

describe('previousApplicationTexts', () => {
  const doc = (id: string, data: Record<string, unknown>, draft: Record<string, unknown> | undefined) => ({
    id, data: () => data,
    ref: { collection: () => ({ doc: () => ({ get: async () => ({ data: () => draft }) }) }) },
  });
  const dbOf = (docs: unknown[], fail = false) => ({
    collection: () => ({ where: () => ({ limit: () => ({ get: async () => { if (fail) throw new Error('down'); return { docs }; } }) }) }),
  });

  it('reads the letters and e-mails of the same candidate, not this order, not purged ones', async () => {
    const db = dbOf([
      doc('self', {}, { coverLetter: { text: 'this one' } }),
      doc('a', {}, { coverLetter: { text: 'Lettera A' }, applicationEmail: { body: 'Mail A' } }),
      doc('b', { retentionPurgedAt: 1 }, { coverLetter: { text: 'Lettera B' } }),
      doc('c', {}, undefined),
    ]);
    expect(await previousApplicationTexts({ db, order: { userId: 'u1' }, orderId: 'self' })).toEqual(['Lettera A', 'Mail A']);
  });

  it('is fail-open: an error or no user means no earlier texts', async () => {
    expect(await previousApplicationTexts({ db: dbOf([], true), order: { userId: 'u1' }, orderId: 'x' })).toEqual([]);
    expect(await previousApplicationTexts({ db: dbOf([]), order: {}, orderId: 'x' })).toEqual([]);
    expect(await previousApplicationTexts({ db: null, order: { userId: 'u1' }, orderId: 'x' })).toEqual([]);
  });
});
