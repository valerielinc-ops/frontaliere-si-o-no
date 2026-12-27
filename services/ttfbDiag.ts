/**
 * Why a first byte was slow, on registered `ui_interaction` dimensions (same
 * constraint as services/webVitalsAttribution.ts). Its own `page` value and
 * `ttfb:` prefix keep these events out of that module's reader.
 *
 * `component` = edge cache state the locale router publishes as
 * `Server-Timing: fte-cache`, `action` = longest phase of the TTFB (`wait` =
 * everything before DNS, redirects included).
 *
 * The navigation URL of an email link carries the address and the sign-in code:
 * only the presence of a query leaves this module, never the URL.
 */

export const TTFB_DIAG_PAGE = 'web_vitals_ttfb';

type TtfbAttribution = {
  waitingDuration?: number;
  dnsDuration?: number;
  connectionDuration?: number;
  requestDuration?: number;
  navigationEntry?: {
    name: string;
    serverTiming?: ReadonlyArray<{ name: string; description: string }>;
  };
};

/** The `ui_interaction` parameters of a TTFB that is not `good`, else `null`. Never throws. */
export function buildTtfbDiagEvent(metric: { name: string; rating: string; attribution?: unknown }) {
  if (metric.name !== 'TTFB' || metric.rating === 'good') return null;
  try {
    const a = (metric.attribution ?? {}) as TtfbAttribution;
    const nav = a.navigationEntry;
    if (!nav) return null;
    const state = nav.serverTiming?.find((e) => e.name === 'fte-cache')?.description ?? '';
    const cache = /^[a-z0-9]{1,16}$/.test(state) ? state : 'unknown';
    const phases: Array<[string, number]> = [
      ['wait', a.waitingDuration || 0],
      ['conn', (a.dnsDuration || 0) + (a.connectionDuration || 0)],
      ['server', a.requestDuration || 0],
    ];
    const [phase] = phases.sort((x, y) => y[1] - x[1])[0];
    const query = nav.name.includes('?') ? 'q1' : 'q0';
    return {
      page: TTFB_DIAG_PAGE,
      section: 'ttfb',
      component: cache,
      action: phase,
      cta_id: `${TTFB_DIAG_PAGE}.${cache}.${phase}`,
      details: `ttfb:${cache}:${phase}:${query}`,
    };
  } catch {
    return null;
  }
}
