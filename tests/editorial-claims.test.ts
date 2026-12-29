import { describe, expect, it } from 'vitest';
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-expect-error — plain .mjs module, no type declarations.
import {
  HEALTH_TAX_SUMMARY,
  assertNoEditorialClaims,
  findEditorialClaims,
  repairEditorialClaims,
  repairHealthTaxSentence,
  splitClaimSegments,
  stripPromptTitleLabels,
} from '../packages/articles/engine/shared/editorialClaims.mjs';

const classes = (text: string, locale: string) =>
  findEditorialClaims(text, { locale }).map((claim: { class: string }) => claim.class);

describe('regime fiscale: nessuna imposizione esclusiva generalizzata', () => {
  it.each([
    ['it', "L'imposta alla fonte è trattenuta solo in Svizzera, mai in entrambi i paesi."],
    ['it', 'Questo accordo garantisce che i frontalieri siano tassati solo in Svizzera.'],
    ['en', 'Withholding tax is deducted only in Switzerland, never in both countries.'],
    ['de', 'Die Quellensteuer wird nur in der Schweiz einbehalten.'],
    ['fr', "L'impôt à la source est retenu uniquement en Suisse."],
  ])('%s: %s', (locale, sentence) => {
    expect(classes(sentence, locale)).toContain('regime-fiscale');
    const { value } = repairEditorialClaims(sentence, { locale });
    expect(classes(value, locale)).toEqual([]);
    expect(value).not.toMatch(/entrambi|both|beiden|deux pays/);
  });

  it.each([
    ['it', 'I vecchi frontalieri restano tassati solo in Svizzera.'],
    ['it', 'Con il permesso B sei tassato solo in Svizzera.'],
    ['it', 'I contributi AVS sono trattenuti solo in Svizzera.'],
    ['en', 'Old cross-border workers remain taxed only in Switzerland.'],
    ['de', 'Alte Grenzgänger werden weiterhin nur in der Schweiz besteuert.'],
    ['fr', 'Les anciens frontaliers restent imposés uniquement en Suisse.'],
  ])('%s: resta valida «%s»', (locale, sentence) => {
    expect(classes(sentence, locale)).toEqual([]);
  });

  it('«non paga tasse in Italia» senza distinzione viene sostituita', () => {
    const sentence = 'Il frontaliere non dovrà pagare le imposte in Italia sulla sua retribuzione.';
    expect(classes(sentence, 'it')).toContain('regime-fiscale');
    expect(repairEditorialClaims(sentence, { locale: 'it' }).value).toContain("credito d'imposta");
  });

  it('la franchigia sotto soglia non e\' un errore', () => {
    expect(classes('Fino a 10.000 euro il reddito non è tassato in Italia.', 'it')).toEqual([]);
  });
});

