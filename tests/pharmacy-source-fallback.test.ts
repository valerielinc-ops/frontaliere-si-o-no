import { describe, expect, it, vi } from 'vitest';

import {
  buildTicinoCatalogueSnapshot,
  fetchTicinoPdfBuffer,
  fetchTicinoPdfByRanges,
  fetchTicinoPdfDocument,
  fetchTicinoOfctCatalogue,
  selectTicinoDutyCatalogueSupplementRows,
} from '../scripts/import-pharmacies-border.mjs';
import { detectMissingSecondaryProvenance } from '../scripts/check-pharmacy-data-health.mjs';
import {
  TICINO_PHARMACY_DIRECTORY_URL,
  TICINO_PHARMACY_DIRECTORY_MIRROR_URL,
  TICINO_PHARMACY_PDF_CURRENT_MIRROR_URL,
  TICINO_PHARMACY_PDF_CURRENT_URL,
  TICINO_PHARMACY_PDF_MIRROR_URL,
  TICINO_PHARMACY_PDF_URL,
  discoverTicinoPharmacyPdfUrls,
  isTicinoPharmacyPdfUrl,
  mirrorTicinoPharmacyPdfUrl,
} from '../scripts/lib/pharmacy-border-parser.mjs';
import { OFCT_REGIONS } from '../scripts/lib/pharmacy-ticino-parser.mjs';
import { pharmacyIdFromNameAndCity } from '../scripts/lib/pharmacy-duty-identity.mjs';

