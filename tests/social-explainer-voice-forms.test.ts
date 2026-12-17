// Ritrascrizione con parole a più forme (mostrata o parlata, anche fusa o spezzata), sigle, ritmo adattivo, Praat in locale.
// Nessuna rete, nessun modello.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error moduli .mjs senza tipi
import { alignSpoken, scriptWords, normToken } from '../scripts/social-video/lib/align.mjs';
// @ts-expect-error moduli .mjs senza tipi
import { matchForms, coverageWithForms } from '../scripts/social-video/lib/forms-match.mjs';
// @ts-expect-error moduli .mjs senza tipi
import { checkTranscription, LIMITS } from '../scripts/social-video/lib/qa.mjs';
// @ts-expect-error moduli .mjs senza tipi
import { toSpeech } from '../scripts/social-video/lib/speech-it.mjs';
// @ts-expect-error moduli .mjs senza tipi
import { similarityAlignedForms, similarityAligned, unitFormItems } from '../scripts/social-video/lib/tts-providers/supertonic/compare.mjs';
// @ts-expect-error moduli .mjs senza tipi
import { chooseWpm } from '../scripts/social-video/lib/tts-providers/supertonic/direction.mjs';
// @ts-expect-error moduli .mjs senza tipi
import { resolveConfig } from '../scripts/social-video/lib/tts-providers/supertonic/config.mjs';
// @ts-expect-error moduli .mjs senza tipi
import { ensurePraat, PraatError, praatCacheDir, PRAAT_MANIFEST } from '../scripts/social-video/lib/tts-providers/supertonic/praat.mjs';
// @ts-expect-error moduli .mjs senza tipi
import { verifyBrowser, verifyModelCache } from '../scripts/social-video/tools/verify-model-cache.mjs';
// @ts-expect-error moduli .mjs senza tipi
import { LEAD_SILENCE_SEC } from '../scripts/social-video/lib/audio.mjs';
// @ts-expect-error moduli .mjs senza tipi
import { TAIL_SEC } from '../scripts/social-video/lib/compose.mjs';

/** Come build-explainer: parole mostrate + mappa parlato → forme attese, poi il controllo sulla trascrizione. */
function forms(say: string) {
  const sp = toSpeech(say);
  const shown = scriptWords([{ say }]);
  const timed = sp.tokens.map((t: any, i: number) => ({ text: t.spoken, start: i * 0.3, end: i * 0.3 + 0.25 }));
  return alignSpoken(shown, [{ index: 0, tokens: sp.tokens }], timed, { duration: sp.tokens.length * 0.3 + 0.5 }).forms;
}
const asr = (...words: string[]) => words.map((text, i) => ({ text, start: i * 0.3, end: i * 0.3 + 0.2 }));
const cov = (say: string, heard: string[]) => {
  const r = checkTranscription(forms(say), asr(...heard));
  return r.coverage as number;
};

