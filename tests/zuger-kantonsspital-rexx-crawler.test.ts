import { afterEach, expect, it, vi } from 'vitest';
import { fetchAllZugerKantonsspitalJobs } from '../scripts/lib/zuger-kantonsspital-job-parser.mjs';

const url = 'https://jobs.zgks.ch/Koch-Koechin-80-100-de-j923.html';
const title = 'Koch / Köchin 80 - 100%';
const workplace = 'Zudem erwartet Sie ein professionelles und innovatives Arbeitsumfeld an zentraler Lage, in unmittelbarer N&auml;he des Bahnhofs Baar und des Autobahnanschlusses (30 Min. Z&uuml;rich, 20 Min. Luzern).';

afterEach(() => vi.unstubAllGlobals());

it.each([
  [workplace, true],
  ['Unser Team bietet ein vielseitiges Arbeitsumfeld. Der Bahnhof Baar ist in der Region bekannt.', false],
] as const)('uses only an explicit workplace statement in the vacancy text (%s)', async (text, hasWorkplace) => {
  const posting = {
    '@context': 'https://schema.org',
    '@type': 'JobPosting',
    title,
    description: `<h2>Ihre Aufgaben</h2><p>Sie bereiten gemeinsam mit dem Küchenteam Mahlzeiten für stationäre Patienten zu und sorgen für die Einhaltung der Hygienevorschriften.</p>
      <h2>Unser Angebot</h2><p>Wir bieten eine sorgfältige Einarbeitung und eine verantwortungsvolle Tätigkeit in einem kollegialen Team. ${text}</p>`,
  };
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => new Response(
    String(input) === url
      ? `<h1>${title}</h1><script type="application/ld+json">${JSON.stringify(posting)}</script>`
      : `<div class="joboffer_container" onclick="window.location.href='${url}'"><a href="${url}">${title}</a></div>`,
  )));

  const jobs = fetchAllZugerKantonsspitalJobs();
  if (hasWorkplace) {
    await expect(jobs).resolves.toMatchObject([{ location: 'Baar', canton: 'ZG', postalCode: '' }]);
  } else {
    await expect(jobs).rejects.toThrow('excluded=1/1, valid=0');
  }
});
