import fs from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { decideLocalizeOnlySkip } from '../scripts/lib/localize-only-skip.mjs';
import { _resetRetranslationBaselines, recordRetranslationBaseline } from '../scripts/lib/crawler-retranslation-baseline.mjs';

const KEY = 'azienda-di-prova';
const LONG_IT = 'Cerchiamo una persona per il reparto di prova. '.repeat(6);
const LONG_EN = 'We are looking for a person for the sample department. '.repeat(6);
const LONG_DE = 'Wir suchen eine Person fuer die Probeabteilung. '.repeat(6);
const LONG_FR = 'Nous cherchons une personne pour le service de test. '.repeat(6);

function completeJob(id: string, overrides: object = {}) {
  return {
    id,
    url: `https://esempio.invalid/lavoro/${id}`,
    companyKey: KEY,
    sourceLang: 'it',
    title: `Addetto di prova ${id}`,
    description: LONG_IT,
    titleByLocale: { it: `Addetto di prova ${id}`, en: `Sample clerk ${id}`, de: `Probe-Sachbearbeiter ${id}`, fr: `Employe de test ${id}` },
    descriptionByLocale: { it: LONG_IT, en: LONG_EN, de: LONG_DE, fr: LONG_FR },
    slugByLocale: { it: `addetto-${id}`, en: `clerk-${id}`, de: `sachbearbeiter-${id}`, fr: `employe-${id}` },
    ...overrides,
  };
}

const noDiff = { newJobs: [], updatedJobs: [], removedJobs: [], unchangedJobs: [], unchangedCount: 0 };
const skipEnv = { SKIP_AI_TRANSLATION: '1' } as NodeJS.ProcessEnv;

beforeEach(() => _resetRetranslationBaselines());
afterEach(() => _resetRetranslationBaselines());

