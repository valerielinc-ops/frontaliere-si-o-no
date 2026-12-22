import { describe, expect, it, vi } from 'vitest';
import { planMonthlyHistoricalAts } from '../scripts/lib/prospector/sources/commoncrawl-ats-monthly.mjs';

const current = 'CC-MAIN-2026-51';
const older = 'CC-MAIN-2026-47';
const earliest = 'CC-MAIN-2026-44';
const personio = 'personio.com';
const refline = 'refline.ch';
const digest = 'a'.repeat(64);
const MiB = 1024 ** 2;

const catalog = [earliest, current, older, current].map(id => ({ id }));
const usage = { shards: 600, requests: 1803, bytes: 18 * MiB };
const absent = { generation: '0', key: null, manifest: null };
const published = (first: string, second: string) => ({
  generation: '7', key: 'verified-pointer-target',
  manifest: { collections: [first, second].map(crawl => ({ crawl, manifest_sha256: digest })) },
});

function group(provider: string, part: number, bytes = 20 * MiB) {
  return {
    provider, filename: 'part-' + String(part).padStart(5, '0') + '-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee.c000.zstd.parquet',
    etag: '"cafe-10"', size: 100 * MiB, chunk_bytes: bytes, ordinal: 0,
  };
}

function receipt(crawl: string, ...locators: ReturnType<typeof group>[]) {
  return { crawl, manifest_sha256: digest, shard_count: 300, columns: ['url', 'url_host_name', 'fetch_status'], locators };
}

function setup(receipts = [receipt(current, group(personio, 1)), receipt(older, group(refline, 2))]) {
  return {
    readCatalog: vi.fn(async () => catalog),
    readPublication: vi.fn<() => Promise<unknown>>(async () => absent),
    locate: vi.fn(async () => ({ receipts, usage })),
  };
}

describe('pianificatore storico ATS mensile', () => {
  it.each([
    [published(older, current), 'unchanged'],
    [published('CC-MAIN-2027-04', current), 'older'],
  ])('salta le coppie già pubblicate prima del locator', async (state, outcome) => {
    const deps = setup();
    deps.readPublication.mockResolvedValue(state);
    await expect(planMonthlyHistoricalAts(deps)).resolves.toEqual({ outcome, crawls: [current, older] });
    expect(deps.locate).not.toHaveBeenCalled();
  });

  it('distingue lo stato non verificabile da un archivio mai inizializzato', async () => {
    const deps = setup();
    deps.readPublication.mockResolvedValue({ ...absent, generation: '7' });
    await expect(planMonthlyHistoricalAts(deps)).rejects.toThrow('non attestato');
    const sourceError = new Error('manifest corrotto');
    deps.readPublication.mockRejectedValue(sourceError);
    await expect(planMonthlyHistoricalAts(deps)).rejects.toBe(sourceError);
    expect(deps.locate).not.toHaveBeenCalled();
  });

  it('riproduce la scelta dei tre gruppi in qualunque ordine e passa i cap cumulativi', async () => {
    const newest = receipt(current, group(refline, 2, 20_407_691), group(personio, 1, 20_767_527));
    const previous = receipt(older, group(personio, 3, 23_231_491), group(refline, 4, 20_395_639));
    const deps = setup([newest, previous]);
    const result = await planMonthlyHistoricalAts(deps);
    expect(deps.locate).toHaveBeenCalledExactlyOnceWith(
      [current, older], { shards: 600, requests: 2000, bytes: 32 * MiB },
    );
    expect(result).toMatchObject({
      outcome: 'ready', metadata: usage,
      slice: { projectedBytes: 61_570_857, reservedBytes: 2 * 128 * 1024 + 3 * (512 * 1024 + 12), maxBytes: 64 * MiB },
    });
    if (result.outcome !== 'ready' || !result.receipt) throw new Error('receipt missing');
    expect(result.receipt.receipts.map(item => item.locators.map(locator => locator.provider)))
      .toEqual([[personio, refline], [refline]]);
    deps.readCatalog.mockResolvedValue([...catalog].reverse());
    deps.locate.mockResolvedValue({
      receipts: [previous, newest].map(item => ({ ...item, locators: [...item.locators].reverse() })), usage,
    });
    expect(await planMonthlyHistoricalAts(deps)).toEqual(result);
  });

  it('preferisce i provider distinti e risolve una collisione sul gruppo fisico', async () => {
    const shared = group(personio, 1, MiB);
    const alternate = group(personio, 2, 2 * MiB);
    const result = await planMonthlyHistoricalAts(setup([
      receipt(current, shared, { ...shared, provider: refline }, alternate),
      receipt(older, group(personio, 3, MiB)),
    ]));
    if (result.outcome !== 'ready' || !result.receipt) throw new Error('receipt missing');
    expect(result.receipt.receipts[0].locators).toEqual([alternate, { ...shared, provider: refline }]);
  });

  it.each([
    [receipt(older)],
    [receipt(older, group(refline, 2, 50 * MiB))],
    [receipt(older, group(refline, 2, 44 * MiB - 1))],
  ])('segnala la mancata copertura separatamente dalle ricevute invalide', async previous => {
    await expect(planMonthlyHistoricalAts(setup([receipt(current, group(personio, 1)), previous])))
      .resolves.toEqual({ outcome: 'no-coverage', crawls: [current, older], metadata: usage });
  });

  it.each([{ requests: 2001 }, { bytes: 32 * MiB + 1 }, { shards: 599 }])('blocca contatori del locator discordanti', async excess => {
    const deps = setup();
    const located = await deps.locate();
    deps.locate.mockResolvedValue({ ...located, usage: { ...usage, ...excess } });
    await expect(planMonthlyHistoricalAts(deps)).rejects.toThrow(/budget|Contatori/u);
  });

  it('rifiuta ETag deboli, gruppi duplicati e versioni discordanti', async () => {
    const valid = group(personio, 1);
    const previous = receipt(older, group(refline, 2));
    for (const locators of [[{ ...valid, etag: 'W/"cafe"' }], [valid, valid],
      [valid, { ...valid, ordinal: 1, etag: '"dead"' }]]) {
      await expect(planMonthlyHistoricalAts(setup([receipt(current, ...locators), previous])))
        .rejects.toThrow(/Gruppo|Versioni/u);
    }
  });
});
