// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchAllStadtZuerichJobs } from '../scripts/lib/stadt-zuerich-job-parser.mjs';

// #23363: www.stadt-zuerich.ch stopped answering the crawler VM and no source
// held a vacancy text; one request per reference ran into the group watchdog.
const tile = (n: number) => `<li class="job-tile job-id-${n} job-row" data-url="/job/${n}/${n}/">`
  + `<a class="jobTitle-link" href="/job/${n}/${n}/">Mitarbeiter*in ${n}</a>`
  + `<div id="job-${n}-desktop-section-adcode-value">${50000 + n}</div></li>`;

describe('Stadt Zürich: a source that never answers', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('is left after a few requests and the run fails without publishing', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const calls = { official: 0, successFactors: 0 };
    vi.stubGlobal('fetch', vi.fn(async (input: string) => {
      const url = String(input);
      if (url.startsWith('https://jobs.stadt-zuerich.ch/search/')) {
        const first = /startrow=0$/.test(url);
        return new Response(first ? `<ul>${Array.from({ length: 40 }, (_, i) => tile(i + 1)).join('')}</ul>` : '<ul></ul>');
      }
      if (url.startsWith('https://career2.successfactors.eu/')) {
        calls.successFactors += 1;
        return new Response('<html><head><title>Sign In</title></head></html>');
      }
      if (/job-detailseite\.\d+\.html$/.test(url)) calls.official += 1;
      throw new TypeError('fetch failed');
    }));
    const portal = vi.fn(async () => ({ html: '', descriptionHtml: '' }));

    await expect(fetchAllStadtZuerichJobs({
      fetchCurrentDetailPage: portal,
      fetchCurrentOfficialIndexPage: async () => '',
    })).rejects.toThrow(/no vacancy text/);
    expect(calls.official).toBe(5);
    expect(calls.successFactors).toBeLessThanOrEqual(25);
    expect(portal).toHaveBeenCalledTimes(25);
  }, 60_000);
});