describe('salto del passo localize-only', () => {
  it('salta quando nessun annuncio e\' nuovo, cambiato o da ritradurre (baseline uguale, mappe complete)', async () => {
    const jobs = [completeJob('a1'), completeJob('a2')];
    recordRetranslationBaseline(KEY, jobs);
    const result = await decideLocalizeOnlySkip({ jobs, diff: noDiff, companyKey: KEY, env: skipEnv });
    expect(result.skip).toBe(true);
    expect(result.reason).toMatch(/2 annunci invariati/);
  });

  it('un annuncio nuovo fa girare il passo', async () => {
    const jobs = [completeJob('a1')];
    recordRetranslationBaseline(KEY, jobs);
    const result = await decideLocalizeOnlySkip({ jobs, diff: { ...noDiff, newJobs: [jobs[0]] }, companyKey: KEY, env: skipEnv });
    expect(result).toEqual({ skip: false, reason: '1 annunci nuovi' });
  });

  it('un annuncio cambiato nel diff fa girare il passo', async () => {
    const jobs = [completeJob('a1')];
    recordRetranslationBaseline(KEY, jobs);
    const result = await decideLocalizeOnlySkip({ jobs, diff: { ...noDiff, updatedJobs: [jobs[0]] }, companyKey: KEY, env: skipEnv });
    expect(result.skip).toBe(false);
    expect(result.reason).toMatch(/cambiati/);
  });

  it('il testo sorgente cambiato rispetto alla baseline fa girare il passo anche se il diff non lo vede', async () => {
    const before = [completeJob('a1')];
    recordRetranslationBaseline(KEY, before);
    const now = [completeJob('a1', { description: `${LONG_IT} Con una riga in piu' sulle mansioni.` })];
    const result = await decideLocalizeOnlySkip({ jobs: now, diff: noDiff, companyKey: KEY, env: skipEnv });
    expect(result.skip).toBe(false);
    expect(result.reason).toMatch(/da ritradurre/);
  });

  it('un annuncio gia\' marcato needsRetranslation fa girare il passo', async () => {
    const jobs = [completeJob('a1'), completeJob('a2', { needsRetranslation: true })];
    recordRetranslationBaseline(KEY, jobs);
    expect((await decideLocalizeOnlySkip({ jobs, diff: noDiff, companyKey: KEY, env: skipEnv })).skip).toBe(false);
  });

  it('una mappa locale incompleta (manca il francese) fa girare il passo', async () => {
    const incomplete = completeJob('a1');
    delete (incomplete.titleByLocale as Record<string, string>).fr;
    recordRetranslationBaseline(KEY, [incomplete]);
    expect((await decideLocalizeOnlySkip({ jobs: [incomplete], diff: noDiff, companyKey: KEY, env: skipEnv })).skip).toBe(false);
  });

  it('una copia del sorgente nello slot tedesco non conta come traduzione e fa girare il passo', async () => {
    const copy = completeJob('a1', { descriptionByLocale: { it: LONG_IT, en: LONG_EN, de: LONG_IT, fr: LONG_FR } });
    recordRetranslationBaseline(KEY, [copy]);
    expect((await decideLocalizeOnlySkip({ jobs: [copy], diff: noDiff, companyKey: KEY, env: skipEnv })).skip).toBe(false);
  });

  it('senza baseline (crawler mai letto) non salta: fallisce chiuso', async () => {
    const result = await decideLocalizeOnlySkip({ jobs: [completeJob('a1')], diff: noDiff, companyKey: KEY, env: skipEnv });
    expect(result.skip).toBe(false);
  });

  it('un annuncio assente dalla baseline (nuovo per identita\') non salta', async () => {
    recordRetranslationBaseline(KEY, [completeJob('a1')]);
    expect((await decideLocalizeOnlySkip({ jobs: [completeJob('a1'), completeJob('zz')], diff: noDiff, companyKey: KEY, env: skipEnv })).skip).toBe(false);
  });

  it('con la traduzione AI attiva non salta mai: il passo traduce davvero', async () => {
    const jobs = [completeJob('a1')];
    recordRetranslationBaseline(KEY, jobs);
    expect((await decideLocalizeOnlySkip({ jobs, diff: noDiff, companyKey: KEY, env: {} as NodeJS.ProcessEnv })).skip).toBe(false);
  });

  it('CRAWLER_LOCALIZE_ONLY_ALWAYS=1 ripristina il comportamento di prima', async () => {
    const jobs = [completeJob('a1')];
    recordRetranslationBaseline(KEY, jobs);
    const result = await decideLocalizeOnlySkip({ jobs, diff: noDiff, companyKey: KEY, env: { ...skipEnv, CRAWLER_LOCALIZE_ONLY_ALWAYS: '1' } as NodeJS.ProcessEnv });
    expect(result.skip).toBe(false);
  });

  it('diff, working set o chiave mancanti non saltano', async () => {
    const jobs = [completeJob('a1')];
    recordRetranslationBaseline(KEY, jobs);
    expect((await decideLocalizeOnlySkip({ jobs, diff: undefined, companyKey: KEY, env: skipEnv })).skip).toBe(false);
    expect((await decideLocalizeOnlySkip({ jobs: undefined, diff: noDiff, companyKey: KEY, env: skipEnv })).skip).toBe(false);
    expect((await decideLocalizeOnlySkip({ jobs, diff: noDiff, companyKey: '', env: skipEnv })).skip).toBe(false);
  });

  it('un membro senza annunci attivi e con diff vuoto salta (nessun lavoro)', async () => {
    recordRetranslationBaseline(KEY, []);
    expect((await decideLocalizeOnlySkip({ jobs: [], diff: noDiff, companyKey: KEY, env: skipEnv })).skip).toBe(true);
  });
});

describe('collegamento nel template', () => {
  it('il passo 5 chiede la decisione prima di lanciare runDedicatedBaseCrawler e la lascia girare se non salta', () => {
    const source = fs.readFileSync(new URL('../scripts/lib/crawler-template.mjs', import.meta.url), 'utf8');
    const decide = source.indexOf('await decideLocalizeOnlySkip({ jobs: clean, diff, companyKey })');
    const run = source.indexOf('await runDedicatedBaseCrawler({', decide);
    expect(decide).toBeGreaterThan(0);
    expect(run).toBeGreaterThan(decide);
    expect(source.slice(decide, run)).toContain('if (localizeSkip.skip)');
    expect(source).toContain("import { decideLocalizeOnlySkip } from './localize-only-skip.mjs';");
  });
});
