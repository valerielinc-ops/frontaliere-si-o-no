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

// ───────────── andata e ritorno con le parole che emettiamo noi (speech-it.mjs) ─────────────
import { numberToWords } from '../scripts/social-video/lib/speech-it.mjs';

const read = (tokens: string[]) => numberMentions(tokens, { heard: true, ambiguous: true });
/** una sola quantità, col valore atteso (le parole «uno» e «sei» sono ipotesi deboli: valgono solo per ritrovare un numero atteso) */
function expectReads(tokens: string[], value: string, label: string) {
  const m = read(tokens);
  const strong = m.filter((x: any) => !x.weak);
  const weak = m.filter((x: any) => x.weak);
  const got = [...strong, ...weak].map((x: any) => x.values[0]);
  if (!(got.length === 1 && got[0] === value)) throw new Error(`${label}: «${tokens.join(' ')}» letto ${JSON.stringify(m.map((x: any) => x.values))}, atteso ${value}`);
}
/** unito, spezzato come Whisper (dopo la scala e dopo «cento», mai dentro «centottanta»/«centotto») */
function variants(words: string) {
  const joined = words.split(' ');
  const split = words.replace(/(mila|mille|milioni|milione)(?=[a-z])/gu, '$1 ').replace(/cento(?=[^t\s])/gu, 'cento ').split(' ').filter(Boolean);
  return [joined, split];
}

describe('andata e ritorno: il valore letto dalle parole di speech-it è l\'originale', () => {
  it('ogni intero 0–9999, unito e spezzato', () => {
    for (let n = 0; n <= 9999; n++) for (const t of variants(numberToWords(n))) expectReads(t, String(n), `intero ${n}`);
  });
  it('migliaia, decine e centinaia di migliaia, milioni', () => {
    const seen = new Set<number>();
    const add = (n: number) => { if (n >= 0 && n < 1e9) seen.add(n); };
    for (let k = 1; k <= 999; k++) { add(k * 1000); add(k * 1000 + 500); add(k * 100000); add(k * 1000000); }
    for (let k = 10; k <= 99; k++) { add(k * 10000); add(k * 10000 + 123); }
    for (let x = 12345, i = 0; i < 3000; i++) { x = (x * 1103515245 + 12345) % 2147483648; add(x % 1000000000); }
    for (const n of [10000, 11000, 18000, 21000, 100000, 108000, 180000, 181000, 999999, 1000000, 1000001, 1080000, 1180000, 2000000, 12000000, 108000000, 180000000, 999999999]) add(n);
    for (const n of seen) for (const t of variants(numberToWords(n))) expectReads(t, String(n), `intero ${n}`);
  });
  it('elisioni italiane: centotto, centottanta, ventuno, ventotto, trentatré con e senza accento, mille, duemila', () => {
    const table: [string, string][] = [['centotto', '108'], ['centottanta', '180'], ['centottantuno', '181'], ['centuno', '101'], ['centouno', '101'], ['ventuno', '21'], ['ventotto', '28'], ['trentatré', '33'], ['trentatre', '33'], ['trentotto', '38'], ['quarantuno', '41'], ['novantotto', '98'], ['ottantuno', '81'], ['mille', '1000'], ['duemila', '2000'], ['milleduecento', '1200'], ['centomila', '100000'], ['duecentottantamila', '280000'], ['ventitré', '23'], ['ventitre', '23']];
    for (const [w, v] of table) expectReads([w], v, 'elisione');
  });
  it('gli esempi del revisore', () => {
    expect(numberMentions(['centottanta'], { heard: true }).map((x: any) => x.values)).toEqual([['180']]);
    expect(numberMentions(['uno', 'virgola', 'cinque', 'milioni'], { heard: true }).map((x: any) => x.values)).toEqual([['1500000']]);
  });
  it('grammatica: combinazioni che non sono un numero non si inventano', () => {
    for (const bad of ['duemille', 'trequattro', 'ventidieci', 'milamila']) expect(numberMentions([bad], { heard: true })).toEqual([]);
    expect(numberMentions(['tre', 'quattro'], { heard: true }).map((x: any) => x.values[0])).toEqual(['3', '4']);
  });
  it('decimali a 1–2 cifre, anche con parte intera grande', () => {
    for (const int of [0, 1, 2, 5, 9, 10, 17, 20, 64, 100, 108, 250, 1234]) {
      for (let f = 0; f <= 99; f++) {
        for (const frac of [String(f), String(f).padStart(2, '0')]) {
          if (frac.length > 2) continue;
          const text = `${int},${frac}`;
          const expected = String(Number(`${int}.${frac}`));
          expectReads(toSpeech(text).spoken.split(' '), expected, `decimale ${text}`);
        }
      }
    }
  });
  it('decimali con scala: «1,5 milioni», «2,3 miliardi», «0,5 milioni»', () => {
    const cases: [string, string][] = [['1,5 milioni', '1500000'], ['2,3 miliardi', '2300000000'], ['0,5 milioni', '500000'], ['3,25 milioni', '3250000'], ['1,1 miliardi', '1100000000'], ['12,5 milioni', '12500000']];
    for (const [text, v] of cases) {
      expectReads(toSpeech(text).spoken.split(' '), v, `scala ${text}`);
      expectReads(text.split(' '), v, `scala scritta ${text}`);
    }
    expectReads('uno virgola cinque milioni'.split(' '), '1500000', 'parole');
  });
  it('percentuali: il valore è quello senza «per cento»', () => {
    for (const n of [0, 1, 3, 8, 12, 18, 21, 28, 33, 80, 100, 108, 180]) expectReads(toSpeech(`${n}%`).spoken.split(' '), String(n), `percentuale ${n}`);
    for (const t of ['1,1%', '2,5%', '0,05%', '12,75%']) expectReads(toSpeech(t).spoken.split(' '), String(Number(t.replace(',', '.').replace('%', ''))), `percentuale ${t}`);
  });
  it('orari: «18:00» = diciotto, «18:30» = «diciotto e trenta»', () => {
    for (let h = 0; h <= 24; h++) {
      expectReads(toSpeech(`${h}:00`).spoken.split(' '), String(h), `ora ${h}:00`);
      for (let m = 1; m <= 59; m++) {
        const mm = String(m).padStart(2, '0');
        const heard = read(toSpeech(`${h}:${mm}`).spoken.split(' '));
        if (!heard.some((x: any) => x.values.includes(`${h}:${mm}`))) throw new Error(`ora ${h}:${mm}: letto ${JSON.stringify(heard.map((x: any) => x.values))}`);
      }
    }
  });
  it('lo stesso valore scritto con cifre: unito, con separatori, decimale', () => {
    for (const n of [0, 7, 64, 999, 1000, 12345, 64000, 999999]) {
      const dotted = String(n).replace(/\B(?=(\d{3})+(?!\d))/gu, '.');
      for (const w of [String(n), dotted]) expectReads([w], String(n), 'cifre');
    }
  });
});

