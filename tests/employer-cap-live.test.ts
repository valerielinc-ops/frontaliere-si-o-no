/**
 * Tetto per datore + controllo live-link in `rankLiveJobsForEmail`:
 * - il tetto si ricalcola sui soli annunci vivi (se i primi 3 non sono online entra il quarto);
 * - con un datore dominante (shortlist di 3 schede, sotto il campione minimo del fail-open) un
 *   guasto di rete non svuota l'e-mail: il rapporto dei vivi si giudica su tutto cio' che e'
 *   stato controllato.
 */
import { describe, expect, it, vi } from 'vitest';
import { jobPageUrl, rankLiveJobsForEmail } from '../scripts/send-job-alerts.mjs';
import { JOB_EMAIL_RANKING_DEFAULTS } from '../functions/src/lib/jobEmailRanking.js';

const job = (i: number, company = 'Dominante SA') => ({
  id: `cap-${i}`,
  slug: `infermiere-${i}`,
  slugByLocale: { it: `infermiere-${i}`, en: `nurse-${i}`, de: `pflege-${i}`, fr: `infirmier-${i}` },
  title: 'Infermiere diplomato',
  company,
  relevanceScore: 100 - i,
});
const rankingOptions = { variant: 'control', config: JOB_EMAIL_RANKING_DEFAULTS };
const liveUrls = (jobs: any[]) => new Set(jobs.map((j) => jobPageUrl(j, 'it')));
const warnQuietly = () => vi.spyOn(console, 'warn').mockImplementation(() => {});

describe('rankLiveJobsForEmail con il tetto per datore', () => {
  it('ricalcola il tetto sui vivi: se i primi 3 dello stesso datore non sono online entra il quarto', async () => {
    const pool = Array.from({ length: 8 }, (_, i) => job(i));
    // Online solo dal quarto in poi (e due di un altro datore, per avere una quota viva).
    const other = [job(20, 'Altra SA'), job(21, 'Altra SA'), job(22, 'Altra SA')];
    const live = liveUrls([...pool.slice(3), ...other]);
    const check = async (url: string) => ({ known: true, live: live.has(url) });
    const ranked = await rankLiveJobsForEmail([...pool, ...other], 'it', new Map(), rankingOptions, { check, failOpen: false, checkBudget: Infinity });
    const ids = ranked.map((entry: any) => entry.id);
    expect(ids.filter((id: string) => pool.some((p) => p.id === id))).toEqual(['cap-3', 'cap-4', 'cap-5']);
    expect(ids).toEqual(expect.arrayContaining(['cap-20', 'cap-21', 'cap-22']));
    expect(ids).toHaveLength(6);
  });

  it('con budget HTTP finito e i primi 3 morti, il quarto vivo entra e il datore resta a 3', async () => {
    const pool = Array.from({ length: 8 }, (_, i) => job(i));
    const live = liveUrls(pool.slice(3));
    const check = async (url: string) => ({ known: true, live: live.has(url) });
    // Primo giro: 3 morti (sotto il campione minimo, nessun fail-open); secondo giro: 3 vivi, rapporto cumulato 50%.
    const ranked = await rankLiveJobsForEmail(pool, 'it', new Map(), rankingOptions, { check, failOpen: true, checkBudget: 10 });
    expect(ranked.map((entry: any) => entry.id)).toEqual(['cap-3', 'cap-4', 'cap-5']);
  });

  it('un guasto di rete con un solo datore dominante non svuota l e-mail (fail-open sul campione cumulato)', async () => {
    const warn = warnQuietly();
    const pool = Array.from({ length: 12 }, (_, i) => job(i));
    const calls: string[] = [];
    // Come checkPageBodyLive in un guasto: ogni richiesta fallisce e vale «non vivo».
    const check = async (url: string) => { calls.push(url); return { known: true, live: false }; };
    const ranked = await rankLiveJobsForEmail(pool, 'it', new Map(), rankingOptions, { check, failOpen: true, checkBudget: 10 });
    warn.mockRestore();
    expect(ranked.length).toBeGreaterThan(0);
    expect(ranked.length).toBeLessThanOrEqual(3);
    // Nessuna richiesta oltre il budget dell'alert.
    expect(new Set(calls).size).toBeLessThanOrEqual(10);
  });

  it('senza guasto, gli annunci davvero morti non vengono spediti anche se sono tutti dello stesso datore', async () => {
    const warn = warnQuietly();
    const pool = Array.from({ length: 3 }, (_, i) => job(i));
    const check = async () => ({ known: true, live: false });
    // Solo 3 URL in tutto: sotto il campione minimo, quindi nessun fail-open, come prima del tetto.
    expect(await rankLiveJobsForEmail(pool, 'it', new Map(), rankingOptions, { check, failOpen: true, checkBudget: 10 })).toEqual([]);
    warn.mockRestore();
  });
});
