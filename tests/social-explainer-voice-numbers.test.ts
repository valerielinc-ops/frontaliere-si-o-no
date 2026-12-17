// Numeri detti: lettura equivalente di tutte le grafie e controllo bloccante separato dal 90%. Nessuna rete, nessun modello.
// @ts-nocheck
import { describe, expect, it } from 'vitest';
import { alignSpoken, scriptWords } from '../scripts/social-video/lib/align.mjs';
import { matchNumbers, numberMentions } from '../scripts/social-video/lib/numbers.mjs';
import { checkSpokenNumbers, checkTranscription } from '../scripts/social-video/lib/qa.mjs';
import { toSpeech } from '../scripts/social-video/lib/speech-it.mjs';

const vals = (text: string, heard = false) => numberMentions(text.split(' '), { heard }).map((m: any) => m.values[0]);

describe('grafie equivalenti dello stesso numero', () => {
  it('64 mila = 64.000 = 64000 = sessantaquattromila = sessantaquattro mila', () => {
    for (const w of ['64 mila', '64.000', '64000', "64'000", 'sessantaquattromila', 'sessantaquattro mila', '64mila']) expect(vals(w, true)).toEqual(['64000']);
  });
  it('decimali: 1,1 = 1.1 = uno virgola uno; le percentuali valgono il numero', () => {
    for (const w of ['1,1', '1.1', 'uno virgola uno', "l'1,1%", '1,1%']) expect(vals(w, true)).toEqual(['1.1']);
    expect(vals("l'80%")).toEqual(['80']);
    expect(vals("l'80 per cento")).toEqual(['80']);
  });
  it('orari: 18 = 18:00 = diciotto; 18:30 resta distinto da 18', () => {
    for (const w of ['18', '18:00', 'diciotto', '18.00']) expect(vals(w, true)).toEqual(['18']);
    expect(vals('18:30')).toEqual(['18:30']);
    expect(numberMentions(['18.30'], { heard: true })[0].values).toContain('18:30');
  });
  it('numeri a parole composti e grandi', () => {
    expect(vals('ventitré')).toEqual(['23']);
    expect(vals('ventuno trentotto duecento seicentomila')).toEqual(['21', '38', '200', '600000']);
    expect(vals('due milioni')).toEqual(['2000000']);
    expect(vals('1,5 milioni')).toEqual(['1500000']);
    expect(vals('3.200 franchi')).toEqual(['3200']);
  });
  it('un valore diverso NON è lo stesso numero', () => {
    expect(vals('64 mila')).not.toEqual(vals('34 mila'));
    expect(vals('64.000')).not.toEqual(vals('64'));
    expect(vals('1,1')).not.toEqual(vals('1,2'));
  });
  it('articoli, verbi, ordinali, date e sigle non sono quantità', () => {
    expect(vals('Se sei un nuovo frontaliere, una volta uno')).toEqual([]);
    expect(vals('quinto 5° 16/12 M5 per cento')).toEqual([]);
  });
});

describe('abbinamento ai tempi del copione', () => {
  const E = (text: string, start: number) => ({ ...numberMentions([text])[0], start });
  // «64 mila» a 4.8 s e a 12.9 s; la trascrizione ne ha uno solo, a 12.7 s
  const H = (text: string, start: number) => ({ ...numberMentions([text], { heard: true })[0], start });
  it('lo stesso valore detto altrove non copre un numero mancante', () => {
    const exp = [E('64000', 4.8), E('64000', 12.9)];
    const heard = [H('64.000', 12.7)];
    expect(matchNumbers(exp, heard).filter((i: number) => i >= 0)).toHaveLength(1);
    expect(matchNumbers(exp, heard)[0]).toBe(-1);
  });
});

/** Parole del copione con tempi, come le restituisce l'allineamento. */
function words(say: string) {
  return say.split(/\s+/u).map((text, i) => ({ text, start: i * 0.5, end: i * 0.5 + 0.4 }));
}
const tr = (...ws: string[]) => ws.map((text, i) => ({ text, start: i * 0.5, end: i * 0.5 + 0.4 }));
const SAY = 'Arriva fino a 64 mila franchi e il 3 per cento in 2 anni.';

