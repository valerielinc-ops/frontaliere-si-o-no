import { describe, expect, it } from 'vitest';

import {
  checkShowSay,
  extractFacts,
  parseItalianNumberWord,
  validateScriptFacts,
} from '../scripts/lib/social-explainer-facts.mjs';
import {
  displayJobTitle,
  speakable,
  speakableCompany,
  speakableJobTitle,
  speakLoneSeparators,
  speakPercentages,
  stripThousandsSeparators,
} from '../scripts/lib/social-explainer-speech.mjs';
import { toSpeech } from '../scripts/social-video/lib/speech-it.mjs';

const SOURCE = [
  'Dal 1 gennaio 2026 chi lavora in Ticino con permesso G paga il 25% di imposta alla fonte su 65.000 CHF.',
  "L'Ufficio federale delle assicurazioni sociali (UFAS) applica l'art. 9 della LAMal.",
  'Il termine scade il 31 marzo 2026 alle 17:30 e il premio va da 279,00 a 487,20 franchi.',
].join('\n');

const scene = (say: string, show: Record<string, unknown> = { title: 'x' }, type = 'hook') => ({ type, say, show });
const script = (...scenes: ReturnType<typeof scene>[]) => ({ scenes });

describe('Italian number words', () => {
  it.each([
    ['milleduecentocinquanta', 1250],
    ['ventitré', 23],
    ['ventimila', 20000],
    ['centottanta', 180],
    ['duecentotto', 208],
    ['duemilaventisei', 2026],
    ['ottantuno', 81],
    ['tre', 3],
    ['cento', 100],
  ])('%s = %i', (word, value) => {
    expect(parseItalianNumberWord(word)).toBe(value);
  });

  it.each(['casa', 'un', 'una', 'uno', 'premio'])('%s is not a number', (word) => {
    expect(parseItalianNumberWord(word)).toBeNull();
  });
});

describe('claim extraction', () => {
  it('reads grouped digits, decimals, percents, dates, times and article numbers', () => {
    const facts = extractFacts('Il 1° gennaio 2026 il 25% paga 1.250,50 CHF entro le 08:30, art. 9; 17/07/2023.');
    expect(facts.numbers.map((n: { key: string }) => n.key)).toEqual(expect.arrayContaining(['25', '1250.5']));
    expect(facts.numbers.find((n: { key: string }) => n.key === '25')?.percent).toBe(true);
    expect(facts.dates).toEqual(expect.arrayContaining([
      expect.objectContaining({ d: 1, m: 1, y: 2026 }),
      expect.objectContaining({ d: 17, m: 7, y: 2023 }),
    ]));
    expect(facts.times).toEqual(['08:30']);
    expect(facts.articles.map((a: { key: string }) => a.key)).toEqual(['9']);
  });

  it('treats «ottanta per cento» as 80 percent, not as 80 and 100', () => {
    const { numbers } = extractFacts('Ottanta per cento dei frontalieri.');
    expect(numbers).toEqual([expect.objectContaining({ key: '80', percent: true })]);
  });

  it('does not read the verb «sei» or the article «un» as numbers', () => {
    expect(extractFacts('Tu sei un frontaliere e sei felice.').numbers).toEqual([]);
    expect(extractFacts('Hai sei mesi di tempo.').numbers.map((n: { key: string }) => n.key)).toEqual(['6']);
  });
});