describe('grafie reali di Whisper: decimale spezzato ed elisione senza apostrofo', () => {
  const at = (text: string) => text.split(' ').map((w, i) => ({ text: w, start: i * 0.5, end: i * 0.5 + 0.4 }));
  const run = (say: string, heard: string) => checkSpokenNumbers({ words: at(say), transcript: at(heard) } as any);

  it('«L 1, 1%» e «L1, 1%» sono «l\'1,1%»; «L80%» è «l\'80%»', async () => {
    const say = "poi vale l'1,1% dell'oro";
    for (const heard of ["poi vale L 1, 1% dell'oro", "poi vale L1, 1% dell'oro", "poi vale l'1, 1% dell'oro", "poi vale 1, 1 per cento dell'oro"]) {
      expect((await run(say, heard)).ok, heard).toBe(true);
    }
    expect((await run("vale l'80% della liquidazione", 'vale L80% della liquidazione')).ok).toBe(true);
    expect((await run('costa 1,5 milioni di franchi', 'costa 1, 5 milioni di franchi')).ok).toBe(true);
    expect((await run('sono 64.000 persone', 'sono 64, 000 persone')).ok).toBe(true);
  });

  it('un decimale spezzato DIVERSO fallisce ancora', async () => {
    const r = await run("poi vale l'1,1% dell'oro", "poi vale L 1, 8% dell'oro");
    expect(r.ok).toBe(false);
    expect(r.detail).toContain('atteso 1.1');
    expect((await run("poi vale l'1,1% dell'oro", "poi vale L 1% dell'oro")).ok).toBe(false);
  });

  it('un elenco («5, 10») resta due numeri, e nel copione non nasce nessun decimale', async () => {
    expect((await run('aspetti 5, 10 minuti', 'aspetti 5, 10 minuti')).ok).toBe(true);
    expect(numberMentions('aspetti 5, 10 minuti'.split(' '), { heard: true }).map((m: any) => m.values[0])).toEqual(['5', '10']);
    expect(numberMentions(['1,', '1%']).map((m: any) => m.values[0])).toEqual(['1', '1']);
    expect(numberMentions(['L80', 'M5'])).toEqual([]);
  });
});

