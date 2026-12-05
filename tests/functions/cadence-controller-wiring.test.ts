/**
 * tests/functions/cadence-controller-wiring.test.ts
 *
 * Cablaggio della function schedulata `cadenceController`: schedulazione, dipendenze
 * composte dalle costanti uniche (repo del corpus, chiave RC del PAT) e default sicuro
 * (parametri CADENCE_CONTROLLER_* assenti = modo `off`, nessuna scrittura).
 * `functions/index.js` non si importa (inizializzerebbe firebase-admin): lo si scandisce.
 */

import { readFileSync } from 'node:fs';
import { describe, it, expect, vi } from 'vitest';
import {
  CADENCE_CONTROLLER_CLOUD_SCHEDULE,
  corpusFromRepository,
  dispatchCadenceController,
} from '../../functions/src/cadenceControllerDispatch.js';
import { LOOP_CLOCK_CLOUD_SCHEDULE } from '../../functions/src/loopClockDispatch.js';
import { LOOP_CLOCK_CORPUS_REPOSITORY } from '../../functions/src/loopClockTable.js';
import { CORPUS_GITHUB_PAT_KEY } from '../../functions/src/remoteConfigSecrets.js';
import { CADENCE_PARAMS } from '../../functions/src/cadenceController.js';
import identity from '../../scripts/lib/corpus-identity.json';

const INDEX = readFileSync('functions/index.js', 'utf8');
const DISPATCH = readFileSync('functions/src/cadenceControllerDispatch.js', 'utf8');

function triggerBody(name: string): string {
  const start = INDEX.indexOf(`export const ${name} = onSchedule(`);
  expect(start, `${name} deve essere esportata con onSchedule`).toBeGreaterThan(0);
  return INDEX.slice(start, INDEX.indexOf('\n);', start));
}

describe('function schedulata cadenceController', () => {
  it('e\' esportata da index.js con la schedulazione del loop clock', () => {
    const body = triggerBody('cadenceController');
    expect(body).toContain("region: 'europe-west6'");
    expect(body).toContain('schedule: CADENCE_CONTROLLER_CLOUD_SCHEDULE');
    expect(body).toContain("timeZone: 'UTC'");
    expect(body).toContain('retryCount: 0');
    expect(CADENCE_CONTROLLER_CLOUD_SCHEDULE).toBe('*/5 * * * *');
    expect(CADENCE_CONTROLLER_CLOUD_SCHEDULE).toBe(LOOP_CLOCK_CLOUD_SCHEDULE);
  });

  it('resta distinta da dispatchLoopClock', () => {
    expect(triggerBody('cadenceController')).not.toContain('runLoopClock');
    expect(triggerBody('dispatchLoopClock')).not.toContain('dispatchCadenceController');
    expect(INDEX.match(/export const cadenceController\b/g)).toHaveLength(1);
  });

  it('passa Remote Config e Firestore sulla stessa app inizializzata', () => {
    const body = triggerBody('cadenceController');
    expect(body).toContain('getRemoteConfig(ensureAdminApp())');
    expect(body).toContain('getDb: getAdminDb');
    expect(INDEX).toContain("import { getRemoteConfig } from 'firebase-admin/remote-config';");
  });

  it('non ridefinisce owner, repo ne\' chiave del PAT', () => {
    expect(DISPATCH).not.toMatch(/consolatoliechtenstein|frontaliere-articles|GITHUB_PAT_CONSOLATO/);
    expect(DISPATCH).toContain('LOOP_CLOCK_CORPUS_REPOSITORY');
    expect(DISPATCH).toContain('CORPUS_GITHUB_PAT_KEY');
    expect(triggerBody('cadenceController')).not.toMatch(/consolatoliechtenstein|GITHUB_PAT_CONSOLATO/);
  });
});

