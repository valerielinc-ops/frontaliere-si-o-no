#!/usr/bin/env node
/**
 * INP probe on the live site, one interaction per scenario, plus what a reader
 * who only scrolls a job listing pays.
 *
 *   node scripts/perf/inp-interaction-probe.mjs [--url https://frontaliereticino.ch] [--runs 3] [--out tmp/inp-probe] [--enforce]
 *
 * Pixel 5 emulation, CPU 4x (the setup of the 2026-10-24 measurements that
 * found 1.8 s on the job-board «Lugano» chip and 1.2 s on the calculator 75k
 * preset). Every run is a cold page: load, wait for the app to settle, accept
 * the consent dialog when shown (that tap is a scenario too; the GitHub runners
 * are not offered it), then perform the scenario's single tap and read:
 *  - Event Timing entries with an interactionId (duration = INP candidate,
 *    split in input delay / processing / presentation delay);
 *  - Long Animation Frames overlapping the interaction: blocking time and the
 *    forced style+layout spent by scripts (the autoAdOverlay MutationObserver
 *    showed up there before the fix);
 *  - LoAF blocking time during the load window, as a TBT proxy.
 * Interactions are touches, as on the phone being emulated: the page listens
 * for `touchstart` too, which a mouse click never sends. The chip exists only
 * once the app has taken the place of the static listing, so the tap that opens
 * it is measured first, as `jobboard-first-tap`. A tap under the 16 ms
 * threshold leaves no entry: when the chip shows up after it, it reads «<16».
 *
 * The scroll scenarios flick down a listing 12 times, then stay still for 12 s:
 * CLS from the first flick on, how far the link under the finger ended from
 * where the finger left it (the app may take the place of the static listing at
 * any flick, and CLS does not see content that is replaced), our own JSON and
 * JS downloaded (from the first flick and in the whole visit, so that fetching
 * the catalog earlier does not look like a saving) and the worst main-thread
 * block. Bytes are counted as they arrive, hence a download that fails or is
 * still running counts too; one started inside a Web Worker does not.
 * Third parties are NOT blocked: the field INP includes them.
 *
 * It writes JSON plus two Markdown tables (to $GITHUB_STEP_SUMMARY when set).
 * Production is only read; the probe opens no issue. The scroll limits are
 * printed, and fail the run only with --enforce.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { chromium, devices } from 'playwright';
import {
 expectedScrollTop, isValidRun, maxSessionCls, median, medianInp, medianReadingShift, parseRuns, readingShift,
 scenariosWithoutMeasurement, scrollBreaches, summarizeInteraction, tapShownByItsEffect, transferKb, worstBlock,
} from './lib/inp-probe-summary.mjs';
import { SECTION_LEGACY_TI } from '../../build-plugins/shared/cantonResolvers.mjs';

const args = process.argv.slice(2);
const option = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);
const origin = String(option('--url', 'https://frontaliereticino.ch')).replace(/\/$/, '');
const runs = parseRuns(option('--runs', '3'));
const outDir = option('--out', 'tmp/inp-probe');
const enforce = args.includes('--enforce');
const SETTLE_MS = 8000;
const AFTER_TAP_MS = 4000;
const AFTER_SCROLL_MS = 12000;
const BOARD_READY_MS = 30000;
// Chromium spends the first 15 px of a drag deciding that it is one.
const TOUCH_SLOP_PX = 15;
const FIRST_TAP = 'jobboard-first-tap';

const SCENARIOS = [
 {
 id: 'jobboard-chip-lugano',
 path: `/${SECTION_LEGACY_TI.it}/`,
 open: openJobBoard,
 locate: (page) => page.getByRole('button', { name: 'Lugano', exact: true }).first(),
 },
 {
 id: 'calculator-preset-75k',
 path: '/calcola-stipendio/',
 locate: (page) => page.getByRole('button', { name: /^(75k|Stipendio annuo 75 mila CHF)$/ }).first(),
 },
 { id: 'scroll-jobs-ticino', kind: 'scroll', path: `/${SECTION_LEGACY_TI.it}/` },
 { id: 'scroll-jobs-svizzera', kind: 'scroll', path: '/cerca-lavoro-svizzera/' },
];

function observeInit() {
 window.__inpProbe = { events: [], loaf: [], shifts: [], loafSupported: false };
 new PerformanceObserver((list) => {
 for (const e of list.getEntries()) {
 if (!e.interactionId) continue;
 window.__inpProbe.events.push({
 interactionId: e.interactionId,
 name: e.name,
 start: e.startTime,
 duration: e.duration,
 inputDelay: e.processingStart - e.startTime,
 processing: e.processingEnd - e.processingStart,
 presentation: e.startTime + e.duration - e.processingEnd,
 });
 }
 }).observe({ type: 'event', durationThreshold: 16, buffered: true });
 new PerformanceObserver((list) => {
 for (const e of list.getEntries()) window.__inpProbe.shifts.push({ start: e.startTime, value: e.value, hadRecentInput: e.hadRecentInput });
 }).observe({ type: 'layout-shift', buffered: true });
 try {
 new PerformanceObserver((list) => {
 for (const e of list.getEntries()) {
 window.__inpProbe.loaf.push({
 start: e.startTime,
 duration: e.duration,
 blocking: e.blockingDuration,
 scripts: (e.scripts || []).map((s) => ({
 invoker: String(s.invoker || '').slice(0, 80),
 duration: s.duration,
 forcedLayout: s.forcedStyleAndLayoutDuration || 0,
 source: String(s.sourceURL || '').split('/').pop().slice(0, 60),
 fn: String(s.sourceFunctionName || '').slice(0, 40),
 })),
 });
 }
 }).observe({ type: 'long-animation-frame', buffered: true });
 window.__inpProbe.loafSupported = (PerformanceObserver.supportedEntryTypes || []).includes('long-animation-frame');
 } catch {
 // LoAF is Chromium-only; the Event Timing numbers still stand.
 }
}

async function acceptConsent(page) {
 const button = page.locator('.fc-cta-consent').first();
 try {
 await button.waitFor({ state: 'visible', timeout: 6000 });
 } catch {
 return null;
 }
 const since = await page.evaluate(() => performance.now());
 await button.tap({ timeout: 5000 });
 await page.waitForTimeout(2500);
 return summarizeInteraction(await page.evaluate(() => window.__inpProbe), since);
}

async function measureTap(page, target) {
 const since = await page.evaluate(() => performance.now());
 await target.tap({ timeout: 10000 });
 await page.waitForTimeout(AFTER_TAP_MS);
 const tap = summarizeInteraction(await page.evaluate(() => window.__inpProbe), since);
 const ok = Number.isFinite(tap.inp);
 return { ok, tap, ...(ok ? {} : { error: 'no Event Timing entry for the tap' }) };
}

/** The tap that makes the app take the place of the static listing: its own button where there is one, else the listing's H1. */
async function openJobBoard(page, target) {
 if (await target.isVisible()) return { ok: true, notApplicable: true };
 const button = page.locator('[data-job-board-snapshot-open]:visible').first();
 return measureTap(page, (await button.count()) ? button : page.locator('main.job-board-static-content h1').first());
}