describe('«comma» di legge sentito come virgola: «articolo 1, comma 175» → «articolo 1,175»', () => {
  const at = (text: string) => text.split(' ').map((w, i) => ({ text: w, start: i * 0.5, end: i * 0.5 + 0.4 }));
  const run = (say: string, heard: string) => checkSpokenNumbers({ words: at(say), transcript: at(heard) } as any);
  const say = "Vale per i redditi richiamati dall'articolo 1, comma 175, della legge 147/2013.";

  it('«1,175» ritrova entrambi i numeri; con «comma» sentito come parola resta come prima', async () => {
    for (const heard of ["Vale per i redditi richiamati dall'articolo 1,175, della legge 147/2013.", "Vale per i redditi richiamati dall'articolo 1,175 della legge 147/2013.", "Vale per i redditi richiamati dall'articolo 1, 175, della legge 147/2013.",
      "Vale per i redditi richiamati dall'articolo 1 comma 175, della legge 147/2013.", "Vale per i redditi richiamati dall'articolo uno comma centosettantacinque, della legge 147/2013."]) {
      const r = await run(say, heard);
      expect(r.ok, `${heard} → ${r.detail}`).toBe(true);
    }
    expect((await run('Vedi art. 1, comma 175 della legge.', 'Vedi art. 1,175 della legge.')).ok).toBe(true);
    expect((await run('Vedi articolo 1 comma 175 della legge.', 'Vedi articolo 1,175 della legge.')).ok).toBe(true);
  });

  it('il «comma» sentito come virgola non fa passare un numero diverso', async () => {
    const r = await run(say, "Vale per i redditi richiamati dall'articolo 1,176, della legge 147/2013.");
    expect(r.ok).toBe(false);
    expect((await run(say, "Vale per i redditi richiamati dall'articolo 2,175, della legge 147/2013.")).ok).toBe(false);
  });

  it('un decimale vero «1,1%» sentito «1,175» NON è ritrovato', async () => {
    expect((await run("poi vale l'1,1% dell'oro", "poi vale l'1,175% dell'oro")).ok).toBe(false);
    expect((await run("poi vale l'1,1% dell'oro", 'poi vale 1,175 dell\'oro')).ok).toBe(false);
  });

  it('«1» e «175» lontani, senza «comma», sentiti «1,175»: non valgono', async () => {
    const r = await run('Il 1 gennaio arrivano 175 domande.', 'Il 1,175 gennaio arrivano domande.');
    expect(r.ok).toBe(false);
    const r2 = await run('Il 1 gennaio arrivano 175 domande.', 'Il 1,175 domande.');
    expect(r2.ok).toBe(false);
    // numeri adiacenti ma senza «comma»: «1, 175» nel copione è un elenco, non un riferimento di legge
    expect((await run('Servono 1, 175 euro.', 'Servono 1,175 euro.')).ok).toBe(false);
  });

  it('numberMentions: coppia solo nel copione e solo con «comma» in mezzo', () => {
    const exp = numberMentions(['articolo', '1,', 'comma', '175,', 'della']);
    expect(exp.map((m: any) => m.comma?.role)).toEqual(['first', 'second']);
    expect(numberMentions(['il', '1', 'e', '175']).map((m: any) => m.comma)).toEqual([undefined, undefined]);
    const heard = numberMentions(['articolo', '1,175'], { heard: true });
    // il decimale resta com'è e nessun numero in più compare nell'elenco: la coppia sta sul sentito
    expect(heard.map((m: any) => m.values)).toEqual([['1.175', '1175']]);
    expect((heard[0] as any).commaPair).toEqual({ first: ['1'], second: ['175'] });
    expect(vals('1,1', true)).toEqual(['1.1']);
  });
});