describe('vecchi frontalieri: niente 7.500 euro e niente 2033 sul regime', () => {
  it.each([
    ['it', "I vecchi frontalieri hanno un'esenzione di €7'500 fino al 2033."],
    ['en', 'Old cross-border workers have a €7,500 exemption until 2033.'],
    ['de', 'Alte Grenzgänger haben einen Freibetrag von 7.500 Euro bis 2033.'],
    ['fr', "Les anciens frontaliers ont une exonération de 7 500 euros jusqu'en 2033."],
  ])('%s', (locale, sentence) => {
    expect(classes(sentence, locale)).toContain('regime-vecchi-frontalieri');
    const { value } = repairEditorialClaims(sentence, { locale });
    expect(value).not.toMatch(/7[.,'’\s]?500|2033/);
    expect(classes(value, locale)).toEqual([]);
  });

  it('i ristorni fino al 2033 e le cifre fuori tema restano', () => {
    expect(classes('Il Ticino versa i ristorni ai Comuni fino al 2033.', 'it')).toEqual([]);
    expect(classes('Lo stipendio è di 7.500 CHF al mese.', 'it')).toEqual([]);
  });

  it('non tocca gli esempi di calcolo: restano segnalati', () => {
    const sentence = "In Italia, il reddito di €40.000 meno l'esenzione di €7.500 = €32.500 imponibile.";
    expect(repairEditorialClaims(sentence, { locale: 'it' }).changes).toEqual([]);
    expect(classes(sentence, 'it')).toContain('regime-vecchi-frontalieri');
  });
});

describe('segmentazione', () => {
  it('join ricostruisce il testo identico, FAQ comprese', () => {
    const faq = '[{"q":"Dove pago?","a":"In Svizzera."},{"q":"Altro?","a":"art. 9 resta. Sì | no\\n- voce"}]';
    expect(splitClaimSegments(faq).join('')).toBe(faq);
  });

  it('un articolo pulito non cambia', () => {
    const clean = 'Il permesso G dura cinque anni con un contratto superiore a un anno.';
    expect(repairEditorialClaims(clean, { locale: 'it' })).toEqual({ value: clean, changes: [] });
  });
});

describe('stringhe di prompt', () => {
  it('toglie l\'avviso sulla data senza toccare la frase prima', () => {
    const text = 'Ratificato con la Legge 83. Il riferimento corretto è il 2024, non il 2026. Per chi vive qui cambia poco.';
    expect(repairEditorialClaims(text, { locale: 'it' }).value).toBe('Ratificato con la Legge 83. Per chi vive qui cambia poco.');
  });

  it('toglie l\'elenco negativo di parole chiave, in quattro lingue', () => {
    const cases: [string, string][] = [
      ['it', 'La fonte non parla di permesso G, AVS, LPP, LAMal, ristorni o INPS.'],
      ['en', 'The communication provides no information on G permit, AVS, LPP, LAMal or INPS.'],
      ['de', 'Die Quelle enthält keine Angaben zu AVS, LPP, LAMal und Quellensteuer.'],
      ['fr', 'La source ne mentionne pas AVS, LPP, LAMal ni impôt à la source.'],
    ];
    for (const [locale, sentence] of cases) {
      expect(repairEditorialClaims(sentence, { locale }).value).toBe('');
    }
  });

  it('lascia stare una frase vera con le stesse sigle', () => {
    const sentence = 'La riduzione non riguarda AVS, LPP e LAMal, che restano invariate.';
    expect(repairEditorialClaims(sentence, { locale: 'it' }).changes).toEqual([]);
  });

  it('il nome «accordo fiscale 2026» non sopravvive', () => {
    const { value } = repairEditorialClaims('Il nuovo accordo fiscale 2026 potrebbe influenzare la pensione.', { locale: 'it' });
    expect(value).toBe('Il Nuovo Accordo Frontalieri potrebbe influenzare la pensione.');
  });

  it('toglie le etichette del prompt tradotte', () => {
    expect(repairEditorialClaims("Fine.\n\nTITRE DE L'ARTICLE : Un titre\n\n## Suite", { locale: 'fr', title: 'Un titre' }).value).toBe('Fine.\n\n## Suite');
    expect(repairEditorialClaims('Il TITOLO non cambia: resta.', { locale: 'it' }).changes).toEqual([]);
  });
});

describe('permesso G', () => {
  it.each([
    ['it', 'Il permesso G è valido per un massimo di due anni e può essere rinnovato.', 'cinque anni'],
    ['en', 'The G permit is valid for one year and can be renewed.', 'five years'],
    ['de', 'Die G-Bewilligung ist zwei Jahre gültig.', 'fünf Jahre'],
    ['fr', 'Le permis G est valable un an et peut être renouvelé.', 'cinq ans'],
  ])('%s: durata', (locale, sentence, expected) => {
    expect(repairEditorialClaims(sentence, { locale }).value).toContain(expected);
  });

  it('il costo non verificato si toglie, non si sostituisce', () => {
    expect(repairEditorialClaims('Il costo del permesso G è di CHF 300.', { locale: 'it' }).value).toBe('');
  });

  it('il requisito dei 20 km esce dal permesso', () => {
    const { value } = repairEditorialClaims('Il Permesso G è riservato ai frontalieri che risiedono entro 20 km dal confine.', { locale: 'it' });
    expect(value).toContain('non richiede la residenza in una zona di frontiera');
  });

  it('il termine di richiesta segue la Sezione della popolazione', () => {
    const { value } = repairEditorialClaims('Presenta la domanda di permesso G entro 30 giorni dalla data di inizio del lavoro.', { locale: 'it' });
    expect(value).toContain("prima di iniziare l'attività");
  });

  it.each([
    ['it', 'Il permesso G va richiesto entro 14 giorni dall’inizio dell’attività.', 'Permesso G in Ticino: i termini', 'Nel Canton Zurigo il permesso G va richiesto entro 14 giorni dall’inizio dell’attività.'],
    ['en', 'The G permit must be requested within 14 days of the start of work.', 'G permit in Ticino: deadlines', 'In the Canton of Zurich the G permit must be requested within 14 days of the start of work.'],
    ['de', 'Die G-Bewilligung muss innerhalb von 14 Tagen nach Arbeitsbeginn beantragt werden.', 'G-Bewilligung im Tessin: Fristen', 'Im Kanton Zürich muss die G-Bewilligung innerhalb von 14 Tagen nach Arbeitsbeginn beantragt werden.'],
    ['fr', 'Le permis G doit être demandé dans les 14 jours suivant le début de l’activité.', 'Permis G au Tessin : délais', 'Dans le canton de Zurich, le permis G doit être demandé dans les 14 jours suivant le début de l’activité.'],
  ])('%s: l’ufficio del Ticino si nomina solo in un articolo ticinese', (locale, sentence, title, elsewhere) => {
    const ticino = repairEditorialClaims(sentence, { locale, title }).value;
    expect(ticino).toMatch(/Ticino|Tessin/);
    expect(repairEditorialClaims(ticino, { locale, title }).value).toBe(ticino);
    expect(repairEditorialClaims(sentence, { locale }).value).not.toMatch(/Ticino|Tessin/);
    expect(repairEditorialClaims(elsewhere, { locale, ticino: true }).value).not.toMatch(/Ticino|Tessin/);
  });

  it('un accenno al Ticino nel corpo o due cantoni lasciano la frase neutra', () => {
    const frase = 'Il permesso G va richiesto entro 14 giorni dall’inizio dell’attività.';
    const neutra = /autorità cantonale della migrazione/;
    const title = 'Permesso G: le regole 2026';
    for (const corpo of [
      `Molti frontalieri lavorano in Ticino, ma a Basilea le regole cambiano. ${frase}`,
      'A differenza del Ticino, a Basilea il permesso G va richiesto entro 14 giorni dall’inizio dell’attività.',
    ]) {
      const { value } = repairEditorialClaims(corpo, { title });
      expect(value).toMatch(neutra);
      expect(value).not.toContain('In Ticino la richiesta');
    }
    expect(repairEditorialClaims(frase, { title: 'Permesso G in Ticino e nei Grigioni' }).value).toMatch(neutra);
    expect(repairEditorialClaims(frase, { title, ticino: true }).value).toContain('In Ticino la richiesta');
  });

  it('lascia stare apprendisti, patente e affermazioni corrette', () => {
    for (const sentence of [
      'La mozione chiede di estendere la validità del permesso G a 36 mesi per gli apprendisti.',
      'Il permesso G vale cinque anni con un contratto superiore a un anno.',
      'Sconti per chi ha il permesso G: il pacchetto annuale costa CHF 1.450.',
    ]) {
      expect(repairEditorialClaims(sentence, { locale: 'it' }).changes).toEqual([]);
    }
  });
});

describe('tassa salute', () => {
  it.each([
    ['it', 'La tassa sulla salute è stata fissata a 200 CHF all\'anno.'],
    ['it', 'La tassa sulla salute prevede un contributo del 7,5% del reddito lordo.'],
    ['it', 'La tassa sulla salute prevede un contributo del 6,1% del reddito netto.'],
    ['it', 'La tassa sulla salute prevede un contributo del 2,9% del reddito netto.'],
    ['it', 'La tassa sulla salute è stata introdotta con la Legge di Bilancio 2019.'],
    ['it', 'La tassa sulla salute è pari al 100% del salario netto.'],
    ['en', 'The health tax amounts to 1,000 euros a year.'],
    ['en', 'The health tax is 100% of net salary.'],
    ['de', 'Die Gesundheitssteuer beträgt 5 % des Bruttolohns.'],
    ['de', 'Die Gesundheitssteuer beträgt 100 % des Nettolohns.'],
    ['fr', 'La taxe santé est de 500 francs par mois.'],
    ['fr', 'La taxe santé est de 100 % du salaire net.'],
  ])('%s: %s', (locale, sentence) => {
    expect(classes(sentence, locale)).toContain('tassa-salute');
    expect(repairEditorialClaims(sentence, { locale }).value).toBe('');
  });

  it('il testo di legge, i sondaggi e i ristorni restano', () => {
    for (const sentence of [
      'La tassa sulla salute va dal 3% al 6% del salario netto, da 30 a 200 euro per mese lavorato.',
      "L'87,8% degli intervistati considera penalizzante la tassa sulla salute.",
      'Per la tassa sulla salute il Ticino ha sospeso 50.221.177 CHF di ristorni.',
      'La LAMal non è una tassa sulla salute: la franchigia va da CHF 300 a CHF 2.500.',
    ]) {
      expect(classes(sentence, 'it')).toEqual([]);
    }
  });

  it('ogni totale annuo si controlla con il proprio anno, non con un altro della frase', () => {
    for (const [locale, sentence] of [
      ['it', "Nel 2026 la tassa salute è 1.800 euro l'anno; dal 2027 è 360 euro l'anno."],
      ['it', "La tassa salute è 1.800 euro l'anno nel 2026 e 360 euro l'anno dal 2027."],
      ['en', 'In 2026 the health tax is 1,800 euros a year; from 2027 it is 360 euros a year.'],
      ['de', '2026 beträgt die Gesundheitssteuer 1.800 Euro pro Jahr, ab 2027 sind es 360 Euro pro Jahr.'],
      ['fr', 'En 2026, la taxe santé est de 1 800 euros par an ; dès 2027, elle est de 360 euros par an.'],
    ] as const) {
      expect(repairHealthTaxSentence(sentence, locale), sentence).toBe('');
    }
    for (const [locale, sentence] of [
      ['it', "Approvata il 29 dicembre 2026, la tassa salute costa almeno 360 euro l'anno dal 2027."],
      ['it', "Fino al 2026 la tassa salute è una percentuale; dal 2027 va da 360 euro all'anno a 1.800 euro all'anno."],
      ['fr', 'Fixée en 2026, la taxe santé est, dès 2027, de 360 euros par an au minimum.'],
    ] as const) {
      expect(repairHealthTaxSentence(sentence, locale), sentence).toBeNull();
    }
  });

  it('dal 2027 il totale annuo resta se sta fra 360 e 1.800 euro e la frase dice l’anno', () => {
    for (const [locale, sentence] of [
      ['it', "Dal 2027 la tassa sulla salute va da 360 euro all'anno a 1.800 euro all'anno."],
      ['en', 'From 2027 the health tax is at most 1,800 euros a year.'],
      ['de', 'Ab 2027 beträgt die Gesundheitssteuer höchstens 1.800 Euro pro Jahr.'],
      ['fr', 'Dès 2027, la taxe santé est au maximum de 1 800 euros par an.'],
      ['it', "Nel 2028 la tassa salute è 360 EUR l'anno."],
      ['de', 'Im Jahr 2030 beträgt die Gesundheitssteuer 600 Euro pro Jahr.'],
    ] as const) {
      expect(classes(sentence, locale), sentence).toEqual([]);
    }
    expect(classes("Dal 2027 la tassa sulla salute costa 2.400 euro all'anno.", 'it')).toEqual(['tassa-salute']);
    expect(classes("Nel 2028 la tassa sulla salute costa 2.400 euro all'anno.", 'it')).toEqual(['tassa-salute']);
    expect(classes("Nel 2026 la tassa sulla salute costa 1.800 euro all'anno.", 'it')).toEqual(['tassa-salute']);
    expect(classes("La tassa sulla salute costa 1.800 euro all'anno.", 'it')).toEqual(['tassa-salute']);
    const valid = "Nel 2028 la tassa salute è 360 EUR l'anno.";
    expect(repairEditorialClaims(valid, { locale: 'it' })).toEqual({ value: valid, changes: [] });
  });

  it('la sintesi dice le due regole e supera il proprio filtro', () => {
    for (const [locale, summary] of Object.entries(HEALTH_TAX_SUMMARY)) {
      expect(summary).toMatch(/2027.*30.*150.*2026.*3.*6/);
      expect(summary.length, locale).toBeLessThanOrEqual(155);
      expect(classes(summary, locale), locale).toEqual([]);
    }
  });

  it('accetta aliquote intermedie dal 3% al 6% solo sul salario netto', () => {
    const italian = 'La tassa sanitaria è del 5,5% del salario netto.';
    expect(repairHealthTaxSentence(italian, 'it')).toBeNull();

    for (const [locale, sentence] of [
      ['it', italian],
      ['en', 'The health contribution is 5.5% of net salary.'],
      ['de', 'Die Gesundheitsabgabe beträgt 5,5 % des Nettolohns.'],
      ['fr', 'La contribution santé est de 5,5 % du salaire net.'],
    ]) {
      expect(classes(sentence, locale)).toEqual([]);
    }
  });
});

describe('gate di pubblicazione', () => {
  it('rigetta su qualunque lingua e campo', () => {
    expect(() => assertNoEditorialClaims({
      it: { title: 'Titolo', body1: 'Testo corretto.' },
      en: { body1: 'Withholding tax is deducted only in Switzerland.' },
    })).toThrow(/en\/body1/);
  });

  it('passa su un articolo pulito', () => {
    expect(() => assertNoEditorialClaims({ it: { title: 'Titolo', body1: 'Testo corretto.' } })).not.toThrow();
  });
});

describe('rilievi di review', () => {
  it('riscrive «senza doppia imposizione» anche dentro la frase', () => {
    const { value } = repairEditorialClaims('I nuovi frontalieri sono tassati solo in Svizzera senza doppia imposizione.', { locale: 'it' });
    expect(value).not.toContain('senza doppia imposizione');
    expect(value).toContain("credito d'imposta");
  });

  it('il soggetto nuovo frontaliere vince sul confronto con i vecchi', () => {
    const sentence = 'I nuovi frontalieri sono tassati solo in Svizzera, mentre i vecchi frontalieri seguono un altro regime.';
    expect(findEditorialClaims(sentence, { locale: 'it' })).not.toEqual([]);
    const { value } = repairEditorialClaims(sentence, { locale: 'it' });
    expect(value).not.toBe(sentence);
    expect(value).toContain('mentre i vecchi frontalieri seguono un altro regime');
  });

  it('la clausola vera sui vecchi resta', () => {
    const { value } = repairEditorialClaims('I nuovi frontalieri sono tassati solo in Svizzera, mentre i vecchi restano tassati solo in Svizzera.', { locale: 'it' });
    expect(value).toContain('mentre i vecchi restano tassati solo in Svizzera');
  });

  it('un importo mensile fuori da 30-200 euro si toglie', () => {
    expect(repairEditorialClaims('La tassa sulla salute è di 500 euro al mese.', { locale: 'it' }).value).toBe('');
    expect(classes('La tassa sulla salute arriva a 200 euro al mese.', 'it')).toEqual([]);
  });

  it('il gate legge anche array e oggetti annidati', () => {
    expect(() => assertNoEditorialClaims({ it: { faq: [{ answer: 'La tassa sulla salute è 500 CHF.' }] } })).toThrow(/tassa-salute/);
  });

  it('conserva il newline dopo un marker titolo inline a fine riga', () => {
    expect(stripPromptTitleLabels('Intro TITOLO ARTICOLO:\nDopo').value).toBe('Intro\nDopo');
  });

  it('rileva marker titolo con spazi Unicode prima dei due punti', () => {
    for (const space of ['\u00a0', '\u202f']) {
      const text = `Intro TITRE ARTICLE${space}: titre`;
      expect(findEditorialClaims(text, { locale: 'fr' })).toContainEqual({
        class: 'stringa-prompt',
        sentence: `TITRE ARTICLE${space}:`,
      });
      expect(stripPromptTitleLabels(text).value).toBe('Intro titre');
    }
    expect(stripPromptTitleLabels('\u00a0TITRE ARTICLE\u202f:\nDopo').value).toBe('Dopo');
  });

  it('rifiuta aliquote sul lordo anche quando il nome della base precede l’aggettivo', () => {
    expect(repairHealthTaxSentence('La tassa sulla salute è del 5% del salario lordo.', 'it')).toBe('');
    expect(repairHealthTaxSentence('La taxe santé est de 5 % du salaire brut.', 'fr')).toBe('');
  });

  it('rifiuta un intervallo se uno dei due estremi è fuori da 3-6%', () => {
    expect(repairHealthTaxSentence('La tassa sulla salute è dal 2–6% del salario netto.', 'it')).toBe('');
    expect(repairHealthTaxSentence('La tassa sulla salute è dal 2%–6% del salario netto.', 'it')).toBe('');
    expect(repairHealthTaxSentence('La taxe santé varie de 2–6 % du salaire net.', 'fr')).toBe('');
    expect(repairHealthTaxSentence('The health tax is 2 to 6% of net salary.', 'en')).toBe('');
    expect(repairHealthTaxSentence('La tassa sulla salute è dal 3–6% del salario netto.', 'it')).toBeNull();
    expect(repairHealthTaxSentence('The health tax is 3% to 6% of net salary.', 'en')).toBeNull();
  });
});
