import { afterEach, describe, expect, it, vi } from 'vitest';
import { isAuthoritativeEmptySnapshot } from '../scripts/lib/authoritative-empty-snapshot.mjs';
import { fetchAllProSenectuteTiJobs } from '../scripts/lib/prosenectute-ti-job-parser.mjs';

const listing = '<h1>Offerte di lavoro</h1><p>I presenti concorsi restano aperti anche in assenza di un effettivo fabbisogno di personale.</p>';

afterEach(() => vi.unstubAllGlobals());

describe('Vuoto dalla pagina Pro Senectute Ticino', () => {
  it.each([
    [listing, true],
    [`${listing}<a href="/info.pdf">Informazioni</a>`, true],
    [`${listing}<a class="nuovo" href='/bando.pdf?download=1'>Concorso generale</a>`, false],
    [`${listing}<a href='/concorso.pdf'><span>Scarica</span></a>`, false],
    ['<h1>Offerte di lavoro</h1>', false],
  ])('richiede una pagina riconosciuta e senza PDF di concorso', async (html, expected) => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(html)));
    expect(isAuthoritativeEmptySnapshot(await fetchAllProSenectuteTiJobs())).toBe(expected);
  });
});