/**
 * Finds the link followed so far and picks the next one, in a single pass so
 * that no change of the page can fall between the two. The app's own copy of
 * the listing is laid out but hidden while the static one is on screen.
 */
function lookAtListing({ followed }) {
 const x = 180;
 const points = [600, 520, 440, 360, 280].filter((y) => y < innerHeight).map((y) => {
 const element = document.elementFromPoint(x, y);
 let fixed = false;
 for (let ancestor = element; ancestor; ancestor = ancestor.parentElement) {
 if (getComputedStyle(ancestor).position === 'fixed') {
 fixed = true;
 break;
 }
 }
 const tag = element?.localName ?? null;
 const iframe = tag === 'iframe' || window !== window.top;
 return {
 x, y, tag, id: element?.id.slice(0, 60), className: element?.getAttribute('class')?.slice(0, 80),
 fixed, iframe, inMain: Boolean(element?.closest('main')),
 };
 });
 const finger = points.find((point) => point.inMain && !point.fixed && !point.iframe);
 const links = [...document.querySelectorAll('main a[href]')]
 .filter((a) => a.checkVisibility({ visibilityProperty: true }))
 .map((a) => ({ href: a.href, top: a.getBoundingClientRect().top }));
 const nearest = (candidates, y) => candidates.sort((a, b) => Math.abs(a.top - y) - Math.abs(b.top - y))[0];
 const pageHeight = document.documentElement.scrollHeight;
 return {
 followedTop: followed ? nearest(links.filter((l) => l.href === followed.href), followed.expected)?.top ?? null : null,
 link: nearest(links, finger?.y ?? points[0]?.y ?? 0),
 scrollY, finger, points,
 room: pageHeight - innerHeight - scrollY,
 pageHeight,
 };
}

