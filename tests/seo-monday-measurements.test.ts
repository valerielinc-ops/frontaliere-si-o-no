import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { aggregateRows, collectMondayMeasurements, mondayOf, recentHubLinks, summarizeRecentInspections, weekMarker } from '../scripts/lib/seo-monday-gsc.mjs';

describe('misure SEO del lunedì', () => {
  it('riusa la settimana ISO del run per ogni tentativo, anche a cavallo d’anno', () => {
    const createdAt = '2020-12-31T07:12:00Z';
    expect(weekMarker(createdAt)).toBe('<!-- seo-monday:2020-W53 -->');
    expect(weekMarker('2021-01-03T23:59:59Z')).toBe(weekMarker(createdAt));
    expect(weekMarker('2021-01-04T00:00:00Z')).toBe('<!-- seo-monday:2021-W01 -->');
    expect(mondayOf('2021-01-03')).toBe('2020-12-28');
  });

  it('pesa la posizione per impressioni e distingue dati assenti, zero osservato e righe invalide', () => {
    expect(aggregateRows([{ clicks: 1, impressions: 5, position: 2 }, { clicks: 2, impressions: 10, position: 8 }]))
      .toMatchObject({ status: 'ok', value: { clicks: 3, impressions: 15, ctr: 0.2, position: 6, observedRows: 2 } });
    expect(aggregateRows([])).toEqual({ status: 'missing', reason: 'no_rows_returned', value: null });
    expect(aggregateRows([{ clicks: 0, impressions: 0, position: 0 }]))
      .toMatchObject({ status: 'ok', value: { clicks: 0, impressions: 0, ctr: null, position: null } });
    expect(aggregateRows([{ clicks: 4, impressions: 2, position: 1 }])).toMatchObject({ status: 'error', value: null });
  });

  it('campiona URL canoniche distinte, anche da href non quotati, senza includere hub e host esterni', () => {
    const root = 'https://frontaliereticino.ch';
    const hub = root + '/cerca-lavoro-ticino/da-ieri/';
    const job = '/cerca-lavoro-ticino/addetto-alla-produzione-meccanica-a-lugano-abcd1234/';
    const html = [
      `<a href=${job}>Annuncio</a>`, `<a href="${root}${job}">Duplicato</a>`,
      `<a href='${job}?source=feed'>Variante</a>`, `<a href="https://example.org${job}">Esterno</a>`,
      '<a href="/cerca-lavoro-ticino/da-ieri/">Hub</a>',
      '<link href="/cerca-lavoro-ticino/annuncio-non-collegato-alla-pagina-abcd1234/">',
      '<a data-href="/cerca-lavoro-ticino/annuncio-non-collegato-alla-pagina-abcd1234/">Attributo dati</a>',
    ].join('');
    expect([...recentHubLinks(html, hub)]).toEqual([root + job]);
  });

  it('conserva un report leggibile quando la credenziale non è disponibile', async () => {
    const result = await collectMondayMeasurements({ token: null, asOf: '2026-12-21' });
    expect(result.windows).toEqual({ status: 'error', reason: 'credentials_unavailable', value: null });
    expect(result.recentJobs).toEqual(result.windows);
    expect(result.r3).toMatchObject({ expectedUrls: 268, verifiedDenominator: null, value: null });
  });

  it('conta solo i verdetti di indicizzazione determinati', () => {
    const richResultsResult = { detectedItems: [{ richResultType: 'Job Postings' }] };
    const row = (verdict?: string) => ({ status: 'ok', value: { indexStatusResult: { verdict }, richResultsResult } });
    const unknown = [row('VERDICT_UNSPECIFIED'), row('PARTIAL'), row('FUTURE_VALUE'), row()];
    const result = summarizeRecentInspections(120, [
      row('PASS'),
      { status: 'ok', value: { indexStatusResult: { verdict: 'FAIL' } } },
      { status: 'ok', value: { indexStatusResult: { verdict: 'NEUTRAL' } } },
      ...unknown,
      { status: 'error', reason: 'quota', value: null },
    ]);
    expect(result).toEqual({ status: 'partial', value: { linkedOnHubs: 120, sampled: 8, inspected: 3,
      indexed: 1, withJobPostingRich: 1, failures: { inspection_verdict_undetermined: 4, quota: 1 } } });
    expect(summarizeRecentInspections(120, unknown)).toEqual({
      status: 'missing', reason: 'inspection_verdict_undetermined',
      value: { linkedOnHubs: 120, sampled: 4, inspected: 0, indexed: null, withJobPostingRich: null,
        failures: { inspection_verdict_undetermined: 4 } },
    });
  });

  it('consegna solo da schedule, filtra tutte le pagine dei commenti e scrive con un job separato', () => {
    const workflow = readFileSync(new URL('../.github/workflows/seo-monday-measurements.yml', import.meta.url), 'utf8');
    expect(workflow).toContain("cron: '12 7 * * 1'");
    expect(workflow).toContain('gh api --paginate');
    expect(workflow).toContain('.user.login == "github-actions[bot]"');
    expect(workflow).toContain('.body | startswith($marker + "\\n")');
    const [collector, delivery] = workflow.split(/^  deliver:$/m);
    expect(collector).toContain('actions/runs/$GITHUB_RUN_ID" --jq .created_at');
    expect(collector).toContain('options+=(--dry-run)');
    expect(collector).not.toContain('issues: write');
    const commentRetention = collector.match(/name: seo-monday-comment-[^\n]+[\s\S]*?retention-days: (\d+)/)?.[1];
    expect(Number(commentRetention)).toBeGreaterThanOrEqual(30);
    expect(delivery).toContain("if: github.event_name == 'schedule'");
    expect(delivery).toContain('if [[ "$existing" == 0 ]]');
    expect(delivery).toContain('issues: write');
  });
});
