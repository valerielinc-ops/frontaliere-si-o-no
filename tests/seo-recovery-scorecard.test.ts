import { describe, expect, it, vi } from 'vitest';
import { collectScorecard, compareMeasurements, recoveryTargets } from '../scripts/seo-recovery-scorecard.mjs';
import { shiftGscDay } from '../scripts/lib/gsc-final-window.mjs';

const windowEnding = (end: string) => ({ start: shiftGscDay(end, -27), end });
const metrics = (clicks: number, impressions = clicks * 10) => ({ clicks, impressions, ctr: 0.1, position: 2 });
const period = (n = 1) => ({
  property: metrics(n), jobListing: metrics(n), pageRows: [] as Array<ReturnType<typeof metrics> & {page:string}>, domainQueries: [] as Array<ReturnType<typeof metrics> & {query:string}>, pageQueries: [],
});
describe('SEO recovery plan', () => {
  it('uses the lost click volume as the denominator and preserves deterioration or overshoot', () => {
    expect(recoveryTargets(42658)).toMatchObject({ recoveredFraction: 0, day60Clicks: 49051, day90Clicks: 55444 });
    expect(recoveryTargets(68230).recoveredFraction).toBe(1);
    expect(recoveryTargets(1).recoveredFraction).toBeLessThan(0);
    expect(recoveryTargets(69000).recoveredFraction).toBeGreaterThan(1);
    expect(() => recoveryTargets(null)).toThrow();
  });
  it('distinguishes a page transfer from growth of the domain for the same query', () => {
    const one = period(), two = period();
    const page = 'https://frontaliereticino.ch/calcola-stipendio/', query = 'simulazione tasse nuovi frontalieri';
    one.pageRows = [{ page, ...metrics(20) }]; two.pageRows = [{ page, ...metrics(80) }];
    one.domainQueries = [{ query, ...metrics(100) }]; two.domainQueries = [{ query, ...metrics(100) }];
    const delta = compareMeasurements(one, two);
    expect(delta.pages['/calcola-stipendio/'].clicks).toBe(60);
    expect(delta.domainQueries[query].clicks).toBe(0);
    expect(delta.pages['/']).toBeNull();
  });
  it('treats omitted current or prior jobListing/page rows as zero when the other period had data, keeping omitted queries null', () => {
    const one = period(), two = period();
    one.jobListing = { clicks: 4, impressions: 12, ctr: 4 / 12, position: 5 };
    two.jobListing = null;
    const droppedPage = 'https://frontaliereticino.ch/prezzi-benzina/oggi/';
    const gainedPage = 'https://frontaliereticino.ch/prezzi-diesel/oggi/';
    const droppedQuery = 'eoc offerte di lavoro';
    one.pageRows = [{ page: droppedPage, clicks: 4, impressions: 12, ctr: 4 / 12, position: 5 }];
    two.pageRows = [{ page: gainedPage, clicks: 3, impressions: 15, ctr: 0.2, position: 4 }];
    one.domainQueries = [{ query: droppedQuery, clicks: 10, impressions: 50, ctr: 0.2, position: 3 }];
    const delta = compareMeasurements(one, two);
    expect(delta.jobListing).toEqual({ clicks: -4, impressions: -12, relativeClicks: -1 });
    expect(delta.pages['/prezzi-benzina/oggi/']).toEqual({ clicks: -4, impressions: -12, relativeClicks: -1 });
    expect(delta.pages['/prezzi-diesel/oggi/']).toEqual({ clicks: 3, impressions: 15, relativeClicks: null });
    expect(delta.domainQueries[droppedQuery]).toBeNull();
  });
  it('requires two complete equal windows and excludes GA4 from the public result', async () => {
    const today = new Date().toISOString().slice(0, 10);
    const current = windowEnding(shiftGscDay(today, -3)), previous = windowEnding(shiftGscDay(current.start, -1));
    const select = vi.fn().mockResolvedValue({ complete: true, window: current, previous: { complete: true, window: previous } });
    const handoffs = vi.fn(), measure = async (_: string, window: { start: string; end: string }) => ({ window, ...period() });
    const report = await collectScorecard({ token: 'test', today, select, measure, handoffs });
    expect(report.periods.current.window).toEqual(current);
    expect(handoffs).not.toHaveBeenCalled();
    expect(JSON.stringify(report)).not.toContain('organicJobHandoffs');
    select.mockResolvedValue({ complete: true, window: current, previous: { complete: false, reason: 'missing dates' } });
    await expect(collectScorecard({ token: 'test', today, select, measure, handoffs })).rejects.toThrow('missing dates');
  });
});