describe('ritrascrizione: la parola vale con la forma mostrata O con quella parlata', () => {
  const SAY = 'La visita con la LAMal e il SSN costa 64 franchi.';
  it('sigle e numeri letti in una delle due forme sono ritrovati', () => {
    expect(forms(SAY).length).toBe(11);
    expect(cov(SAY, ['La', 'visita', 'con', 'la', 'LAMal', 'e', 'il', 'SSN', 'costa', '64', 'franchi'])).toBe(1); // forma mostrata
    expect(cov(SAY, ['la', 'visita', 'con', 'la', 'la', 'mal', 'e', 'il', 'esse', 'esse', 'enne', 'costa', 'sessantaquattro', 'franchi'])).toBe(1); // forma parlata
    expect(cov(SAY, ['la', 'visita', 'con', 'la', 'lamal', 'e', 'il', 'ssn', 'costa', '64', 'franchi'])).toBe(1); // fusa
    expect(cov(SAY, ['la', 'visita', 'con', 'la', 'la', 'mal', 'e', 'il', 'ssn', 'costa', '64', 'franchi'])).toBe(1); // mista: «la mal» spezzata, SSN mostrata
    expect(cov(SAY, ['la', 'visita', 'con', 'la', 'LA', 'Mal', 'e', 'il', 'esseesseenne', 'costa', '64', 'franchi'])).toBe(1); // spezzata e fusa
  });
  it('«ASL» è una parola: asl; «dell’ASL» idem', () => {
    expect(cov('Chiedi alla ASL di Como.', ['chiedi', 'alla', 'ASL', 'di', 'Como'])).toBe(1);
    expect(cov('Chiedi alla ASL di Como.', ['chiedi', 'alla', 'asl', 'di', 'como'])).toBe(1);
    expect(cov('Scrivi all’ASL.', ['scrivi', 'all', 'asl'])).toBe(1);
  });
  it('un errore VERO di pronuncia su una parola normale abbassa ancora il punteggio', () => {
    const heard = ['la', 'visita', 'con', 'la', 'LAMal', 'e', 'il', 'SSN', 'costa', '64', 'franchi'];
    for (const [i, wrong] of [[1, 'pistata'], [8, 'tosse'], [10, 'francesi']] as const) {
      const bad = heard.slice(); bad[i] = wrong;
      expect(cov(SAY, bad)).toBeCloseTo(10 / 11, 5);
    }
  });
  it('un errore vero su una sigla (parole diverse da entrambe le forme) abbassa il punteggio', () => {
    expect(cov(SAY, ['la', 'visita', 'con', 'la', 'LAMal', 'e', 'il', 'esse', 'esse', 'emme', 'costa', '64', 'franchi'])).toBeCloseTo(10 / 11, 5);
    expect(cov(SAY, ['la', 'visita', 'con', 'la', 'lampada', 'e', 'il', 'SSN', 'costa', '64', 'franchi'])).toBeCloseTo(10 / 11, 5);
    expect(cov(SAY, ['la', 'visita', 'con', 'la', 'LAMal', 'e', 'il', 'esse', 'enne', 'costa', '64', 'franchi'])).toBeCloseTo(10 / 11, 5); // mezza sigla non basta
  });
  it('nessuna parola esclusa dal conteggio e soglia invariata (90%)', () => {
    expect(LIMITS.asrMinCoverage).toBe(0.9);
    const ok = checkTranscription(forms(SAY), asr('la', 'visita', 'con', 'la', 'LAMal', 'e', 'il', 'SSN', 'costa', '64', 'franchi'));
    expect(ok.ok).toBe(true);
    // una parola su undici (90,9%) passa, due (81,8%) no: la soglia è quella di sempre
    const one = checkTranscription(forms(SAY), asr('la', 'pistata', 'con', 'la', 'LAMal', 'e', 'il', 'SSN', 'costa', '64', 'franchi'));
    expect(one.ok).toBe(true);
    const bad = checkTranscription(forms(SAY), asr('la', 'pistata', 'con', 'la', 'LAMal', 'e', 'il', 'SSN', 'tosse', '64', 'franchi'));
    expect(bad.ok).toBe(false);
    expect(bad.detail).toMatch(/visita/);
    // il vecchio controllo (norme semplici) resta valido
    expect(checkTranscription(['ciao', 'mondo'], asr('ciao', 'mondo')).ok).toBe(true);
  });
  it('matchForms: ordine rispettato, parole saltate dalla trascrizione, parte di sigla ≠ sigla', () => {
    const items = [{ alts: [['ssn'], ['esse', 'esse', 'enne']] }, { alts: [['costa']] }];
    expect(matchForms(items, ['costa', 'ssn']).count).toBe(1); // ordine invertito: una sola
    expect(matchForms(items, ['x', 'ssn', 'y', 'costa']).count).toBe(2);
    expect(coverageWithForms([], [])).toBe(1);
  });
});

describe('scelta delle prese: stessa regola nel provider', () => {
  const say = 'Con la LAMal e il SSN paghi 64 franchi.';
  const sp = toSpeech(say);
  const items = unitFormItems(sp.tokens, sp.shownWords);
  it('la forma mostrata o parlata dà 1; un errore vero abbassa', () => {
    const sim = (heard: string) => similarityAlignedForms([items], heard)[0];
    expect(sim('con la LAMal e il SSN paghi 64 franchi')).toBe(1);
    expect(sim('con la la mal e il esse esse enne paghi sessantaquattro franchi')).toBe(1);
    expect(sim('con la lamal e il ssn paghi 64 franchi')).toBe(1);
    expect(sim('con la LAMal e il SSN paghi 64 franchi'.replace('paghi', 'tosse'))).toBeCloseTo(8 / 9, 5);
    expect(sim('con la LAMal e il esse esse emme paghi 64 franchi')).toBeCloseTo(8 / 9, 5);
    // il vecchio confronto sul solo testo parlato penalizzava la forma mostrata
    expect(similarityAligned([sp.spoken], 'con la LAMal e il SSN paghi 64 franchi')[0]).toBeLessThan(1);
  });
  it('più unità nella stessa trascrizione: ognuna prende le sue parole', () => {
    const a = toSpeech('Il SSN costa.'); const b = toSpeech('La ASL risponde.');
    const r = similarityAlignedForms([unitFormItems(a.tokens, a.shownWords), unitFormItems(b.tokens, b.shownWords)], 'il SSN costa la ASL risponde');
    expect(r).toEqual([1, 1]);
    const r2 = similarityAlignedForms([unitFormItems(a.tokens, a.shownWords), unitFormItems(b.tokens, b.shownWords)], 'il SSN costa la pasta risponde');
    expect(r2[0]).toBe(1); expect(r2[1]).toBeCloseTo(2 / 3, 5);
  });
});