describe('controllo bloccante dei numeri detti', () => {
  it('passa con qualunque grafia dello stesso valore', async () => {
    const r = await checkSpokenNumbers({ words: words(SAY), transcript: tr('Arriva', 'fino', 'a', '64.000', 'franchi', 'e', 'il', '3%', 'in', 'due', 'anni.') });
    expect(r.ok).toBe(true);
  });
  it('fallisce con una cifra cambiata e dice atteso e sentito', async () => {
    const r = await checkSpokenNumbers({ words: words(SAY), transcript: tr('Arriva', 'fino', 'a', '34.000', 'franchi', 'e', 'il', '3%', 'in', 'due', 'anni.') });
    expect(r.ok).toBe(false);
    expect(r.detail).toMatch(/atteso 64000/);
    expect(r.detail).toMatch(/sentito 34000/);
  });
  it('fallisce se il numero manca, senza numero sentito', async () => {
    const r = await checkSpokenNumbers({ words: words(SAY), transcript: tr('Arriva', 'fino', 'a', 'franchi', 'e', 'il', '3%', 'in', 'due', 'anni.') });
    expect(r.ok).toBe(false);
    expect(r.detail).toMatch(/atteso 64000.*sentito nessun numero/);
  });
  it('è separato dal 90%: le altre parole giuste non salvano un numero sbagliato', async () => {
    const heard = tr('Arriva', 'fino', 'a', '34', 'mila', 'franchi', 'e', 'il', '3%', 'in', 'due', 'anni.');
    const items = scriptWords([{ say: SAY }]).map((w: any) => ({ alts: [[w.norm]], shown: w.text }));
    expect(checkTranscription(items, heard).coverage).toBeGreaterThan(0.8);
    expect((await checkSpokenNumbers({ words: words(SAY), transcript: heard })).ok).toBe(false);
  });
  it('ritrascrive la frase isolata UNA volta e, se ora il numero c è, passa', async () => {
    let calls = 0;
    const r = await checkSpokenNumbers({
      words: words(SAY), transcript: tr('Arriva', 'fino', 'a', 'sosto', 'franchi', 'e', 'il', '3%', 'in', 'due', 'anni.'),
      retranscribe: async () => { calls++; return tr('Arriva', 'fino', 'a', '64.000', 'franchi', 'e', 'il', '3%', 'in', 'due', 'anni.'); },
    });
    expect(r.ok).toBe(true);
    expect(calls).toBe(1);
    expect(r.detail).toMatch(/seconda trascrizione/);
  });
  it('se la ritrascrizione conferma l errore, il video si ferma (e non si ritrascrive di nuovo)', async () => {
    let calls = 0;
    const r = await checkSpokenNumbers({
      words: words(SAY), transcript: tr('Arriva', 'fino', 'a', '34.000', 'franchi', 'e', 'il', '3%', 'in', 'due', 'anni.'),
      retranscribe: async () => { calls++; return tr('Arriva', 'fino', 'a', '34.000', 'franchi', 'e', 'il', '3%', 'in', 'due', 'anni.'); },
    });
    expect(r.ok).toBe(false);
    expect(calls).toBe(1);
    expect(r.detail).toMatch(/sentito 34000/);
  });
  it('non ritrascrive quando tutto è già ritrovato', async () => {
    let calls = 0;
    await checkSpokenNumbers({ words: words(SAY), transcript: tr('Arriva', 'fino', 'a', '64.000', 'franchi', 'e', 'il', '3%', 'in', 'due', 'anni.'), retranscribe: async () => { calls++; return []; } });
    expect(calls).toBe(0);
  });
  it('copione senza numeri: nessun controllo da fare', async () => {
    expect((await checkSpokenNumbers({ words: words('Nessuna cifra qui.'), transcript: tr('Nessuna', 'cifra', 'qui.') })).ok).toBe(true);
  });
});

describe('il 90% conta un numero come una parola, in qualunque grafia', () => {
  function forms(say: string) {
    const sp = toSpeech(say);
    const shown = scriptWords([{ say }]);
    const timed = sp.tokens.map((t: any, i: number) => ({ text: t.spoken, start: i * 0.3, end: i * 0.3 + 0.25 }));
    return alignSpoken(shown, [{ index: 0, tokens: sp.tokens }], timed, { duration: sp.tokens.length * 0.3 + 0.5 }).forms;
  }
  const S = 'Paga fino a 64 mila franchi ogni anno.';
  const cov = (...h: string[]) => checkTranscription(forms(S), tr(...h)).coverage as number;
  it('«64.000» ritrovato vale «64 mila» (due parole, nessuna esclusa)', () => {
    expect(cov('Paga', 'fino', 'a', '64.000', 'franchi', 'ogni', 'anno.')).toBe(1);
    expect(cov('Paga', 'fino', 'a', 'sessantaquattromila', 'franchi', 'ogni', 'anno.')).toBe(1);
    expect(cov('Paga', 'fino', 'a', '64', 'mila', 'franchi', 'ogni', 'anno.')).toBe(1);
  });
  it('un numero diverso abbassa il punteggio di due parole', () => {
    expect(cov('Paga', 'fino', 'a', '34.000', 'franchi', 'ogni', 'anno.')).toBeCloseTo(6 / 8, 5);
  });
});