describe('dipendenze del tick', () => {
  it('compone repo, token, client e orario dalle sorgenti uniche', async () => {
    const rc = { getTemplate: vi.fn(), publishTemplate: vi.fn() };
    const db = { collection: vi.fn() };
    const fetchImpl = vi.fn();
    const getValue = vi.fn(async () => 'pat');
    const runTick = vi.fn(async () => ({ ok: true }));
    const logger = { info: vi.fn() };
    await dispatchCadenceController({
      getRemoteConfigClient: () => rc,
      getDb: () => db,
      scheduledAt: '2026-12-05T12:05:00Z',
      fetchImpl,
      getRemoteConfigValueImpl: getValue,
      runTick,
      logger,
    });
    const deps = runTick.mock.calls[0][0] as Record<string, any>;
    expect(deps.rc).toBe(rc);
    expect(deps.db).toBe(db);
    expect(deps.fetch).toBe(fetchImpl);
    expect(deps.logger).toBe(logger);
    expect(`${deps.corpus.owner}/${deps.corpus.repo}`).toBe(LOOP_CLOCK_CORPUS_REPOSITORY);
    expect(LOOP_CLOCK_CORPUS_REPOSITORY).toBe(identity.fullName);
    expect(await deps.getToken()).toBe('pat');
    expect(getValue).toHaveBeenCalledWith(CORPUS_GITHUB_PAT_KEY);
    expect(deps.now().toISOString()).toBe('2026-12-05T12:05:00.000Z');
  });

  it('rifiuta un repo del corpus malformato invece di un default', () => {
    expect(corpusFromRepository('o/r')).toEqual({ owner: 'o', repo: 'r' });
    for (const bad of ['', 'solo', 'a/b/c', '/r', undefined]) {
      expect(() => corpusFromRepository(bad as string)).toThrow('cadence_controller_corpus_repository_invalid');
    }
  });

  it('con scheduleTime assente o invalido usa l\'orologio', async () => {
    const runTick = vi.fn(async () => ({ ok: true }));
    for (const scheduledAt of [undefined, 'non-una-data']) {
      await dispatchCadenceController({ getRemoteConfigClient: () => ({}), getDb: () => ({}), scheduledAt, runTick });
    }
    for (const call of runTick.mock.calls) {
      expect(Math.abs((call[0] as any).now().getTime() - Date.now())).toBeLessThan(5_000);
    }
  });
});

describe('default sicuro: parametri CADENCE_CONTROLLER_* assenti', () => {
  const unrelated = {
    parameters: { CANTON_NONNEWS_SECTIONS: { defaultValue: { value: 'news' } }, SOMETHING: { defaultValue: { value: 'x' } } },
  };

  async function tickWith(template: unknown) {
    const rc = { getTemplate: vi.fn(async () => template), publishTemplate: vi.fn() };
    const db = { collection: vi.fn(), runTransaction: vi.fn() };
    const fetchImpl = vi.fn();
    const getValue = vi.fn(async () => 'pat');
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const result = await dispatchCadenceController({
      getRemoteConfigClient: () => rc,
      getDb: () => db,
      scheduledAt: '2026-12-05T12:05:00Z',
      fetchImpl,
      getRemoteConfigValueImpl: getValue,
      logger,
    });
    return { result, rc, db, fetchImpl, getValue };
  }

  it('il modo effettivo e\' off e non si legge ne\' si scrive niente', async () => {
    for (const template of [unrelated, {}, { parameters: {} }]) {
      const { result, rc, db, fetchImpl, getValue } = await tickWith(template);
      expect(result).toEqual({ ok: true, mode: 'off', action: 'off' });
      expect(rc.getTemplate).toHaveBeenCalledTimes(1);
      expect(rc.publishTemplate).not.toHaveBeenCalled();
      expect(db.collection).not.toHaveBeenCalled();
      expect(db.runTransaction).not.toHaveBeenCalled();
      expect(fetchImpl).not.toHaveBeenCalled();
      expect(getValue).not.toHaveBeenCalled();
    }
  });

  it('un modo vuoto o non valido ricade su off', async () => {
    for (const value of ['', '  ', 'ON!', 'true', 'enabled']) {
      const { result, rc, db } = await tickWith({ parameters: { [CADENCE_PARAMS.MODE]: { defaultValue: { value } } } });
      expect(result.mode).toBe('off');
      expect(rc.publishTemplate).not.toHaveBeenCalled();
      expect(db.collection).not.toHaveBeenCalled();
    }
  });

  it('una lettura fallita del template non scrive e non lancia', async () => {
    const rc = { getTemplate: vi.fn(async () => { throw new Error('rc down'); }), publishTemplate: vi.fn() };
    const db = { collection: vi.fn() };
    const result = await dispatchCadenceController({
      getRemoteConfigClient: () => rc, getDb: () => db, logger: { error: vi.fn(), info: vi.fn() },
    });
    expect(result).toMatchObject({ ok: false, action: 'rc_read_failed' });
    expect(rc.publishTemplate).not.toHaveBeenCalled();
    expect(db.collection).not.toHaveBeenCalled();
  });
});
