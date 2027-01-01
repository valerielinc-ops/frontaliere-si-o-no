import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import YAML from 'yaml';
import {
 classifyTransfer, expectedScrollTop, isValidRun, maxSessionCls, median, medianInp, medianReadingShift, parseRuns, pickInteractionEntry,
 readingShift, scenariosWithoutMeasurement, scrollBreaches, summarizeInteraction, tapShownByItsEffect, transferKb,
 worstBlock,
} from '../scripts/perf/lib/inp-probe-summary.mjs';

const entry = (over: Record<string, number>) => ({ interactionId: 7, start: 100, duration: 96, inputDelay: 4, processing: 0, presentation: 92, ...over });

describe('inp probe summary', () => {
 it('takes every phase from the single max-duration entry', () => {
 const probe = {
 events: [entry({ duration: 40, processing: 30 }), entry({ duration: 96, processing: 20, inputDelay: 6, presentation: 70 })],
 loaf: [],
 };
 const out = summarizeInteraction(probe, 0);
 expect(out).toMatchObject({ inp: 96, processing: 20, inputDelay: 6, presentation: 70 });
 });

 it('breaks a duration tie with the entry that ran the handlers', () => {
 const picked = pickInteractionEntry([entry({ processing: 1 }), entry({ processing: 51 })], 0);
 expect(picked?.processing).toBe(51);
 });

 it('counts only LoAF frames overlapping the interaction window', () => {
 const probe = {
 events: [entry({ start: 100, duration: 100 })],
 loaf: [
 { start: 100, duration: 50, blocking: 10, scripts: [{ duration: 40, forcedLayout: 5 }] },
 { start: 3000, duration: 50, blocking: 30, scripts: [{ duration: 45, forcedLayout: 25 }] },
 ],
 };
 const out = summarizeInteraction(probe, 0);
 expect(out.loafBlocking).toBe(10);
 expect(out.forcedLayout).toBe(5);
 });

 it('ignores entries before the tap', () => {
 expect(summarizeInteraction({ events: [entry({ start: 10 })], loaf: [] }, 50).inp).toBeNull();
 });

 it('rejects a run count that is not a positive integer', () => {
 expect(parseRuns('3')).toBe(3);
 expect(() => parseRuns('0')).toThrow();
 expect(() => parseRuns('abc')).toThrow();
 });
 it('fails a scenario whose runs never produced a finite INP', () => {
 const results = [
 { scenario: 'jobboard', ok: true, tap: { inp: null } },
 { scenario: 'jobboard', ok: false },
 { scenario: 'calculator', ok: true, tap: { inp: 48 } },
 ];
 expect(scenariosWithoutMeasurement(results, ['jobboard', 'calculator'])).toEqual(['jobboard']);
 expect(scenariosWithoutMeasurement(results.slice(2), ['calculator'])).toEqual([]);
 });

 it('reads a tap without an entry as under the threshold once its effect showed up', () => {
 const silent = { scenario: 'jobboard-first-tap', ok: false, error: 'no Event Timing entry for the tap', tap: summarizeInteraction({ events: [], loaf: [] }, 0) };
 expect(isValidRun(silent)).toBe(false);
 const shown = tapShownByItsEffect(silent);
 expect(shown).toMatchObject({ ok: true, tap: { inp: '<16' } });
 expect(shown).not.toHaveProperty('error');
 expect(isValidRun(shown)).toBe(true);
 });

 it('leaves alone a tap that was measured or was not needed', () => {
 const measured = { ok: true, tap: { inp: 48 } };
 const notNeeded = { ok: true, notApplicable: true };
 expect(tapShownByItsEffect(measured)).toBe(measured);
 expect(tapShownByItsEffect(notNeeded)).toBe(notNeeded);
 });

 it('takes the median of the taps with the ones under the threshold as the fastest', () => {
 expect(medianInp(['<16', '<16', 48])).toBe('<16');
 expect(medianInp(['<16', 48, 40])).toBe(40);
 expect(medianInp([48, 40])).toBe(44);
 expect(medianInp([])).toBeNull();
 });

 it('reports LoAF as unknown, not zero, when the browser cannot observe it', () => {
 const out = summarizeInteraction({ events: [entry({})], loaf: [], loafSupported: false }, 0);
 expect(out.inp).toBe(96);
 expect(out.loafBlocking).toBeNull();
 expect(out.forcedLayout).toBeNull();
 });
});

