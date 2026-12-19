import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchAllAarrehaSchinznachJobs } from '../scripts/lib/aarreha-schinznach-job-parser.mjs';

const row = (n: number) => `<li class="ts-offer-list-item" onclick="location.href='/stelle/posto-${n}.aspx';"><a class="ts-offer-list-item__title-link">Pflegefachperson ${n}</a><span data-reference="ref-${n}"></span><ul class="ts-offer-list-item__description"><li>Pflege</li><li>Schinznach-Bad</li></ul></li>`;

function stubListing(pages: Record<number, string>) {
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = input instanceof Request ? input.url : String(input);
    const page = Number(url.match(/&page=(\d+)/)?.[1] || 1);
    return new Response(pages[page] ?? '', { status: 200, headers: { 'content-type': 'text/html' } });
  }));
}

afterEach(() => { vi.unstubAllGlobals(); });

describe('aarReha Talentsoft declared total', () => {
  it('rejects a first page that declares offers but parses none', async () => {
    stubListing({ 1: '<title>10 Stellenangebote, Seite 1</title><main>markup changed</main>' });
    await expect(fetchAllAarrehaSchinznachJobs()).rejects.toThrow(/parsed 0 rows with 0\/10 declared/);
  });

  it('rejects a snapshot that ends before the declared total is fetched', async () => {
    stubListing({ 1: `<title>2 Stellenangebote, Seite 1</title>${row(1)}`, 2: '' });
    await expect(fetchAllAarrehaSchinznachJobs()).rejects.toThrow(/1\/2 declared/);
  });
});