describe('sigle: come si leggono', () => {
  // scelta per ciascuna sigla: parola (irpef, inps, tilo, asl) o lettere (esse esse enne, a vu esse, elle pi pi)
  const TABLE: Record<string, string> = {
    ASL: 'asl', // Azienda Sanitaria Locale: in italiano si dice come una parola
    SSN: 'esse esse enne', // Servizio sanitario nazionale: sempre sillabato
    IRPEF: 'irpef', INPS: 'inps', TILO: 'tilo', // parole
    AVS: 'a vu esse', LPP: 'elle pi pi', // sillabate
  };
  it.each(Object.entries(TABLE))('%s → «%s»', (sigla, spoken) => {
    expect(toSpeech(sigla).spoken).toBe(spoken);
    expect(toSpeech(`la ${sigla}.`).spoken).toBe(`la ${spoken}.`);
  });
  it('con l’elisione («dell’ASL», «all’INPS», «l’AVS»)', () => {
    expect(toSpeech('dell’ASL').spoken).toBe('dell’asl');
    expect(toSpeech('all\'INPS.').spoken).toBe('all\'inps.');
    expect(toSpeech('l\'AVS,').spoken).toBe('l\'a vu esse,');
    expect(toSpeech('dell\'Italia').spoken).toBe('dell\'Italia');
  });
  it('la mappa punta sempre alla parola mostrata', () => {
    const r = toSpeech('dell\'ASL e SSN');
    expect(r.shownWords).toEqual(['dell\'ASL', 'e', 'SSN']);
    expect(r.tokens.map((t: any) => t.shownIndex)).toEqual([0, 1, 2, 2, 2]);
  });
});

describe('ritmo: si adatta allo spazio', () => {
  const cfg = resolveConfig({});
  it('il più lento fra 163 e 172 parole/min che tiene il video sotto 58 s', () => {
    expect(cfg.targetWpm).toBeNull();
    expect(cfg.wpmRange).toEqual([163, 172]);
    // il campione scelto a orecchio è a 170,8: l'intervallo gli sta intorno e non scende sotto 163
    expect(cfg.wpmRange[0]).toBeLessThanOrEqual(170.8); expect(cfg.wpmRange[1]).toBeGreaterThanOrEqual(170.8);
    // poche parole: entrano anche a 163 → 163 (il più lento ammesso, mai di più senza motivo)
    expect(chooseWpm(120, cfg)).toMatchObject({ wpm: 163, auto: true, fits: true });
    // 143 parole (l'articolo): a 163 durano 52,6 s + overhead 1,75 = 54,4 s → 163
    expect(chooseWpm(143, cfg)).toMatchObject({ wpm: 163, fits: true });
    // 160 parole: a 163 durerebbero 58,9 + 1,75 → serve più veloce
    const c160 = chooseWpm(160, cfg);
    expect(c160.wpm).toBeGreaterThan(163); expect(c160.wpm).toBeLessThanOrEqual(172); expect(c160.fits).toBe(true);
    expect(c160.estVideoSec).toBeLessThanOrEqual(58);
    // oltre il tetto di 172: non entra, e lo dice
    const c200 = chooseWpm(200, cfg);
    expect(c200.wpm).toBe(172); expect(c200.fits).toBe(false);
  });
  it('un ritmo fisso lo disattiva (e deve stare nella finestra)', () => {
    const fixed = resolveConfig({ direction: { params: { targetWpm: 175, wpmWindow: [165, 185], wpmRange: [165, 180] } } });
    expect(chooseWpm(143, fixed)).toMatchObject({ wpm: 175, auto: false });
    expect(() => resolveConfig({ direction: { params: { targetWpm: 140 } } })).toThrow(/wpmWindow/);
    expect(() => resolveConfig({ direction: { params: { wpmRange: [100, 150] } } })).toThrow(/wpmRange/);
    expect(() => resolveConfig({ direction: { params: { maxVideoSec: 70 } } })).toThrow(/maxVideoSec/);
  });
  it('lo spazio che il kit aggiunge alla voce è coperto dall’overhead', () => {
    // video ≈ voce + attacco del kit + coda del kit + attacco e coda della voce: l'overhead non può essere più piccolo
    expect(cfg.videoOverheadSec).toBeGreaterThanOrEqual(LEAD_SILENCE_SEC + TAIL_SEC + cfg.leadSec - 0.01);
    expect(cfg.maxVideoSec).toBeLessThan(59); // durata massima del kit (config.checks.durationSec.max)
  });
});