/**
 * A finger that drags the page by `distance` and stops before lifting, so that no
 * momentum is left. Raw touch events on purpose: on the Linux runner
 * `Input.synthesizeScrollGesture` with a touch source answers and moves nothing,
 * not even an empty page (run 53202710938), while these scroll there and on a Mac.
 */
async function flick(page, cdp, { x, y }, distance) {
  const touch = (type, at) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: at === null ? [] : [{ x, y: at }] });
  const travel = distance + TOUCH_SLOP_PX;
  const moves = Math.ceil(travel / 25);
  await touch('touchStart', y);
  for (let i = 1; i <= moves; i += 1) {
    await touch('touchMove', y - (travel * i) / moves);
    await page.waitForTimeout(16);
  }
  await page.waitForTimeout(120);
  await touch('touchEnd', null);
}

async function measureScroll(page, cdp, transfers, artifactName) {
 const since = await page.evaluate(() => performance.now());
 const at = Date.now();
 const steps = [];
 const start = await page.evaluate(lookAtListing, {});
 if (!start.link) throw new Error('no link to follow in the listing');
 let seen = start;
 let failedGesture = null;
 for (let i = 0; i <= 12; i += 1) {
 const waiting = i === 12;
 const before = await page.evaluate(lookAtListing, {});
 if (!before.link) break;
 const { finger } = before;
 // The finger has to stay on the screen: one that starts higher drags less.
 const reach = finger ? finger.y - TOUCH_SLOP_PX - 20 : 550;
 const distance = waiting ? 0 : Math.min(550, reach, Math.max(0, before.room));
 if (!waiting && distance === 0) continue;
 if (waiting) {
 await page.waitForTimeout(AFTER_SCROLL_MS);
 } else if (finger) {
 await flick(page, cdp, finger, distance);
 await page.waitForTimeout(300);
 }
 const followed = { href: before.link.href, expected: before.link.top - distance };
 seen = await page.evaluate(lookAtListing, { followed });
 const step = {
 href: followed.href, beforeTop: before.link.top, top: seen.followedTop, distance,
 scrollYBefore: before.scrollY, scrollYAfter: seen.scrollY,
 finger: finger ?? null, ...(waiting ? {} : { points: before.points }),
 };
 if (!waiting && (!finger || seen.scrollY === before.scrollY)) {
 failedGesture = { step: i + 1, ...step };
 const screenshot = `${artifactName}-gesto-fallito.png`;
 try {
 await page.screenshot({ path: path.join(outDir, screenshot), timeout: 5000 });
 failedGesture.screenshot = screenshot;
 } catch (error) {
 failedGesture.screenshotError = String(error);
 }
 steps.push(step);
 break;
 }
 steps.push({ ...step, expected: expectedScrollTop(step) });
 }
 const probe = await page.evaluate(() => window.__inpProbe);
 return {
 cls: maxSessionCls(probe.shifts, since),
 readingShift: failedGesture ? null : readingShift(steps),
 failedGesture,
 dataKbAfter: transferKb(transfers, 'data', at),
 dataKbTotal: transferKb(transfers, 'data'),
 jsKbAfter: transferKb(transfers, 'js', at),
 pageHeightBefore: start.pageHeight,
 pageHeightAfter: seen.pageHeight,
 worstBlock: worstBlock(probe, since),
 steps,
 };
}

async function recordTransfers(cdp) {
 const transfers = [];
 const urls = new Map();
 cdp.on('Network.requestWillBeSent', (e) => urls.set(e.requestId, e.request.url));
 cdp.on('Network.dataReceived', (e) => transfers.push({ at: Date.now(), bytes: e.encodedDataLength, url: urls.get(e.requestId) || '' }));
 await cdp.send('Network.enable');
 return transfers;
}

