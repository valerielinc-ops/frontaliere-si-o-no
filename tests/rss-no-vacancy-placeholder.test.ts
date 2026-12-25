// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchAllCareersJobs } from '../scripts/lib/careers-job-parser.mjs';

// #23363: the Le Patron category with no opening answered with a notice item,
// which the parser counted as 1/1 broken vacancies and failed the crawler.
const feed = (item: string) => `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>Jobs</title>${item}</channel></rss>`;
const notice = '<item><title>Derzeit sind keine Stellen verfügbar</title>'
  + '<description>Schauen Sie später wieder vorbei.</description>'
  + '<guid isPermaLink="false">0</guid><link>https://careers.orior.ch</link></item>';

const serve = (xml: string) => vi.stubGlobal('fetch', vi.fn(async () => new Response(xml, { status: 200 })));

describe('empty SuccessFactors RSS board', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('reads the notice item as no vacancy, like an empty channel', async () => {
    serve(feed(notice));
    await expect(fetchAllCareersJobs()).resolves.toEqual([]);
  });

  it('still fails a feed whose only vacancy is broken', async () => {
    serve(feed(notice.replace('<guid isPermaLink="false">0</guid>', '<guid isPermaLink="false">1434</guid>')));
    await expect(fetchAllCareersJobs()).rejects.toThrow(/drop-ratio/);
  });
});
