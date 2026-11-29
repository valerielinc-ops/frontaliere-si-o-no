// Request matrix of the "mirror off is identical to the cutoff Worker" proof.
// Plain JS on purpose: the same file runs against the Worker at the base commit
// (to write tests/fixtures/shard-mirror-off-parity.json) and against this one.
import { createHash } from 'node:crypto';

const APEX = 'https://frontaliereticino.ch';
const NOW = { before: Date.parse('2026-11-30T12:00:00Z'), after: Date.parse('2026-12-07T00:00:00Z') };
const SITE_NOT_FOUND = '<html><head><title>Site not found &middot; GitHub Pages</title></head>'
  + "<body><p><strong>There isn't a GitHub Pages site here.</strong></p></body></html>";
export const BASELINE_PATHS = ["/", "/articoli-frontaliere/", "/articoli-svizzera/", "/articoli-vaud/", "/cerca-lavoro-ticino/", "/cerca-lavoro-uri/", "/cerca-lavoro-uri/il-fisioterapista-m-f-d-70-100-kantonsspital-uri-altdorf/", "/cerca-lavoro-vallese/", "/cerca-lavoro-vallese/autista-addetto-raccolta-dati-a-chalais-svizzera-tsmg-chalais/", "/cerca-lavoro-vallese/autisti/", "/cerca-lavoro-vallese/cuoco-a-al-100-il-peperoncino-uvrier-sarl-uvrier-2c3d0e1f/", "/cerca-lavoro-vallese/educatore-trice-sociale-o-maestro-a-socioprofessionale-declics-declencheurs-d-avenirs-sarl-sion-8d410528/", "/cerca-lavoro-vallese/enseignant-d-italien-m-w-d-ecole-club-de-martigny-ecole-club-migros-martigny-quz1fm/", "/cerca-lavoro-vallese/ernen/", "/cerca-lavoro-vallese/responsabile-di-ristorante-con-mansioni-di-cuoco-a-coop-genossenschaft-visp/", "/cerca-lavoro-vallese/venditore-venditore-m-f-d-20-40-lidl-svizzera-visp/", "/cerca-lavoro-vaud/", "/cerca-lavoro-vaud/igienista-dentale-40-60-clinica-di-vevey-gare-ardentis-vevey/", "/de/grenzgaenger-artikel/", "/de/jobs-im-wallis/", "/de/jobs-im-wallis/servicemonteur-in-luftung-klima-equans-brig-glis/", "/de/jobs-im-wallis/swc-way-up-employee-learning-services-und-administration-wallis-fr-la-poste-suisse-sion/", "/de/jobs-in-der-waadt/", "/de/jobs-in-uri/", "/de/schweiz-artikel/", "/en/cross-border-articles/", "/en/find-jobs-uri/", "/en/find-jobs-valais/", "/en/find-jobs-valais/assistant-manager-assistant-manager-h-f-d-80-lidl-svizzera-conthey/", "/en/find-jobs-vaud/", "/en/find-jobs-vaud/assistant-manager-m-f-d-80-100-payerne-lidl-svizzera-payerne/", "/en/find-jobs-vaud/food-non-food-seller-m-f-otto-s-ag-lausanne/", "/en/find-jobs-vaud/manor-collaborateur-trice-vente-accessoires-dames-60-vevey-collaborateurtrice-vente-accessoires/", "/en/find-jobs-vaud/swc-way-up-employee-learning-services-and-administration-vaud-la-poste-suisse-daillens/", "/en/swiss-articles/", "/fr/articles-frontalier/", "/fr/articles-frontalier/naspi-disoccupazione-frontalieri/", "/fr/articles-suisse/", "/fr/trouver-emploi-uri/", "/fr/trouver-emploi-valais/", "/fr/trouver-emploi-valais/aider-les-vendeurs-de-biens-sportifs-otto-s-ag-gamsen-brig/", "/fr/trouver-emploi-valais/assistant-e-en-soins-et-sante-communautaire-assc-clinique-cic-clarens/", "/fr/trouver-emploi-valais/crew-mcdonald-s-switzerland-martigny/", "/fr/trouver-emploi-valais/galenica-amavita-assistant-e-en-pharmacie-cfc-sierre/", "/fr/trouver-emploi-valais/galenica-amavita-assistant-e-en-pharmacie-cfc-verbier/", "/fr/trouver-emploi-valais/infirmier-ere-diplome-e-a-80-100-tertianum-nendaz/", "/fr/trouver-emploi-valais/pflegefachmann-frau-stationsleiterin-luzerner-hohenklinik-montana-crans-montana/", "/fr/trouver-emploi-valais/sante-professionnelle-efz-hopital-du-valais-brig/", "/fr/trouver-emploi-vaud/", "/fr/trouver-emploi-vaud/collaborateur-chaine-vente-parfumerie-60-manor-ag-vevey/", "/fr/trouver-emploi-vaud/gestionnaire-communautaire-nestle-lausanne/", "/fr/trouver-emploi-vaud/gestionnaire-des-communications-contenu-et-redaction-nestle-vevey-ch/", "/fr/trouver-emploi-vaud/responsable-mondial-de-la-communication-medicale-nestle-vevey-ch/"];

