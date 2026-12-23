// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { classifyRetranslation } from '../scripts/lib/translation-incomplete.mjs';
import {
  classifyRetranslationInParallel,
  resolveClassifyWorkerCount,
} from '../scripts/lib/retranslation-classify-pool.mjs';

/**
 * The deploy prep writes data/jobs.json right after this pass, so the threaded
 * version must leave the records byte-identical to the serial loop: same
 * verdicts, on the same records, with the same key order.
 */
const TEXT: Record<string, string> = {
  it: 'Cerchiamo una persona per il nostro magazzino di Lugano. La persona prepara gli ordini, controlla la merce in arrivo e aiuta i colleghi nella gestione delle scorte. Offriamo un contratto a tempo pieno e una formazione interna.',
  en: 'We are looking for a person for our warehouse in Lugano. The person prepares the orders, checks the incoming goods and helps the colleagues with the stock management. We offer a full time contract and internal training.',
  de: 'Wir suchen eine Person für unser Lager in Lugano. Die Person bereitet die Bestellungen vor, kontrolliert die eingehende Ware und hilft den Kollegen bei der Verwaltung der Bestände. Wir bieten einen Vertrag in Vollzeit und eine interne Ausbildung.',
  fr: 'Nous cherchons une personne pour notre entrepôt de Lugano. La personne prépare les commandes, contrôle la marchandise qui arrive et aide les collègues dans la gestion des stocks. Nous offrons un contrat à plein temps et une formation interne.',
};
const TITLE: Record<string, string> = {
  it: 'Addetto al magazzino', en: 'Warehouse clerk', de: 'Lagermitarbeiter', fr: 'Employé d’entrepôt',
};

/** Complete, missing-locale, source-copy and unattributable (mojibake) records, interleaved. */
function makeJobs(count: number) {
  return Array.from({ length: count }, (_, i) => {
    const job: Record<string, any> = {
      id: `job-${i}`,
      title: TITLE.it,
      sourceLang: 'it',
      description: TEXT.it,
      titleByLocale: { ...TITLE },
      descriptionByLocale: { ...TEXT },
    };
    if (i % 4 === 1) job.descriptionByLocale.fr = '';
    if (i % 4 === 2) job.descriptionByLocale.de = TEXT.it;
    if (i % 4 === 3) {
      job.requirements = ['FormazioneÂ professionale giÃ  conclusa'];
      job.needsRetranslationLocales = ['en'];
    }
    // Some records already carry the state: the keys must keep their place.
    if (i % 5 === 0) job.needsRetranslation = true;
    job.tail = i;
    return job;
  });
}

const serial = (count: number) => {
  const jobs = makeJobs(count);
  for (const job of jobs) classifyRetranslation(job);
  return JSON.stringify(jobs);
};

afterEach(() => { vi.restoreAllMocks(); });

describe('classifyRetranslationInParallel', () => {
  it('leaves the records byte-identical to the serial loop', async () => {
    const jobs = makeJobs(905); // more than one batch per worker, last batch short
    const first = jobs[0];
    expect(await classifyRetranslationInParallel(jobs, { workerCount: 3 })).toEqual({ workers: 3 });
    expect(JSON.stringify(jobs)).toBe(serial(905));
    // Mutated in place: callers hold references to these very records.
    expect(jobs[0]).toBe(first);
    // The fixture exercises every verdict shape, or the comparison proves little.
    expect(new Set(jobs.map((job) => JSON.stringify(job.needsRetranslationLocales) ?? 'null')).size)
      .toBeGreaterThanOrEqual(4);
  });

  it('handles fewer jobs than workers and an empty dataset', async () => {
    for (const count of [0, 1, 2]) {
      const jobs = makeJobs(count);
      await classifyRetranslationInParallel(jobs, { workerCount: 4 });
      expect(JSON.stringify(jobs)).toBe(serial(count));
    }
  });

  it('a failing worker changes nothing: the serial loop produces the result', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const broken = {
      throws: 'throw new Error("boom");',
      exits: 'process.exit(0);',
      short: 'import { parentPort } from "node:worker_threads"; parentPort.on("message", ({ start }) => parentPort.postMessage({ start, locales: [] }));',
    };
    for (const [name, source] of Object.entries(broken)) {
      const jobs = makeJobs(250);
      const workerUrl = new URL(`data:text/javascript,${encodeURIComponent(source)}`);
      expect(await classifyRetranslationInParallel(jobs, { workerCount: 2, workerUrl }), name).toEqual({ workers: 1 });
      expect(JSON.stringify(jobs), name).toBe(serial(250));
    }
    expect(warn).toHaveBeenCalledTimes(3);
  });

  it('stays serial for a slice, and never exceeds four threads by default', () => {
    expect(resolveClassifyWorkerCount(500, {})).toBe(1);
    expect(resolveClassifyWorkerCount(34_000, {})).toBeGreaterThanOrEqual(1);
    expect(resolveClassifyWorkerCount(34_000, {})).toBeLessThanOrEqual(4);
    expect(resolveClassifyWorkerCount(34_000, { JOBS_CLASSIFY_WORKERS: '1' })).toBe(1);
    expect(resolveClassifyWorkerCount(34_000, { JOBS_CLASSIFY_WORKERS: 'x' })).toBeLessThanOrEqual(4);
  });
});