/** Every result of one cold page: a scenario that has to open the board first also yields that first tap. */
async function runScenario(browser, scenario, run) {
 const context = await browser.newContext({ ...devices['Pixel 5'] });
 await context.addInitScript(observeInit);
 const page = await context.newPage();
 const cdp = await context.newCDPSession(page);
 await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
 const base = { scenario: scenario.id, ...(scenario.kind ? { kind: scenario.kind } : {}) };
 const results = [];
 try {
 const transfers = scenario.kind === 'scroll' ? await recordTransfers(cdp) : null;
 await page.goto(`${origin}${scenario.path}`, { waitUntil: 'load', timeout: 120000 });
 await page.waitForTimeout(SETTLE_MS);
 const loadBlocking = await page.evaluate(() => Math.round(window.__inpProbe.loaf.reduce((s, f) => s + (f.blocking || 0), 0)));
 const consent = await acceptConsent(page);
 if (scenario.kind === 'scroll') {
 const scroll = await measureScroll(page, cdp, transfers, `${scenario.id}-${run}`);
 return [{ ...base, ok: !scroll.failedGesture, loadBlocking, consent, scroll }];
 }
 const target = scenario.locate(page);
 if (scenario.open) {
 const opening = { scenario: FIRST_TAP, ...(await scenario.open(page, target)) };
 const at = results.push(opening) - 1;
 await target.waitFor({ state: 'visible', timeout: BOARD_READY_MS });
 results[at] = tapShownByItsEffect(opening);
 }
 await target.scrollIntoViewIfNeeded({ timeout: 20000 });
 await page.waitForTimeout(1500);
 results.push({ ...base, loadBlocking, consent, ...(await measureTap(page, target)) });
 } catch (error) {
 results.push({ ...base, ok: false, error: String(error?.message || error).slice(0, 300) });
 } finally {
 await context.close();
 }
 return results;
}

await fs.mkdir(outDir, { recursive: true });
const browser = await chromium.launch();
const results = [];
try {
 for (const scenario of SCENARIOS) {
 for (let i = 0; i < runs; i += 1) results.push(...(await runScenario(browser, scenario, i + 1)).map((r) => ({ run: i + 1, ...r })));
 }
} finally {
 await browser.close();
}

const tapScenarios = SCENARIOS.filter((s) => s.kind !== 'scroll').flatMap((s) => (s.open ? [{ id: FIRST_TAP, path: s.path }, s] : [s]));
const rows = [];
for (const scenario of tapScenarios) {
 const ok = results.filter((r) => r.scenario === scenario.id && isValidRun(r));
 const pick = (fn) => median(ok.map(fn));
 const notApplicable = !ok.length && results.some((r) => r.scenario === scenario.id && r.notApplicable);
 rows.push({
 interaction: scenario.id,
 runs: notApplicable ? 'not applicable' : `${ok.length}/${runs}`,
 inp: medianInp(ok.map((r) => r.tap.inp)),
 inputDelay: pick((r) => r.tap.inputDelay),
 processing: pick((r) => r.tap.processing),
 presentation: pick((r) => r.tap.presentation),
 loafBlocking: pick((r) => r.tap.loafBlocking),
 forcedLayout: pick((r) => r.tap.forcedLayout),
 loadBlocking: pick((r) => r.loadBlocking),
 });
 const consent = ok.map((r) => r.consent).filter(Boolean);
 if (consent.length) {
 rows.push({
 interaction: `consent-accept (${scenario.path})`,
 runs: `${consent.length}/${runs}`,
 inp: median(consent.map((c) => c.inp)),
 inputDelay: median(consent.map((c) => c.inputDelay)),
 processing: median(consent.map((c) => c.processing)),
 presentation: median(consent.map((c) => c.presentation)),
 loafBlocking: median(consent.map((c) => c.loafBlocking)),
 forcedLayout: median(consent.map((c) => c.forcedLayout)),
 loadBlocking: null,
 });
 }
}