function prefixesOf(worker) {
  return Object.values(worker.OFFLINE_SECTION_PREFIXES).flat();
}

export function matrixOf(worker) {
  const requests = [];
  for (const prefix of prefixesOf(worker)) {
    requests.push(['GET', `${prefix}/`], ['GET', prefix], ['GET', `${prefix}.html`], ['GET', `${prefix}/x/y/`],
      ['GET', `${prefix}/x/1150`], ['GET', `${prefix}/unternehmen-globex/`], ['HEAD', `${prefix}/`], ['POST', `${prefix}/`]);
  }
  for (const path of BASELINE_PATHS) requests.push(['GET', path]);
  requests.push(['GET', '/de/jobs-im-wallis/known-job/1150'], ['GET', '/de/jobs-im-wallis/gone-job/'],
    ['GET', '/de/grenzgaenger-artikel/articolo/'], ['GET', '/cerca-lavoro-uri/'], ['GET', '/cerca-lavoro-uri/%C3%A9/']);
  return requests;
}

/**
 * Runs the matrix against `worker`. `pointerMode` shapes the CDN answer for
 * /edge/shard-mirror/_pointers/*: 'absent' (404) or 'off'. Returns one record per
 * request and per time point; shard-mirror requests are reported apart so the
 * comparison with the base commit can ignore the pointer reads.
 */
export async function collectParity(worker, { pointerMode = 'absent' } = {}) {
  const realNow = Date.now;
  const realFetch = globalThis.fetch;
  const realCaches = globalThis.caches;
  const calls = [];
  globalThis.caches = { default: { match: async () => undefined, put: async () => {} } };
  globalThis.fetch = async (input) => {
    const url = new URL(typeof input === 'string' ? input : input.url);
    calls.push(url.href);
    if (url.hostname.startsWith('origin-')) return new Response(SITE_NOT_FOUND, { status: 404 });
    if (url.hostname === 'cdn.frontaliereticino.ch') {
      const pointer = url.pathname.match(/^\/edge\/shard-mirror\/_pointers\/(.+)\.json$/);
      if (pointer && pointerMode === 'off') return Response.json({ version: 1, unit: pointer[1], status: 'off' });
      if (url.pathname === '/cdn-build-id.txt') return new Response('1001', { status: 200 });
      if (url.pathname.includes('/job-canon/')) {
        return Response.json({ 'known-job': { de: '/de/jobs-im-wallis' }, 'gone-job': { de: '/de/jobs-im-wallis' } });
      }
      return new Response('absent', { status: 404 });
    }
    return new Response(`apex:${url.pathname}`, { status: 200 });
  };
  const records = [];
  try {
    for (const [label, when] of Object.entries(NOW)) {
      Date.now = () => when;
      for (const [method, path] of matrixOf(worker)) {
        calls.length = 0;
        worker.resetSectionTreeLayoutCacheForTests?.();
        worker.__resetCorpusRegistryForTests?.();
        worker.resetShardMirrorForTests?.();
        const response = await worker.default.fetch(new Request(`${APEX}${path}`, { method }), {}, { waitUntil() {} });
        const body = Buffer.from(await response.arrayBuffer());
        const headers = {};
        for (const name of ['location', 'cache-control', 'retry-after', 'content-type', 'content-language', 'x-frontaliere-offline-section']) {
          const value = response.headers.get(name);
          if (value !== null) headers[name] = value;
        }
        records.push({
          when: label, method, path, status: response.status, headers,
          bodySha256: createHash('sha256').update(body).digest('hex'),
          fetched: calls.filter((href) => !href.includes('/edge/shard-mirror/')),
          mirrorFetches: calls.filter((href) => href.includes('/edge/shard-mirror/')).length,
        });
      }
    }
  } finally {
    Date.now = realNow;
    globalThis.fetch = realFetch;
    globalThis.caches = realCaches;
  }
  return records;
}