describe('«sei» e «uno»: numero atteso dal copione, mai inventato dalle parole', () => {
  const run = (say: string, ...heard: string[]) => checkSpokenNumbers({ words: words(say), transcript: tr(...heard) });
  it('1) il copione ha 6 o 1 e la trascrizione dice «sei»/«uno»: ritrovato in quella posizione', async () => {
    expect((await run('Aspetti 6 minuti.', 'Aspetti', 'sei', 'minuti.')).ok).toBe(true);
    expect((await run('Parte alle 6 di sera.', 'Parte', 'alle', 'sei', 'di', 'sera.')).ok).toBe(true);
    expect((await run('Resta 1 posto.', 'Resta', 'un', 'posto.')).ok).toBe(true);
    expect((await run('Resta 1 posto.', 'Resta', 'uno', 'posto.')).ok).toBe(true);
    expect((await run('Sale dell\'1,6 per cento.', 'Sale', "dell'uno", 'virgola', 'sei', 'per', 'cento.')).ok).toBe(true);
    expect((await run('Sale dell\'1,6 per cento.', 'Sale', "dell'1,6%.")).ok).toBe(true);
  });
  it('2) la trascrizione dice un ALTRO numero: fallisce, con atteso e sentito', async () => {
    const a = await run('Aspetti 6 minuti.', 'Aspetti', 'sette', 'minuti.');
    expect(a.ok).toBe(false);
    expect(a.detail).toMatch(/atteso 6.*sentito 7/);
    const b = await run('Resta 1 posto.', 'Resta', 'due', 'posti.');
    expect(b.ok).toBe(false);
    expect(b.detail).toMatch(/atteso 1.*sentito 2/);
    const c = await run('Sale dell\'1,6 per cento.', 'Sale', "dell'uno", 'virgola', 'sette', 'per', 'cento.');
    expect(c.ok).toBe(false);
    expect(c.detail).toMatch(/atteso 1\.6.*sentito 1\.7/);
  });
  it('3) il numero manca del tutto, o «sei» sta lontano da dove il copione lo dice: fallisce', async () => {
    const gone = await run('Aspetti 6 minuti.', 'Aspetti', 'minuti.');
    expect(gone.ok).toBe(false);
    expect(gone.detail).toMatch(/atteso 6.*sentito nessun numero/);
    // «sei» c'è, ma 9 secondi dopo il punto in cui il copione dice 6: non vale
    const far = await checkSpokenNumbers({ words: [{ text: 'Aspetti', start: 0, end: 0.4 }, { text: '6', start: 0.5, end: 0.9 }, { text: 'minuti.', start: 1, end: 1.4 }], transcript: [{ text: 'Aspetti', start: 0, end: 0.4 }, { text: 'minuti.', start: 1, end: 1.4 }, { text: 'sei', start: 10, end: 10.3 }] });
    expect(far.ok).toBe(false);
  });
  it('4) «sei un frontaliere», «uno dei valichi», «una volta» non creano numeri attesi dal nulla', async () => {
    for (const say of ['Se sei un nuovo frontaliere dichiara il reddito.', 'Uno dei valichi è chiuso.', 'Una volta al mese, un lavoro.', 'Sei pronto? Sei in Svizzera.']) {
      expect(numberMentions(say.split(' '))).toEqual([]);
      // anche se la trascrizione non li ha sentiti, nessun numero è atteso: il controllo non ha nulla da fallire
      const r = await checkSpokenNumbers({ words: words(say), transcript: tr('altro') });
      expect(r.ok).toBe(true);
      expect(r.expected).toBe(0);
    }
  });
  it('nella trascrizione «sei» e «un» non diventano numeri veri (solo ipotesi per ritrovare un atteso)', () => {
    expect(numberMentions(['se', 'sei', 'un', 'frontaliere'], { heard: true })).toEqual([]);
    expect(numberMentions(['se', 'sei', 'un', 'frontaliere'], { heard: true, ambiguous: true }).every((m: any) => m.weak)).toBe(true);
  });
});