describe('Ticino pharmacy PDF source fallback', () => {
  it('rehydrates availability metadata when carrying forward an older catalogue', () => {
    const previousPharmacies = Array.from({ length: 200 }, (_, index) => ({
      id: `ti-previous-${index}`,
      name: `Farmacia ${index}`,
      address: `Via Roma ${index + 1}`,
      postalCode: '6900',
      city: 'Lugano',
      country: 'CH',
      canton: 'Ticino',
      sourceType: 'official',
      sourceUrl: 'https://www.ofct.ch/luganese/',
      ...(index === 0 ? { phone: '+41 91 000 00 00' } : {}),
    }));
    const fallback = buildTicinoCatalogueSnapshot({
      parsed: { rows: [], warnings: [] },
      previous: { pharmacies: previousPharmacies },
      fetchedAt: '2026-10-27T12:00:00.000Z',
      sourceError: 'Ticino pharmacy catalogue refresh was not published after transient source failure: timeout',
    });
    const pharmacy = fallback.pharmacies[0];

    expect(pharmacy.dataAvailability).toMatchObject({ phone: 'verified' });
    expect(detectMissingSecondaryProvenance([{
      jurisdiction: 'CH-TI',
      sourceKey: 'ticino-complete',
      pharmacy,
    }])).toEqual([]);
  });

  it('uses the official mirror after the primary transport budget is exhausted', async () => {
    const calls: string[] = [];
    const fetchSource = vi.fn(async (url: string) => {
      calls.push(url);
      if (calls.length === 1) {
        throw Object.assign(new Error('primary timeout'), { retryBudgetExhausted: true });
      }
      return Buffer.from('%PDF');
    });

    await expect(fetchTicinoPdfBuffer(fetchSource)).resolves.toEqual(Buffer.from('%PDF'));
    expect(calls).toEqual([TICINO_PHARMACY_PDF_URL, TICINO_PHARMACY_PDF_MIRROR_URL]);
  });

  it('uses the official mirror after a wrapped fetch-failed transport error', async () => {
    const calls: string[] = [];
    const fetchSource = vi.fn(async (url: string) => {
      calls.push(url);
      if (calls.length === 1) {
        throw new Error('Failed to fetch www4 source (timeout): fetch failed', {
          cause: new TypeError('fetch failed'),
        });
      }
      return Buffer.from('%PDF');
    });

    await expect(fetchTicinoPdfDocument(fetchSource)).resolves.toEqual({
      buffer: Buffer.from('%PDF'),
      sourceUrl: TICINO_PHARMACY_PDF_MIRROR_URL,
    });
    expect(calls).toEqual([TICINO_PHARMACY_PDF_URL, TICINO_PHARMACY_PDF_MIRROR_URL]);
  });

  it('uses the dated PDF linked by the official page when the legacy paths fail', async () => {
    const calls: string[] = [];
    const fetchSource = vi.fn(async (url: string) => {
      calls.push(url);
      if (url === TICINO_PHARMACY_PDF_CURRENT_URL) return Buffer.from('%PDF');
      throw Object.assign(new Error('source timeout'), { retryBudgetExhausted: true });
    });

    await expect(fetchTicinoPdfDocument(fetchSource)).resolves.toEqual({
      buffer: Buffer.from('%PDF'),
      sourceUrl: TICINO_PHARMACY_PDF_CURRENT_URL,
    });
    expect(calls).toEqual([
      TICINO_PHARMACY_PDF_URL,
      TICINO_PHARMACY_PDF_MIRROR_URL,
      TICINO_PHARMACY_PDF_CURRENT_URL,
    ]);
  });

  it('recovers a dated official PDF through bounded ranges after the normal transport fails', async () => {
    const exhausted = () => Object.assign(new Error('source timeout'), { retryBudgetExhausted: true });
    const fetchSource = vi.fn(async () => { throw exhausted(); });
    const fetchDirectory = vi.fn();
    const fetchRangeSource = vi.fn(async (url: string) => {
      expect(url).toBe(TICINO_PHARMACY_PDF_CURRENT_URL);
      return Buffer.from('%PDF ranged %%EOF');
    });

    await expect(fetchTicinoPdfDocument(fetchSource, fetchDirectory, fetchRangeSource)).resolves.toEqual({
      buffer: Buffer.from('%PDF ranged %%EOF'),
      sourceUrl: TICINO_PHARMACY_PDF_CURRENT_URL,
    });
    expect(fetchSource.mock.calls.map(([url]) => url)).toEqual([
      TICINO_PHARMACY_PDF_URL,
      TICINO_PHARMACY_PDF_MIRROR_URL,
      TICINO_PHARMACY_PDF_CURRENT_URL,
    ]);
    expect(fetchRangeSource).toHaveBeenCalledOnce();
    expect(fetchDirectory).not.toHaveBeenCalled();
  });

  it('reassembles one immutable PDF representation from validated HTTP ranges', async () => {
    const payload = Buffer.from('%PDF-1.7\n0123456789abcdefghijklmnopqrstuvwxyz\n%%EOF\n');
    const calls: Array<{ range: string | null; ifRange: string | null }> = [];
    const lastModified = 'Thu, 09 Jul 2026 09:00:06 GMT';
    const fetchImpl = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      const rangeHeader = headers.get('range');
      const match = /^bytes=(\d+)-(\d+)$/.exec(rangeHeader || '');
      if (!match) return new Response('missing range', { status: 400 });
      const start = Number(match[1]);
      const end = Math.min(Number(match[2]), payload.length - 1);
      calls.push({ range: rangeHeader, ifRange: headers.get('if-range') });
      return new Response(payload.subarray(start, end + 1), {
        status: 206,
        headers: {
          'Content-Range': `bytes ${start}-${end}/${payload.length}`,
          'Last-Modified': lastModified,
        },
      });
    });

    await expect(fetchTicinoPdfByRanges(
      TICINO_PHARMACY_PDF_CURRENT_URL,
      fetchImpl,
      { chunkBytes: 16, maxBytes: 1024 },
    )).resolves.toEqual(payload);
    expect(calls).toHaveLength(Math.ceil(payload.length / 16));
    expect(calls[0]).toEqual({ range: 'bytes=0-15', ifRange: null });
    expect(calls.slice(1).every((call) => call.ifRange === lastModified)).toBe(true);
  });

  it('rejects ranged chunks when the official PDF changes mid-download', async () => {
    const payload = Buffer.from('%PDF-1.7\n0123456789abcdefghijklmnopqrstuvwxyz\n%%EOF\n');
    let call = 0;
    const fetchImpl = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      call += 1;
      const match = /^bytes=(\d+)-(\d+)$/.exec(new Headers(init?.headers).get('range') || '');
      const start = Number(match?.[1]);
      const end = Math.min(Number(match?.[2]), payload.length - 1);
      return new Response(payload.subarray(start, end + 1), {
        status: 206,
        headers: {
          'Content-Range': `bytes ${start}-${end}/${payload.length}`,
          'Last-Modified': call === 1 ? 'Thu, 09 Jul 2026 09:00:06 GMT' : 'Fri, 10 Jul 2026 09:00:06 GMT',
        },
      });
    });

    await expect(fetchTicinoPdfByRanges(
      TICINO_PHARMACY_PDF_CURRENT_URL,
      fetchImpl,
      { chunkBytes: 16, maxBytes: 1024 },
    )).rejects.toThrow('changed while the ranged fallback was downloading it');
  });

  it('does not preserve a stale catalogue after a ranged representation changes', async () => {
    const exhausted = () => Object.assign(new Error('source timeout'), { retryBudgetExhausted: true });
    const fetchSource = vi.fn(async () => { throw exhausted(); });
    const changed = new Error('Ticino PDF changed while the ranged fallback was downloading it');
    const fetchRangeSource = vi.fn(async () => { throw changed; });

    const error = await fetchTicinoPdfDocument(fetchSource, vi.fn(), fetchRangeSource)
      .then(() => null, (caught) => caught);
    expect(error).toBeInstanceOf(Error);
    expect(error.retryBudgetExhausted).not.toBe(true);
    expect(fetchRangeSource).toHaveBeenCalledTimes(2);
  });

  it('uses the derived official mirror when a newly dated PDF link fails on www4', async () => {
    const discoveredUrl = 'https://www4.ti.ch/fileadmin/DSS/DSP/UFC/PDF/Lista_farmacie_sito_web_stato_20261026.pdf';
    const mirrorUrl = 'https://m4.ti.ch/fileadmin/DSS/DSP/UFC/PDF/Lista_farmacie_sito_web_stato_20261026.pdf';
    const calls: string[] = [];
    const exhausted = () => Object.assign(new Error('source timeout'), { retryBudgetExhausted: true });
    const fetchSource = vi.fn(async (url: string) => {
      calls.push(url);
      if (url === mirrorUrl) return Buffer.from('%PDF');
      throw exhausted();
    });
    const fetchDirectory = vi.fn(async () => `<a href="${discoveredUrl}">Farmacie</a>`);

    await expect(fetchTicinoPdfDocument(fetchSource, fetchDirectory)).resolves.toEqual({
      buffer: Buffer.from('%PDF'),
      sourceUrl: mirrorUrl,
    });
    expect(calls).toEqual([
      TICINO_PHARMACY_PDF_URL,
      TICINO_PHARMACY_PDF_MIRROR_URL,
      TICINO_PHARMACY_PDF_CURRENT_URL,
      TICINO_PHARMACY_PDF_CURRENT_MIRROR_URL,
      discoveredUrl,
      mirrorUrl,
    ]);
  });

  it('does not reinterpret a persistent source error as a mirror fallback', async () => {
    const error = Object.assign(new Error('HTTP 403'), { status: 403 });
    const fetchSource = vi.fn().mockRejectedValue(error);

    await expect(fetchTicinoPdfBuffer(fetchSource)).rejects.toBe(error);
    expect(fetchSource).toHaveBeenCalledOnce();
    expect(fetchSource).toHaveBeenCalledWith(TICINO_PHARMACY_PDF_URL);
  });

  it('returns a retryable aggregate when both official PDF transports and the directory time out', async () => {
    const fetchSource = vi.fn().mockRejectedValue(
      Object.assign(new TypeError('fetch failed'), { retryBudgetExhausted: true }),
    );
    const fetchDirectory = vi.fn().mockRejectedValue(new TypeError('fetch failed'));

    const failure = await fetchTicinoPdfDocument(fetchSource, fetchDirectory).catch((error: unknown) => error as Error & {
      retryBudgetExhausted?: boolean;
      sourceFailures?: Array<{ sourceUrl: string; canTryAnotherSource: boolean }>;
    });

    expect(failure).toMatchObject({ retryBudgetExhausted: true });
    expect(failure.message).toContain('All official Ticino pharmacy sources failed');
    expect(failure.sourceFailures).toHaveLength(6);
    expect(failure.sourceFailures?.map(({ sourceUrl, canTryAnotherSource }) => ({ sourceUrl, canTryAnotherSource }))).toEqual([
      { sourceUrl: TICINO_PHARMACY_PDF_URL, canTryAnotherSource: true },
      { sourceUrl: TICINO_PHARMACY_PDF_MIRROR_URL, canTryAnotherSource: true },
      { sourceUrl: TICINO_PHARMACY_PDF_CURRENT_URL, canTryAnotherSource: true },
      { sourceUrl: TICINO_PHARMACY_PDF_CURRENT_MIRROR_URL, canTryAnotherSource: true },
      { sourceUrl: TICINO_PHARMACY_DIRECTORY_URL, canTryAnotherSource: true },
      { sourceUrl: TICINO_PHARMACY_DIRECTORY_MIRROR_URL, canTryAnotherSource: true },
    ]);
  });

  it('preserves source provenance when the official mirror is the source of a fresh catalogue', () => {
    const snapshot = buildTicinoCatalogueSnapshot({
      parsed: { rows: Array.from({ length: 200 }, (_, index) => ({
        id: `row-${index}`,
        name: `Farmacia ${index}`,
        address: `Via Roma ${index + 1}`,
        postalCode: '6900',
        city: 'Lugano',
      })), warnings: [] },
      previous: { pharmacies: [] },
      fetchedAt: '2026-10-29T09:00:00.000Z',
      sourceUrl: TICINO_PHARMACY_PDF_MIRROR_URL,
    });

    expect(snapshot._source).toBe(TICINO_PHARMACY_PDF_MIRROR_URL);
    expect(snapshot._sourceCanonical).toBe(TICINO_PHARMACY_PDF_URL);
  });

  it('accepts the real official nested PDF path for provenance', () => {
    expect(isTicinoPharmacyPdfUrl(TICINO_PHARMACY_PDF_URL)).toBe(TICINO_PHARMACY_PDF_URL);
    expect(isTicinoPharmacyPdfUrl(TICINO_PHARMACY_PDF_MIRROR_URL)).toBe(TICINO_PHARMACY_PDF_MIRROR_URL);
    expect(isTicinoPharmacyPdfUrl(TICINO_PHARMACY_PDF_CURRENT_URL)).toBe(TICINO_PHARMACY_PDF_CURRENT_URL);
    expect(isTicinoPharmacyPdfUrl(TICINO_PHARMACY_PDF_CURRENT_MIRROR_URL)).toBe(TICINO_PHARMACY_PDF_CURRENT_MIRROR_URL);
    expect(isTicinoPharmacyPdfUrl('https://www4.ti.ch/fileadmin/DSS/DSP/UFC/PDF/Lista_Farmacie_sito_web_stato_20261026.pdf')).toBe('https://www4.ti.ch/fileadmin/DSS/DSP/UFC/PDF/Lista_Farmacie_sito_web_stato_20261026.pdf');
    expect(isTicinoPharmacyPdfUrl('https://www4.ti.ch/fileadmin/DSS/DSP/UFC/PDF/Elenchi_e_Indirizzi/altro.pdf')).toBeNull();
  });

  it('discovers the dated catalogue PDF only on the official Ticino hosts', () => {
    const html = `
      <a href="https://example.invalid/Lista_Farmacie_sito_web_stato_20261026.pdf">fake</a>
      <a href="https://www4.ti.ch/not-allowlisted/Lista_Farmacie_sito_web_stato_20261026.pdf">wrong path</a>
      <a href="/fileadmin/DSS/DSP/UFC/PDF/Lista_Farmacie_Convenzionate.pdf">convenzionate</a>
      <a href="/fileadmin/DSS/DSP/UFC/PDF/Lista_farmacie_sito_web_stato_20260713.pdf">Farmacie</a>
    `;

    expect(discoverTicinoPharmacyPdfUrls(html, TICINO_PHARMACY_DIRECTORY_URL)).toEqual([
      'https://www4.ti.ch/fileadmin/DSS/DSP/UFC/PDF/Lista_farmacie_sito_web_stato_20260713.pdf',
    ]);
  });

  it('derives only the paired official host for a validated dated PDF', () => {
    expect(mirrorTicinoPharmacyPdfUrl('https://www4.ti.ch/fileadmin/DSS/DSP/UFC/PDF/Lista_farmacie_sito_web_stato_20261026.pdf'))
      .toBe('https://m4.ti.ch/fileadmin/DSS/DSP/UFC/PDF/Lista_farmacie_sito_web_stato_20261026.pdf');
    expect(mirrorTicinoPharmacyPdfUrl('https://example.invalid/Lista_farmacie_sito_web_stato_20261026.pdf')).toBeNull();
  });

  it('uses the dated PDF linked by the official page after both static transports fail', async () => {
    const discoveredUrl = 'https://www4.ti.ch/fileadmin/DSS/DSP/UFC/PDF/Lista_farmacie_sito_web_stato_20261026.pdf';
    const calls: string[] = [];
    const exhausted = () => Object.assign(new Error('source timeout'), { retryBudgetExhausted: true });
    const fetchSource = vi.fn(async (url: string) => {
      calls.push(url);
      if (url === discoveredUrl) return Buffer.from('%PDF');
      throw exhausted();
    });
    const fetchDirectory = vi.fn(async () => (
      `<a href="/fileadmin/DSS/DSP/UFC/PDF/Lista_farmacie_sito_web_stato_20261026.pdf">Farmacie</a>`
    ));

    await expect(fetchTicinoPdfDocument(fetchSource, fetchDirectory)).resolves.toEqual({
      buffer: Buffer.from('%PDF'),
      sourceUrl: discoveredUrl,
    });
    expect(calls).toEqual([
      TICINO_PHARMACY_PDF_URL,
      TICINO_PHARMACY_PDF_MIRROR_URL,
      TICINO_PHARMACY_PDF_CURRENT_URL,
      TICINO_PHARMACY_PDF_CURRENT_MIRROR_URL,
      discoveredUrl,
    ]);
    expect(fetchDirectory).toHaveBeenCalledWith(TICINO_PHARMACY_DIRECTORY_URL, { accept: 'text/html' });
  });

  it('uses the official directory mirror when the primary landing page times out', async () => {
    const discoveredUrl = 'https://www4.ti.ch/fileadmin/DSS/DSP/UFC/PDF/Lista_farmacie_sito_web_stato_20261102.pdf';
    const calls: string[] = [];
    const exhausted = () => Object.assign(new Error('source timeout'), { retryBudgetExhausted: true });
    const fetchSource = vi.fn(async (url: string) => {
      calls.push(url);
      if (url === discoveredUrl) return Buffer.from('%PDF');
      throw exhausted();
    });
    const fetchDirectory = vi.fn(async (url: string) => {
      if (url === TICINO_PHARMACY_DIRECTORY_URL) throw exhausted();
      return `<a href="${discoveredUrl}">Farmacie</a>`;
    });

    await expect(fetchTicinoPdfDocument(fetchSource, fetchDirectory)).resolves.toEqual({
      buffer: Buffer.from('%PDF'),
      sourceUrl: discoveredUrl,
    });
    expect(calls).toEqual([
      TICINO_PHARMACY_PDF_URL,
      TICINO_PHARMACY_PDF_MIRROR_URL,
      TICINO_PHARMACY_PDF_CURRENT_URL,
      TICINO_PHARMACY_PDF_CURRENT_MIRROR_URL,
      discoveredUrl,
    ]);
    expect(fetchDirectory).toHaveBeenNthCalledWith(1, TICINO_PHARMACY_DIRECTORY_URL, { accept: 'text/html' });
    expect(fetchDirectory).toHaveBeenNthCalledWith(2, TICINO_PHARMACY_DIRECTORY_MIRROR_URL, { accept: 'text/html' });
  });

  it('falls back after both legacy URLs return 404 and chooses the newest dated PDF', async () => {
    const olderUrl = 'https://www4.ti.ch/fileadmin/DSS/DSP/UFC/PDF/Lista_farmacie_sito_web_stato_20250101.pdf';
    const newerUrl = 'https://www4.ti.ch/fileadmin/DSS/DSP/UFC/PDF/Lista_farmacie_sito_web_stato_20261026.pdf';
    const calls: string[] = [];
    const fetchSource = vi.fn(async (url: string) => {
      calls.push(url);
      if (url === newerUrl) return Buffer.from('%PDF');
      throw Object.assign(new Error('HTTP 404'), { status: 404 });
    });
    const fetchDirectory = vi.fn(async () => (
      `<a href="${newerUrl}">current</a><a href="${olderUrl}">old</a>`
    ));

    await expect(fetchTicinoPdfDocument(fetchSource, fetchDirectory)).resolves.toEqual({
      buffer: Buffer.from('%PDF'),
      sourceUrl: newerUrl,
    });
    expect(calls).toEqual([
      TICINO_PHARMACY_PDF_URL,
      TICINO_PHARMACY_PDF_MIRROR_URL,
      TICINO_PHARMACY_PDF_CURRENT_URL,
      TICINO_PHARMACY_PDF_CURRENT_MIRROR_URL,
      newerUrl,
    ]);
  });

  it('fetches the four OFCT anagraphic regions sequentially as a secondary source', async () => {
    const calls: string[] = [];
    const fetchRegion = vi.fn(async (url: string) => {
      calls.push(url);
      return `<table id="tabella_lista_farmacie">
        <tr><td>Farmacia</td><td>Indirizzo</td><td>Località</td><td>Telefono</td></tr>
        <tr><td>${url.split('/')[3]}</td><td>Via Roma 1</td><td>6900  Lugano</td><td>+41 91 000 00 00</td></tr>
      </table>`;
    });

    const result = await fetchTicinoOfctCatalogue(fetchRegion, { delayMs: 0 });

    expect(calls).toEqual(OFCT_REGIONS.map((region) => region.url));
    expect(result.rows).toHaveLength(OFCT_REGIONS.length);
    expect(result.sourceRegions).toEqual(OFCT_REGIONS.map((region) => region.key));
    expect(result.rows.every((row) => row.sourceUrl.startsWith('https://www.ofct.ch/'))).toBe(true);
  });

  it('selects a unique official anagraphic row only from the matching duty region', () => {
    const region = OFCT_REGIONS.find(({ key }) => key === 'biasca-e-valli')!;
    const pharmacyId = pharmacyIdFromNameAndCity('Farmacia Blénio', 'Malvaglia');
    const exactRow = {
      name: 'Farmacia Blénio',
      address: 'Via Campagnora 12',
      postalCode: '6713',
      city: 'Malvaglia',
      sourceUrl: region.url,
    };
    const rows = selectTicinoDutyCatalogueSupplementRows([
      exactRow,
      { ...exactRow, name: 'Farmacia Blenio Centro' },
      { ...exactRow, sourceUrl: OFCT_REGIONS.find(({ key }) => key === 'luganese')!.url },
    ], [{
      pharmacyId,
      coverageName: region.name,
      sourceUrl: region.url,
      sourceType: 'official',
    }], [pharmacyId]);

    expect(pharmacyId).toBe('ti-farmacia-blenio-malvaglia');
    expect(rows).toEqual([exactRow]);
  });

  it('keeps missing or ambiguous official duty identities unresolved', () => {
    const region = OFCT_REGIONS.find(({ key }) => key === 'biasca-e-valli')!;
    const pharmacyId = 'ti-farmacia-blenio-malvaglia';
    const row = {
      name: 'Farmacia Blenio',
      address: 'Via Campagnora 12',
      postalCode: '6713',
      city: 'Malvaglia',
      sourceUrl: region.url,
    };
    const duty = {
      pharmacyId,
      coverageName: region.name,
      sourceUrl: region.url,
      sourceType: 'official',
    };

    expect(selectTicinoDutyCatalogueSupplementRows([row, row], [duty], [pharmacyId])).toEqual([]);
    expect(selectTicinoDutyCatalogueSupplementRows([row], [{
      ...duty,
      sourceUrl: OFCT_REGIONS.find(({ key }) => key === 'luganese')!.url,
    }], [pharmacyId])).toEqual([]);
    expect(selectTicinoDutyCatalogueSupplementRows([row], [{
      ...duty,
      sourceType: 'association',
    }], [pharmacyId])).toEqual([]);
  });

  it('merges OFCT recovery rows without dropping the preserved Locarnese portion', () => {
    const previousPharmacies = Array.from({ length: 200 }, (_, index) => ({
      id: `ti-previous-${index}`,
      name: `Farmacia ${index}`,
      address: `Via Roma ${index + 1}`,
      postalCode: '6900',
      city: 'Lugano',
      slug: `farmacia-${index}-lugano`,
      country: 'CH',
      canton: 'Ticino',
      sourceType: 'official',
      sourceUrl: index === 199 ? 'https://www4.ti.ch/locarnese.pdf' : TICINO_PHARMACY_PDF_URL,
    }));
    const snapshot = buildTicinoCatalogueSnapshot({
      parsed: { rows: [], warnings: [] },
      previous: { pharmacies: previousPharmacies, _fetchedAt: '2026-10-28T12:00:00.000Z' },
      fetchedAt: '2026-10-29T12:00:00.000Z',
      sourceError: 'primary PDF timeout',
      secondaryRows: [{
        name: 'Farmacia 0',
        address: 'Via Roma 1',
        postalCode: '6900',
        city: 'Lugano',
        phone: '+41 91 000 00 00',
        sourceUrl: 'https://www.ofct.ch/luganese/',
      }],
      secondarySourceRegions: ['luganese'],
      secondarySourceUrls: ['https://www.ofct.ch/luganese/'],
    });

    expect(snapshot.pharmacies).toHaveLength(200);
    expect(snapshot.pharmacies.find((pharmacy) => pharmacy.id === 'ti-previous-0')?.sourceUrl)
      .toBe('https://www.ofct.ch/luganese/');
    expect(snapshot.pharmacies.find((pharmacy) => pharmacy.id === 'ti-previous-0')?.phone)
      .toBe('+41 91 000 00 00');
    expect(snapshot.pharmacies.find((pharmacy) => pharmacy.id === 'ti-previous-199')?.sourceUrl)
      .toBe('https://www4.ti.ch/locarnese.pdf');
    expect(snapshot._preserved).toBe(true);
    expect(snapshot._sourceRegions).toEqual(OFCT_REGIONS.map((region) => region.url));
    expect(snapshot._sourceSecondary).toEqual(['https://www.ofct.ch/luganese/']);
    expect(snapshot._fetchedAt).toBe('2026-10-28T12:00:00.000Z');
  });

  it('does not publish OFCT rows that cannot be reconciled to the complete snapshot', () => {
    const previousPharmacies = Array.from({ length: 200 }, (_, index) => ({
      id: `ti-previous-${index}`,
      name: `Farmacia ${index}`,
      address: `Via Roma ${index + 1}`,
      postalCode: '6900',
      city: 'Lugano',
      slug: `farmacia-${index}-lugano`,
      country: 'CH',
      canton: 'Ticino',
      sourceType: 'official',
      sourceUrl: TICINO_PHARMACY_PDF_URL,
    }));

    const snapshot = buildTicinoCatalogueSnapshot({
      parsed: { rows: [], warnings: [] },
      previous: { pharmacies: previousPharmacies, _fetchedAt: '2026-10-28T12:00:00.000Z' },
      fetchedAt: '2026-10-29T12:00:00.000Z',
      sourceError: 'primary PDF timeout',
      secondaryRows: [{
        name: 'Farmacia non riconciliata',
        address: 'Via Nuova 99',
        postalCode: '6900',
        city: 'Lugano',
        sourceUrl: 'https://www.ofct.ch/luganese/',
      }],
      secondarySourceUrls: ['https://www.ofct.ch/luganese/'],
    });

    expect(snapshot.pharmacies).toHaveLength(previousPharmacies.length);
    expect(snapshot.pharmacies.some((pharmacy) => pharmacy.name === 'Farmacia non riconciliata')).toBe(false);
  });
});
