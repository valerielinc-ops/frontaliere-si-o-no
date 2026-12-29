/**
 * Public names of the official road-traffic sources. The collector stores the
 * ids of `scripts/lib/official-traffic-sources.mjs`; a page prints the name.
 */
export const OFFICIAL_TRAFFIC_SOURCE_NAMES: Readonly<Record<string, string>> = {
  'ch-astra-traffic-lights': 'ASTRA',
  'ch-fedro-datex': 'ASTRA',
  'fr-atmb-bulletin': 'ATMB',
  'fr-bison-qtv': 'Bison Futé',
  'it-autostrade-a9': 'Autostrade per l’Italia',
  'it-cciss': 'CCISS',
};

/** «Autostrade per l’Italia, CCISS» from the stored comma-separated ids; an unknown id is left out.
 * `build-plugins/borderWaitHydrationScript.ts` carries the browser copy of this function. */
export function officialTrafficSourceNames(ids: string | null | undefined): string {
  const names = (ids ?? '').split(',').map((id) => OFFICIAL_TRAFFIC_SOURCE_NAMES[id.trim()]).filter(Boolean);
  return [...new Set(names)].join(', ');
}
