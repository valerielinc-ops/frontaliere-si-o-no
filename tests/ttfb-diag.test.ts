import { describe, expect, it } from 'vitest';

import { buildTtfbDiagEvent, TTFB_DIAG_PAGE } from '@/services/ttfbDiag';
import { CWV_ATTRIBUTION_DETAILS_PREFIX, CWV_ATTRIBUTION_PAGE } from '@/services/webVitalsAttribution';

const EMAIL_URL = 'https://frontaliereticino.ch/cerca-lavoro-svizzera/?utm_source=job_alert&ne=candidate%40example.test&ac=synthetic-code';

function ttfb(attribution: Record<string, unknown>, rating = 'poor') {
  return { name: 'TTFB', rating, attribution };
}

function navigation(name: string, state?: string) {
  return { name, serverTiming: state ? [{ name: 'cfL4', description: 'x' }, { name: 'fte-cache', description: state }] : [] };
}

describe('buildTtfbDiagEvent', () => {
  it('reports the cache state and the longest phase of a slow TTFB', () => {
    expect(buildTtfbDiagEvent(ttfb({
      waitingDuration: 40, dnsDuration: 30, connectionDuration: 60, requestDuration: 900,
      navigationEntry: navigation('https://frontaliereticino.ch/', 'miss'),
    }))).toEqual({
      page: TTFB_DIAG_PAGE,
      section: 'ttfb',
      component: 'miss',
      action: 'server',
      cta_id: `${TTFB_DIAG_PAGE}.miss.server`,
      details: 'ttfb:miss:server:q0',
    });
  });

  it('names redirects `wait` and never lets the navigation URL out', () => {
    const event = buildTtfbDiagEvent(ttfb({
      waitingDuration: 1200, requestDuration: 80, navigationEntry: navigation(EMAIL_URL, 'hit'),
    }, 'needs-improvement'))!;
    expect(event).toMatchObject({ component: 'hit', action: 'wait', details: 'ttfb:hit:wait:q1' });
    expect(JSON.stringify(event)).not.toMatch(/https|candidate|example\.test|synthetic-code|job_alert|svizzera/);
  });

  it('says `unknown` without the header or with an unexpected value', () => {
    for (const state of [undefined, 'HIT "x"']) {
      expect(buildTtfbDiagEvent(ttfb({ connectionDuration: 900, navigationEntry: navigation('https://x.test/', state) })))
        .toMatchObject({ component: 'unknown', action: 'conn' });
    }
  });

  it('is silent for a good TTFB, another metric or a restore with no navigation entry', () => {
    const attribution = { requestDuration: 900, navigationEntry: navigation('https://x.test/') };
    expect(buildTtfbDiagEvent(ttfb(attribution, 'good'))).toBeNull();
    expect(buildTtfbDiagEvent({ name: 'LCP', rating: 'poor', attribution })).toBeNull();
    expect(buildTtfbDiagEvent(ttfb({ requestDuration: 900 }))).toBeNull();
  });

  it('stays outside the CLS/INP attribution reader', () => {
    const event = buildTtfbDiagEvent(ttfb({ requestDuration: 900, navigationEntry: navigation('https://x.test/', 'r2') }))!;
    expect(event.cta_id.startsWith(`${CWV_ATTRIBUTION_PAGE}.`)).toBe(false);
    expect(event.details.startsWith(CWV_ATTRIBUTION_DETAILS_PREFIX)).toBe(false);
  });
});
