import { expect, it } from 'vitest';
import { loadSpec, runSpecInProduction } from '../scripts/lib/prospector/spec-crawler.mjs';

it('discovers Personio vacancies and publishes only the Swiss vacancy', async () => {
  const origin = 'https://nishcom.jobs.personio.de';
  const swissUrl = origin + '/job/900001';
  const foreignUrl = origin + '/job/900002';
  const posting = (url: string, locality: string, country: string) => {
    const data = {
      '@context': 'https://schema.org',
      '@type': 'JobPosting',
      url,
      title: 'Technische Fachkraft',
      description: 'Die Fachkraft prüft technische Anlagen, plant Wartungsarbeiten und dokumentiert Reparaturen zusammen mit dem Betriebsteam. Weitere Aufgaben sind die Koordination der Materialbeschaffung, die Betreuung neuer Mitarbeitender und die Vorbereitung regelmässiger Sicherheitsprüfungen. Wir erwarten eine abgeschlossene technische Ausbildung sowie Erfahrung in der Wartung mechanischer Systeme. Der Einsatz erfolgt vor Ort im Werk mit geregelten Arbeitszeiten und einer strukturierten Einarbeitung.',
      hiringOrganization: { '@type': 'Organization', name: 'nishcom' },
      jobLocation: {
        '@type': 'Place',
        address: { '@type': 'PostalAddress', addressLocality: locality, addressCountry: country },
      },
    };
    return `<script type="application/ld+json">${JSON.stringify(data)}</script>`;
  };
  const pages = new Map([
    [origin + '/robots.txt', 'User-agent: *\nAllow: /'],
    [origin + '/', '<a href="/job/900001">Technische Fachkraft</a><a href="/job/900002">Technische Fachkraft</a>'],
    [swissUrl, posting(swissUrl, 'Langenthal', 'CH')],
    [foreignUrl, posting(foreignUrl, 'Berlin', 'DE')],
  ]);
  const visited = new Set<string>();
  const rows = await runSpecInProduction(loadSpec('nishcom'), {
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
    addressLocality: 'Langenthal',
    canton: 'BE',
  })]);
});