describe('scroll probe summary', () => {
 const shift = (start: number, value: number, hadRecentInput = false) => ({ start, value, hadRecentInput });
 const measured = { cls: 0.1, readingShift: 48, dataKbTotal: 300 };

 it('takes the worst session window, without the shifts that follow an input', () => {
 expect(maxSessionCls([shift(1600, 0.12), shift(0, 0.05), shift(500, 0.1), shift(520, 0.9, true)])).toBe(0.15);
 expect(maxSessionCls([])).toBe(0);
 });

 it('ignores the shifts before the scroll', () => {
 expect(maxSessionCls([shift(100, 0.4), shift(2000, 0.02)], 1000)).toBe(0.02);
 });

 it('closes a window after five seconds even without a pause', () => {
 const steady = Array.from({ length: 10 }, (_, i) => shift(i * 900, 0.01));
 expect(maxSessionCls(steady)).toBe(0.06);
 });

 it('tells our data and scripts from third parties', () => {
 expect(classifyTransfer('https://cdn.frontaliereticino.ch/data/jobs-by-canton/TI-it.json?v=1')).toBe('data');
 expect(classifyTransfer('https://cdn.frontaliereticino.ch/assets/JobBoard.js')).toBe('js');
 expect(classifyTransfer('https://frontaliereticino.ch/fonts/inter-latin.woff2')).toBe('other');
 expect(classifyTransfer('https://pagead2.googlesyndication.com/pagead/show_ads.js')).toBe('third-party');
 expect(classifyTransfer('https://notfrontaliereticino.ch/a.json')).toBe('third-party');
 expect(classifyTransfer('')).toBe('other');
 });

 it('sums the bytes of one kind, from a given moment on', () => {
 const url = 'https://cdn.frontaliereticino.ch/data/jobs.json';
 const transfers = [{ at: 10, bytes: 2048, url }, { at: 20, bytes: 1024, url }, { at: 20, bytes: 4096, url: 'https://cdn.frontaliereticino.ch/a.js' }];
 expect(transferKb(transfers, 'data')).toBe(3);
 expect(transferKb(transfers, 'data', 20)).toBe(1);
 expect(transferKb(transfers, 'js', 20)).toBe(4);
 });

 it('takes the step that moved the link farthest from the finger, and null when one lost it', () => {
 expect(readingShift([{ expected: 50, top: 51.4 }, { expected: 50, top: -190.2 }, { expected: 600, top: 600 }])).toBe(240);
 expect(readingShift([{ expected: 50, top: 50 }])).toBe(0);
 expect(readingShift([{ expected: 50, top: null }, { expected: 50, top: 50 }])).toBeNull();
 });

 it('usa lo scroll reale quando il link conserva la coordinata nel documento', () => {
 const before = { beforeTop: 600, scrollYBefore: 100, distance: 550 };
 expect(expectedScrollTop({ ...before, scrollYAfter: 647, top: 53 })).toBe(53);
 });

 it('misura lo spostamento residuo quando il contenuto sopra il link cresce', () => {
 const before = { beforeTop: 600, scrollYBefore: 100, distance: 550 };
 for (const [scrollYAfter, top, shift] of [[650, 150, 100], [710, 90, 40], [750, 50, 0]]) {
 const expected = expectedScrollTop({ ...before, scrollYAfter, top });
 expect(readingShift([{ expected, top }])).toBe(shift);
 }
 expect(expectedScrollTop({ ...before, distance: 0, scrollYAfter: 200, top: 600 })).toBe(600);
 });

 it('esclude dalla misura un gesto fallito anche con CLS zero', () => {
 const blocked = { scenario: 'blocked', kind: 'scroll', ok: true, scroll: { cls: 0, failedGesture: { step: 1 } } };
 expect(isValidRun(blocked)).toBe(false);
 expect(scenariosWithoutMeasurement([blocked], ['blocked'])).toEqual(['blocked']);
 });

 it('reports the reading position lost as soon as one run lost it', () => {
 expect(medianReadingShift([10, null, null])).toBeNull();
 expect(medianReadingShift([null, 0, 0])).toBeNull();
 expect(medianReadingShift([30, 10, 20])).toBe(20);
 expect(medianReadingShift([10, 20])).toBe(20);
 expect(medianReadingShift([0])).toBe(0);
 expect(medianReadingShift([])).toBeNull();
 });

 it('keeps the decimals of a CLS median', () => {
 expect(median([0.05, 0.08], 3)).toBe(0.065);
 expect(median([40, 41])).toBe(41);
 expect(median([null, 7])).toBe(7);
 });

 it('names the worst block after its longest script', () => {
 const frame = (start: number, blocking: number, scripts: object[] = []) => ({ start, blocking, scripts });
 const loaf = [
 frame(10, 900),
 frame(200, 80, [{ duration: 90, source: 'router.js', invoker: '' }]),
 frame(300, 250, [{ duration: 20, source: 'router.js', invoker: '' }, { duration: 260, source: '', invoker: 'TimerHandler:setTimeout' }]),
 ];
 expect(worstBlock({ loaf }, 100)).toEqual({ blocking: 250, script: 'TimerHandler:setTimeout' });
 expect(worstBlock({ loaf: [] }, 0)).toEqual({ blocking: 0, script: '' });
 expect(worstBlock({ loaf: [], loafSupported: false }, 0)).toBeNull();
 });

 it('accepts a page exactly at the limits and names every one it breaks', () => {
 expect(scrollBreaches(measured)).toEqual([]);
 expect(scrollBreaches({ ...measured, cls: 0.101 })).toEqual(['CLS 0.101 > 0.1']);
 expect(scrollBreaches({ ...measured, readingShift: 49 })).toEqual(['reading position moved 49 px']);
 expect(scrollBreaches({ ...measured, readingShift: null })).toEqual(['reading position lost']);
 });

 it('reports the downloaded data without ever judging its weight', () => {
 expect(scrollBreaches({ ...measured, dataKbAfter: 6000, dataKbTotal: 6200 })).toEqual([]);
 });

 it('validates a scroll run on its CLS and leaves a tap that was not needed out of the missing ones', () => {
 const results = [
 { scenario: 'steady', kind: 'scroll', ok: true, scroll: { cls: 0 } },
 { scenario: 'unmeasured', kind: 'scroll', ok: true },
 { scenario: 'first-tap', ok: true, notApplicable: true },
 ];
 expect(scenariosWithoutMeasurement(results, ['steady', 'unmeasured', 'first-tap'])).toEqual(['unmeasured']);
 });
});

describe('inp probe workflow', () => {
 it('enforces the scroll limits on the schedule and on request, never on a pull request', () => {
 const workflow = YAML.parse(readFileSync('.github/workflows/inp-interaction-probe.yml', 'utf8'));
 const step = workflow.jobs.probe.steps.find((s: { name: string }) => s.name === 'Probe');
 // Nothing else runs the probe on its own.
 expect(workflow.on.schedule).toEqual([{ cron: '20 5 * * 4' }]);
 // A pull_request event is not the schedule and carries no inputs, so ENFORCE falls back to 'false'.
 expect(step.env.ENFORCE).toBe("${{ github.event_name == 'schedule' || github.event.inputs.enforce || 'false' }}");
 expect(workflow.on.workflow_dispatch.inputs.enforce.default).toBe(false);
 const enforcing = step.run.split('\n').filter((line: string) => line.includes('--enforce'));
 expect(enforcing).toEqual(['if [ "$ENFORCE" = "true" ]; then probe_args+=(--enforce); fi']);
 });
});