describe('validateScriptFacts: facts present in the source pass', () => {
  it('accepts every spelling of the same number, percent and date', () => {
    const result = validateScriptFacts(script(
      scene('Paghi il 25 per cento su sessantacinquemila franchi, dal primo gennaio 2026.', { title: '65.000 CHF' }),
      scene('Venticinque per cento.', { label: 'Imposta', value: 25, unit: '%' }, 'number'),
      scene('Entro il 31 marzo 2026, alle 17:30.', { day: 31, month: 'marzo', year: 2026 }, 'date'),
      scene('Premio da 279,00 a 487,20 franchi.', { label: 'Premio', value: 487.2, unit: 'CHF' }, 'number'),
    ), SOURCE);
    expect(result.errors).toEqual([]);
    expect(result.ok).toBe(true);
    expect(result.checked).toBeGreaterThan(5);
  });

  it('accepts law acronyms, article numbers and institution names of the source', () => {
    const result = validateScriptFacts(script(
      scene("Secondo l'art. 9 della LAMal decide l'Ufficio federale delle assicurazioni sociali.", { title: 'LAMal' }),
    ), SOURCE);
    expect(result.errors).toEqual([]);
  });

  it('allows structural rank numbers handed in explicitly', () => {
    const result = validateScriptFacts(
      script(scene('Al terzo posto.', { title: 'x', items: [{ rank: 3, title: 'y' }] })),
      'Dati.',
      { allowedNumbers: [1, 2, 3] },
    );
    expect(result.ok).toBe(true);
  });

  it('accepts a municipal employer followed by the hiring phrase', () => {
    const result = validateScriptFacts(script(scene('Comune di Chiasso cerca un educatore.')), 'Comune di Chiasso');
    expect(result.errors).toEqual([]);
  });

  it('keeps the existing four-word tail of a long institution name', () => {
    expect(extractFacts('Ufficio federale per la migrazione rilascia permessi.').entities)
      .toEqual([{ raw: 'Ufficio federale per la migrazione', key: 'ufficio federale per la migrazione' }]);
  });

  it.each(['un educatore', 'una cuoca', 'uno specialista', "un'educatrice", 'un’educatrice'])(
    'ends the institution name before the indefinite article in «%s»',
    (role) => {
      expect(extractFacts(`Comune di Chiasso ${role}`).entities)
        .toEqual([{ raw: 'Comune di Chiasso', key: 'comune di chiasso' }]);
    },
  );
});

describe('validateScriptFacts: anything the source does not say is rejected', () => {
  const run = (say: string, show: Record<string, unknown> = { title: 'x' }) => validateScriptFacts(script(scene(say, show)), SOURCE);

  it('rejects an invented number, in say and in show', () => {
    expect(run('Sono 70000 franchi.').unsupported).toEqual([expect.objectContaining({ type: 'numero', claim: '70000' })]);
    const inShow = validateScriptFacts(script(scene('Ecco il dato.', { label: 'x', value: 1250, unit: 'CHF' }, 'number')), SOURCE);
    expect(inShow.ok).toBe(false);
    expect(inShow.unsupported[0].where).toContain('show.value');
  });

  it('rejects a percentage the source does not state', () => {
    expect(run('Il 30 per cento.').unsupported).toEqual([expect.objectContaining({ type: 'percentuale' })]);
  });

  it('rejects a wrong date, time and article of law', () => {
    expect(run('Dal 2 febbraio 2026.').unsupported).toEqual([expect.objectContaining({ type: 'data' })]);
    expect(run('Entro le 09:15.').unsupported).toEqual([expect.objectContaining({ type: 'orario' })]);
    expect(run("Lo dice l'art. 12.").unsupported).toEqual([expect.objectContaining({ type: 'articolo di legge' })]);
  });

  it('rejects an acronym or an institution the source never names', () => {
    expect(run("Chiedi all'INPS.").unsupported).toEqual([expect.objectContaining({ type: 'sigla', claim: 'INPS' })]);
    expect(run("Scrivi all'Ufficio delle migrazioni.").unsupported).toEqual([expect.objectContaining({ type: 'ente' })]);
  });

  it('rejects an invented employer followed by the hiring phrase', () => {
    const result = run('Ufficio delle tasse di Lugano cerca un educatore.');
    expect(result.errors).toEqual([expect.stringMatching(/ente «Ufficio delle tasse di Lugano» .* non compare nella fonte/u)]);
  });

  it('rejects an invented number written in words', () => {
    expect(run('Sono settantamila franchi.').ok).toBe(false);
  });

  it('names where the error is, so the model can fix it', () => {
    const result = validateScriptFacts(script(scene('ok.', { title: 'x' }), scene('Sono 77 giorni.', { title: 'y' }, 'steps')), SOURCE);
    expect(result.errors[0]).toMatch(/scena 2 \(steps\)/);
    expect(result.errors[0]).toMatch(/non compare nella fonte/);
  });
});