function describeFailedGesture(gesture) {
 const points = gesture.finger ? [gesture.finger] : gesture.points;
 const targets = points.map(({ y, tag, id, className, fixed, iframe }) =>
 `y=${y} ${tag ?? 'nessun elemento'}${id ? `#${id}` : ''}${className ? ` [${className}]` : ''} (fixed=${fixed}, iframe=${iframe})`);
 return `gesto non eseguito: ${targets.join(', ') || 'nessun elemento'} (scrollY ${gesture.scrollYBefore} → ${gesture.scrollYAfter})`
 .replaceAll('|', '&#124;').replace(/\s+/g, ' ');
}

const scrollRows = SCENARIOS.filter((s) => s.kind === 'scroll').map((scenario) => {
 const ok = results.filter((r) => r.scenario === scenario.id && isValidRun(r));
 const pick = (fn, digits) => median(ok.map((r) => fn(r.scroll)), digits);
 const measured = {
 cls: pick((m) => m.cls, 3),
 readingShift: medianReadingShift(ok.map((r) => r.scroll.readingShift)),
 dataKbAfter: pick((m) => m.dataKbAfter),
 dataKbTotal: pick((m) => m.dataKbTotal),
 jsKbAfter: pick((m) => m.jsKbAfter),
 };
 const worst = ok.map((r) => r.scroll.worstBlock).filter(Boolean).sort((a, b) => b.blocking - a.blocking)[0];
 return {
 scenario: scenario.id,
 runs: `${ok.length}/${runs}`,
 ...measured,
 worstBlock: worst ? `${worst.blocking} ${worst.script}`.trim() : null,
 consent: `${ok.filter((r) => r.consent).length}/${ok.length} accepted`,
 breaches: ok.length ? scrollBreaches(measured) : [],
 failedGestures: results.filter((r) => r.scenario === scenario.id && r.scroll?.failedGesture)
 .map((r) => `run ${r.run}: ${describeFailedGesture(r.scroll.failedGesture)}`),
 };
});

const fmt = (v) => (v === null || v === undefined ? '—' : String(v));
const markdown = [
 `### INP probe — ${origin} (Pixel 5, CPU 4x, median of ${runs})`,
 '',
 '| interaction | runs | INP ms | input delay | processing | presentation | LoAF blocking | forced layout | load LoAF blocking |',
 '|---|---|---|---|---|---|---|---|---|',
 ...rows.map((r) => `| ${r.interaction} | ${r.runs} | ${fmt(r.inp)} | ${fmt(r.inputDelay)} | ${fmt(r.processing)} | ${fmt(r.presentation)} | ${fmt(r.loafBlocking)} | ${fmt(r.forcedLayout)} | ${fmt(r.loadBlocking)} |`),
 '',
 '| scroll | runs | CLS | reading position moved px | data KB after / whole visit | JS KB after | worst block ms (any run) | consent | outcome |',
 '|---|---|---|---|---|---|---|---|---|',
 ...scrollRows.map((r) => `| ${r.scenario} | ${r.runs} | ${fmt(r.cls)} | ${fmt(r.readingShift)} | ${fmt(r.dataKbAfter)} / ${fmt(r.dataKbTotal)} | ${fmt(r.jsKbAfter)} | ${fmt(r.worstBlock)} | ${r.consent} | ${[...r.breaches, ...r.failedGestures].join('; ') || (r.cls === null ? '—' : 'within limits')} |`),
 '',
 ...results.filter((r) => !r.ok && !r.scroll?.failedGesture).map((r) => `- ${r.scenario} run ${r.run}: ${r.error}`),
].join('\n');

await fs.writeFile(path.join(outDir, 'inp-probe.json'), JSON.stringify({ origin, runs, measuredAt: new Date().toISOString(), rows, scrollRows, results }, null, 2));
await fs.writeFile(path.join(outDir, 'inp-probe.md'), `${markdown}\n`);
if (process.env.GITHUB_STEP_SUMMARY) await fs.appendFile(process.env.GITHUB_STEP_SUMMARY, `${markdown}\n`);
console.log(markdown);
const missing = scenariosWithoutMeasurement(results, [...tapScenarios, ...SCENARIOS.filter((s) => s.kind === 'scroll')].map((s) => s.id));
if (missing.length) {
 console.error(`no valid measurement for: ${missing.join(', ')}`);
 process.exitCode = 1;
}
if (enforce && scrollRows.some((r) => r.breaches.length)) {
 console.error('scroll limits exceeded, see the table above');
 process.exitCode = 1;
}

if (enforce && scrollRows.some((r) => r.failedGestures.length)) {
 console.error('gesto non eseguito, vedi la tabella');
 process.exitCode = 1;
}
