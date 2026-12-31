// @vitest-environment node
/**
 * #24237 — la guardia dei dati quando un confronto copre più push: il file si
 * misura contro ogni versione intermedia e torna all'ultimo contenuto buono.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { content, createGuardDataRepo, DATA_FILE as FILE, MB } from './helpers/guardDataRepo';

const OTHER = 'data/altro.json';
let repo: ReturnType<typeof createGuardDataRepo>;

beforeEach(() => { repo = createGuardDataRepo(); });
afterEach(() => repo.remove());

describe('più push nello stesso confronto', () => {
  it('nomina il push che ha troncato e ripristina l\'ultimo contenuto buono', () => {
    const base = repo.push({ [FILE]: content(2 * MB) }, 'controllato');
    const good = repo.push({ [FILE]: content(2.1 * MB, 'b') }, 'cresce');
    const truncated = repo.push({ [FILE]: content(50) }, 'tronca');
    const after = repo.push({ [OTHER]: content(80) }, 'terzo push');

    const violations = repo.detect(base, after);
    expect(violations).toEqual([expect.objectContaining({ file: FILE, prevBytes: 2.1 * MB, newBytes: 50, restoreRef: good, culprit: truncated })]);

    repo.restore(base, violations);
    expect(repo.git('diff', '--cached', '--name-only')).toBe(FILE);
    expect(repo.git('rev-parse', `:${FILE}`)).toBe(repo.git('rev-parse', `${good}:${FILE}`));
  });

  it('vede anche un file cresciuto e troncato dentro l\'intervallo', () => {
    const base = repo.push({ [FILE]: content(1.2 * MB) });
    const grown = repo.push({ [FILE]: content(6 * MB) });
    const after = repo.push({ [FILE]: content(1 * MB) });
    // Rispetto alla base il calo è del 17%: da solo non basta a segnalarlo.
    expect(repo.detect(base, after)).toEqual([expect.objectContaining({ prevBytes: 6 * MB, restoreRef: grown })]);
    expect(repo.detect(base, after)[0]).not.toHaveProperty('culprit');
  });

  it('non segnala un file già tornato intero, né cambia il giudizio di --fail-closed', () => {
    const base = repo.push({ [FILE]: content(2 * MB) });
    repo.push({ [FILE]: content(50) });
    const after = repo.push({ [FILE]: content(2 * MB, 'c') });
    expect(repo.detect(base, after)).toEqual([]);

    const grown = repo.push({ [FILE]: content(8 * MB) });
    const settled = repo.push({ [FILE]: content(2 * MB) });
    expect(repo.detect(after, settled)).toEqual([expect.objectContaining({ restoreRef: grown })]);
    expect(repo.detect(after, settled, '--fail-closed')).toEqual([]);
  });

  it('con un push solo il risultato è quello di prima', () => {
    const base = repo.push({ [FILE]: content(2 * MB) });
    const after = repo.push({ [FILE]: content(50) });
    expect(repo.detect(base, after)).toEqual([{ file: FILE, prevBytes: 2 * MB, newBytes: 50, shrinkPct: 100 }]);
  });
});