describe('Praat: nessun fetch diretto a github.com in locale', () => {
  const spec = () => PRAAT_MANIFEST.platforms[process.platform === 'darwin' ? 'darwin' : 'linux-x64'];
  it('senza cache e fuori da GitHub Actions: errore con il comando gh e PRAAT_BIN, nessuna rete', async () => {
    const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'praat-local-'));
    try {
      const err: any = await ensurePraat({ cacheDir, env: {}, offline: false, cpuinfo: 'avx2 bmi2 fma' }).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(PraatError);
      expect(err.code).toBe('LOCAL_FETCH');
      expect(err.message).toContain(`gh release download v${PRAAT_MANIFEST.version} --repo praat/praat.github.io --pattern ${spec().archive}`);
      expect(err.message).toContain('PRAAT_BIN');
      expect(fs.existsSync(praatCacheDir({ cacheDir }))).toBe(false);
    } finally { fs.rmSync(cacheDir, { recursive: true, force: true }); }
  });
  it('in GitHub Actions il fetch con hash è ammesso (qui un fetch finto con dimensione sbagliata → SIZE)', async () => {
    const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'praat-ci-'));
    try {
      const err: any = await ensurePraat({ cacheDir, env: { GITHUB_ACTIONS: 'true' }, offline: false, cpuinfo: 'avx2 bmi2 fma', fetchImpl: async () => new Response(new Uint8Array(10)) }).catch((e: unknown) => e);
      expect(err.code).toBe('SIZE');
    } finally { fs.rmSync(cacheDir, { recursive: true, force: true }); }
  });
});

describe('verifica della cache: anche Praat', () => {
  it('modello completo ma Praat assente → non completa', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-praat-'));
    try {
      const r = await verifyModelCache({ dir, env: { SUPERTONIC_OFFLINE: '1' } });
      expect(r.ok).toBe(false);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
  it('Chrome: se manca l eseguibile o non risponde a --version la cache NON è completa (non si salva)', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-chrome-'));
    try {
      const ok = path.join(dir, 'chrome-ok'); fs.writeFileSync(ok, '#!/bin/sh\necho "HeadlessChrome 150.0.1"\n', { mode: 0o755 });
      const broken = path.join(dir, 'chrome-rotto'); fs.writeFileSync(broken, '#!/bin/sh\nexit 3\n', { mode: 0o755 });
      const other = path.join(dir, 'altro'); fs.writeFileSync(other, '#!/bin/sh\necho "pippo 1.0"\n', { mode: 0o755 });
      expect(verifyBrowser({ resolve: () => ok }).version).toMatch(/HeadlessChrome 150/);
      expect(() => verifyBrowser({ resolve: () => null })).toThrow(/non trovato/);
      expect(() => verifyBrowser({ resolve: () => broken })).toThrow(/non risponde a --version/);
      expect(() => verifyBrowser({ resolve: () => other })).toThrow(/non risponde a --version/);
      expect(() => verifyBrowser({ resolve: () => path.join(dir, 'non-esiste') })).toThrow(/non risponde a --version/);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
  it('Chrome: verifyModelCache controlla anche il browser (e si può escludere solo a mano, mai nel workflow)', () => {
    const source = fs.readFileSync(new URL('../scripts/social-video/tools/verify-model-cache.mjs', import.meta.url), 'utf8');
    expect(source).toContain('verifyBrowser');
    expect(source).toContain("'--version'");
  });
  it('PRAAT_BIN non sostituisce la verifica della cache', () => {
    const source = fs.readFileSync(new URL('../scripts/social-video/tools/verify-model-cache.mjs', import.meta.url), 'utf8');
    expect(source).toContain("PRAAT_BIN: ''");
    expect(source).toContain('ensurePraat');
  });
});

describe('ritrascrizione: «per cento» e il simbolo %', () => {
  const PCT = "Vale l'80 per cento del lordo e costa 3 franchi.";
  it("l'ASR che scrive «80%» vale «80 per cento»", () => {
    expect(cov(PCT, ['Vale', "l'80%", 'del', 'lordo', 'e', 'costa', '3', 'franchi'])).toBe(1);
  });
  it('senza il simbolo né le parole il conteggio scende (nessuna parola esclusa)', () => {
    const r = checkTranscription(forms(PCT), asr('Vale', "l'80", 'del', 'lordo', 'e', 'costa', '3', 'franchi'));
    expect(r.coverage as number).toBeLessThan(1);
    expect(r.detail).toMatch(/per/);
  });
});
