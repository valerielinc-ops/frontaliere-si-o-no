// @ts-nocheck — test portati dal modulo voce (node:test → vitest); moduli .mjs senza tipi.
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { toSpeech, numberToWords, spokenWordCount } from '../scripts/social-video/lib/speech-it.mjs';

const say = (t, o) => toSpeech(t, o).spoken;

test('numeri cardinali: elisioni, accenti, centinaia, migliaia, milioni', () => {
  const cases = { 0: 'zero', 1: 'uno', 13: 'tredici', 21: 'ventuno', 28: 'ventotto', 33: 'trentatré', 80: 'ottanta', 101: 'centouno', 123: 'centoventitré', 180: 'centottanta', 487: 'quattrocentottantasette', 1000: 'mille', 1100: 'millecento', 1250: 'milleduecentocinquanta', 2023: 'duemilaventitré', 21000: 'ventunomila', 41834: 'quarantunomilaottocentotrentaquattro', 64000: 'sessantaquattromila', 100000: 'centomila', 1250000: 'un milione duecentocinquantamila', 2000000: 'due milioni' };
  for (const [n, w] of Object.entries(cases)) assert.equal(numberToWords(Number(n)), w, String(n));
  assert.throws(() => numberToWords(-1), RangeError);
  assert.throws(() => numberToWords(1.5), RangeError);
});

test('separatori delle migliaia: apostrofo svizzero, punto italiano, apostrofo tipografico', () => {
  assert.equal(say("41'834 franchi"), 'quarantunomilaottocentotrentaquattro franchi');
  assert.equal(say('41’834'), 'quarantunomilaottocentotrentaquattro');
  assert.equal(say('1.250 franchi'), 'milleduecentocinquanta franchi');
  assert.equal(say('2.500.000'), 'due milioni cinquecentomila');
});

test('«64 mila»: il numero si legge, «mila» resta una parola a sé; la mappa punta alle parole mostrate', () => {
  const r = toSpeech('Fino a 64 mila franchi l’anno.');
  assert.equal(r.spoken, 'Fino a sessantaquattro mila franchi l’anno.');
  assert.deepEqual(r.shownWords, ['Fino', 'a', '64', 'mila', 'franchi', 'l’anno.']);
  assert.deepEqual(r.tokens.map((t) => t.shownIndex), [0, 1, 2, 3, 4, 5]);
});

test('decimali: virgola e cifre dopo la virgola', () => {
  assert.equal(say('5,3'), 'cinque virgola tre');
  assert.equal(say('487,20'), 'quattrocentottantasette virgola venti');
  assert.equal(say('0,5'), 'zero virgola cinque');
  assert.equal(say('3,125'), 'tre virgola uno due cinque');
  assert.equal(say('5.3'), 'cinque virgola tre');
});

test('percentuali, anche con elisione e punteggiatura', () => {
  assert.equal(say('80%'), 'ottanta per cento');
  assert.equal(say("l'80% dell'imposta"), "l'ottanta per cento dell'imposta");
  assert.equal(say('(5,3%),'), '(cinque virgola tre per cento),');
  const r = toSpeech("l'80%");
  assert.deepEqual(r.tokens.map((t) => t.shownIndex), [0, 0, 0]);
});

test('date: giorno, mese, anno; il primo del mese è «primo»', () => {
  assert.equal(say('il 17 luglio 2023'), 'il diciassette luglio duemilaventitré');
  assert.equal(say('Dal 1 maggio 2024.'), 'Dal primo maggio duemilaventiquattro.');
  assert.equal(say('31 dicembre'), 'trentuno dicembre');
  assert.equal(say('17 persone'), 'diciassette persone'); // non è una data
});

test('orari', () => {
  assert.equal(say('alle 16:00'), 'alle sedici');
  assert.equal(say('alle 16:30'), 'alle sedici e trenta');
  assert.equal(say('7:05'), 'sette e cinque');
  assert.equal(say('tra le 16-18'), 'tra le sedici diciotto');
});

test('franchi: CHF prima o dopo la cifra, € → euro', () => {
  assert.equal(say('5000 CHF'), 'cinquemila franchi');
  assert.equal(say("CHF 5'000 al mese"), 'cinquemila franchi al mese');
  assert.equal(say('12 €'), 'dodici euro');
  const r = toSpeech('CHF 5000.');
  assert.deepEqual(r.tokens, [{ spoken: 'cinquemila', shownIndex: 1 }, { spoken: 'franchi.', shownIndex: 0 }]);
});

test('sigle: sillabate con la regola generale o col lessico, a parola quando è una parola', () => {
  assert.equal(say('AVS e LPP'), 'a vu esse e elle pi pi');
  assert.equal(say('la LAMal'), 'la la mal');
  assert.equal(say('IRPEF'), 'irpef');
  assert.equal(say('UFAS'), 'ufas');
  assert.equal(say('SEM, SEFRI'), 'sem, esse e effe erre i'); // SEFRI non è nel lessico: sillabata
  assert.equal(say('AVS/LPP'), 'a vu esse, elle pi pi');
  assert.equal(say('permesso G'), 'permesso gi');
  assert.equal(say('permesso B'), 'permesso bi');
  assert.equal(say('A Lugano'), 'A Lugàno'); // «A» da solo non è una sigla
});

test('luoghi e nomi difficili: accento tonico esplicito, composti con trattino', () => {
  assert.equal(say('Chiasso-Brogeda'), 'Chiàsso Brògeda');
  assert.equal(say('Gaggiolo, Stabio e Losone'), 'Gaggiòlo, Stàbio e Losòne');
  assert.equal(say('Compliance Officer'), 'complàiens òffiser');
  assert.deepEqual(toSpeech('Chiasso-Brogeda').tokens.map((t) => t.shownIndex), [0, 0]);
});

test('lessico personalizzato e override', () => {
  assert.equal(say('Stabio', { lexicon: { Stabio: 'Stabbio' } }), 'Stabbio');
  assert.equal(say('XYZ', { acronymSeparator: ', ' }), 'ics, ipsilon, zeta');
});

test('punteggiatura attaccata resta sulla parola giusta', () => {
  assert.equal(say('«Dal 17 luglio»:'), '«Dal diciassette luglio»:');
  assert.equal(say('Quanto? 5,3!'), 'Quanto? cinque virgola tre!');
});

test('la mappa copre ogni parola mostrata e non salta indici', () => {
  const t = "Dal 17 luglio 2023, l'80% di 41'834 CHF (AVS/LPP) a Chiasso-Brogeda alle 16:30.";
  const r = toSpeech(t);
  const seen = new Set(r.tokens.map((x) => x.shownIndex));
  for (let i = 0; i < r.shownWords.length; i++) assert.ok(seen.has(i), `parola mostrata ${i} «${r.shownWords[i]}» senza parlato`);
  assert.equal(r.spoken, r.tokens.map((x) => x.spoken).join(' '));
  assert.ok(r.tokens.every((x, i) => i === 0 || x.shownIndex >= r.tokens[i - 1].shownIndex - 1));
});

test('spokenWordCount ignora la punteggiatura isolata', () => {
  assert.equal(spokenWordCount('uno, due ... tre !'), 3);
});

test('testo vuoto: nessun token', () => {
  assert.deepEqual(toSpeech('   '), { spoken: '', shownWords: [], tokens: [] });
});