describe('speech helpers', () => {
  it('cleans job titles for the voice', () => {
    expect(speakableJobTitle('Operaio/a di manutenzione al 100% – Mendrisio')).toBe('Operaio di manutenzione al 100 per cento');
    expect(speakableJobTitle('Specialista Payroll (m/f/d) 40%')).toBe('Specialista Payroll 40 per cento');
    expect(speakableJobTitle('Fachspezialist Finanz- und Rechnungswesen (m/w/d) 80-100%')).toBe("Fachspezialist Finanz und Rechnungswesen dall'80 al 100 per cento");
  });

  it('gives a voice to a separator standing alone near the start of a title', () => {
    // too early to be a cut («Autista»): the kit refused the video because «-» is shown and never pronounced
    expect(speakableJobTitle('Autista - Magazziniere')).toBe('Autista, Magazziniere');
    expect(speakableJobTitle('Cuoco – Pizzaiolo')).toBe('Cuoco, Pizzaiolo');
    expect(speakLoneSeparators('dalle 8 - 12, sportello | cassa')).toBe('dalle 8 a 12, sportello, cassa');
    expect(speakLoneSeparators('il permesso, – quello G – vale')).toBe('il permesso, quello G, vale');
    // a hyphen inside a word is not a separator
    expect(speakLoneSeparators('Finanz- und Rechnungswesen, back-office')).toBe('Finanz- und Rechnungswesen, back-office');
    for (const title of ['Autista - Magazziniere', 'Cuoco | Pizzaiolo']) {
      const { shownWords, tokens } = toSpeech(`Quinto: ${speakableJobTitle(title)}.`);
      expect(shownWords.map((_, i) => tokens.some((t) => t.shownIndex === i))).not.toContain(false);
    }
  });

  it('never ends a cut title on a dangling word', () => {
    const spoken = speakableJobTitle("Concorso generale 2026 Aiuto cucina presso l'Ufficio della refezione e della distribuzione");
    expect(spoken).not.toMatch(/\b(e|di|della|presso)$/i);
    expect(spoken.length).toBeLessThanOrEqual(72);
    expect(displayJobTitle(`${spoken} ${spoken}`, { maxChars: 40 })).toMatch(/…$/);
  });

  it('drops legal forms and notes from an employer name', () => {
    expect(speakableCompany('Aziende Industriali di Lugano (AIL) SA')).toBe('Aziende Industriali di Lugano');
  });

  it('speaks percentages and strips thousands separators', () => {
    expect(speakPercentages('Il 25%')).toBe('Il 25 per cento');
    expect(stripThousandsSeparators("1.250 e 12 500 e 1'250")).toBe('1250 e 12500 e 1250');
    expect(speakable('Dal 1.250 al 12 500 CHF, il 25% & più')).toBe('Dal 1250 al 12500 CHF, il 25 per cento e più');
    // an employer or a place written with a dash: the kit refuses a shown word without a voice
    const say = speakable('Terzo: infermiere, da Clinica Esempio - Sede Nord, a Lugano – Paradiso.');
    expect(say).toBe('Terzo: infermiere, da Clinica Esempio, Sede Nord, a Lugano, Paradiso.');
    const { shownWords, tokens } = toSpeech(say);
    expect(new Set(tokens.map((token: { shownIndex: number }) => token.shownIndex)).size).toBe(shownWords.length);
  });
});

describe('«mila» and what the screen shows against what the voice says', () => {
  it('reads «64 mila» and «sessantaquattro mila» as 64000', () => {
    const keys = (text: string) => extractFacts(text).numbers.map((n: { key: string }) => Number(n.key));
    expect(keys('Si arriva fino a 64 mila franchi.')).toContain(64000);
    expect(keys('Si arriva fino a sessantaquattro mila franchi.')).toContain(64000);
  });

  const scene = (say: string, show: object, type = 'number') => ({ scenes: [{ type, say, show }] });

  it('rejects a «0» on screen, in either direction of «meno di un minuto»', () => {
    expect(checkShowSay(scene('Attesa: meno di un minuto.', { label: 'Attesa', value: 0, unit: 'min' })).join(' ')).toMatch(/mostra «0»/);
    expect(checkShowSay(scene('Attesa: meno di un minuto.', { label: 'Attesa', value: 5, unit: 'min' })).join(' ')).toMatch(/lo schermo non lo dice/);
    expect(checkShowSay(scene('Attesa: 5 minuti.', { label: 'Attesa', value: 5, unit: 'min', note: '< 1 min' })).join(' ')).toMatch(/la voce no/);
    expect(checkShowSay(scene('Attesa: meno di un minuto.', { label: 'Attesa', value: 5, unit: 'min', note: 'Alle 07:00: meno di un minuto' })).join(' ')).not.toMatch(/non lo dice/);
  });

  it('every number drawn is also spoken; «un minuto» is a spoken 1', () => {
    expect(checkShowSay(scene('Si aspettano 5 minuti.', { label: 'Attesa', value: 7, unit: 'min' })).join(' ')).toMatch(/non dice 7/);
    expect(checkShowSay(scene('Si aspetta un minuto.', { label: 'Attesa', value: 1, unit: 'min' }))).toEqual([]);
    expect(checkShowSay(scene('Si aspettano 5 minuti.', { label: 'Attesa', value: 5, unit: 'min' }))).toEqual([]);
  });
});
