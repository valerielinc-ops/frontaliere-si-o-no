import { expect, it } from 'vitest';
import { loadSpec, runSpecInProduction } from '../scripts/lib/prospector/spec-crawler.mjs';

it('discovers PRODYNA RSS vacancies and publishes only the Swiss vacancy', async () => {
  const origin = 'https://www.prodyna.com';
  const swissUrl = origin + '/jobs/technik-basel';
  const foreignUrl = origin + '/jobs/technik-berlin';
  const posting = (url: string, locality: string, country: string) => {
    const data = {
      '@context': 'https://schema.org',
      '@type': 'JobPosting',
      url,
      title: 'Technische Fachkraft',
      description: 'Die Fachkraft prüft technische Anlagen, plant Wartungsarbeiten und dokumentiert Reparaturen zusammen mit dem Betriebsteam. Weitere Aufgaben sind die Koordination der Materialbeschaffung, die Betreuung neuer Mitarbeitender und die Vorbereitung regelmässiger Sicherheitsprüfungen. Wir erwarten eine abgeschlossene technische Ausbildung sowie Erfahrung in der Wartung mechanischer Systeme. Der Einsatz erfolgt vor Ort im Werk mit geregelten Arbeitszeiten und einer strukturierten Einarbeitung.',
      hiringOrganization: { '@type': 'Organization', name: 'PRODYNA' },
      jobLocation: {
        '@type': 'Place',
        address: { '@type': 'PostalAddress', addressLocality: locality, addressCountry: country },
      },
    };
    return `<script type="application/ld+json">${JSON.stringify(data)}</script>`;
  };
  const pages = new Map([
    [origin + '/robots.txt', 'User-agent: *\nAllow: /'],
    [origin + '/jobs/rss.xml', `<rss version="2.0"><channel>
      <title>Karriere</title><link>${origin}</link><description>Aktuelle Stellen</description>
      <item><title>Technische Fachkraft</title><link>${swissUrl}</link></item>
      <item><title>Technische Fachkraft</title><link>${foreignUrl}</link></item>
    </channel></rss>`],
    [swissUrl, posting(swissUrl, 'Basel', 'CH')],
    [foreignUrl, posting(foreignUrl, 'Berlin', 'DE')],
  ]);
  const visited = new Set<string>();
  const rows = await runSpecInProduction(loadSpec('prodyna-com'), {
    fetchImpl: async (url: string) => {
      visited.add(url);
      const html = pages.get(url);
      return new Response(html ?? '', { status: html ? 200 : 404 });
    },
    lookupImpl: async () => [{ address: '93.184.216.34', family: 4 }],
    sleepImpl: async () => {},
    retries: 0,
    disableWafProxy: true,
  });

  expect(visited).toContain(swissUrl);
  expect(visited).toContain(foreignUrl);
  expect(rows).toEqual([expect.objectContaining({
    url: swissUrl,
    title: 'Technische Fachkraft',
    addressLocality: 'Basel',
    canton: 'BS',
  })]);
});

it.each([
  ['truncated XML', '<rss><channel><item>'],
  ['unproved empty feed', '<rss><channel><title>Karriere</title></channel></rss>'],
  ['foreign host', '<rss><channel><item><title>Technik</title><link>https://example.com/jobs/technik</link></item></channel></rss>'],
])('rejects %s without publishing a partial or empty snapshot', async (_label, body) => {
  const rows = runSpecInProduction(loadSpec('prodyna-com'), {
    fetchImpl: async (url: string) => new Response(
      url.endsWith('/robots.txt') ? 'User-agent: *\nAllow: /' : body,
    ),
    lookupImpl: async () => [{ address: '93.184.216.34', family: 4 }],
    sleepImpl: async () => {},
    retries: 0,
    disableWafProxy: true,
  });

  await expect(rows).rejects.toMatchObject({ specListingFailure: true });
});
