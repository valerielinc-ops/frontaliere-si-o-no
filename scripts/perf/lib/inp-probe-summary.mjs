/**
 * Pure summary of one probed tap or scroll, shared by
 * scripts/perf/inp-interaction-probe.mjs and its test.
 *
 * - The interaction is the Event Timing entry with the largest duration after
 *   `since`. A tap emits pointerdown/pointerup/click under one interactionId
 *   with the same rounded duration; on a tie the entry with the most
 *   processing wins (the click, where the handlers run), so all three phases
 *   come from that single entry.
 * - LoAF frames count only when they overlap that entry's own window
 *   [start, start + duration]: frames after the paint (ads, analytics, idle
 *   work during the post-tap wait) are not part of the interaction.
 */
export function pickInteractionEntry(events, since) {
 let best = null;
 for (const e of events) {
 if (e.start < since) continue;
 if (!best || e.duration > best.duration || (e.duration === best.duration && e.processing > best.processing)) best = e;
 }
 return best;
}

export function summarizeInteraction(probe, since) {
 const entry = pickInteractionEntry(probe.events, since);
 if (!entry) {
 return { inp: null, inputDelay: null, processing: null, presentation: null, loafBlocking: 0, forcedLayout: 0, topScripts: [] };
 }
 // LoAF unsupported is not the same as "no long frame": report null.
 if (probe.loafSupported === false) {
 return {
 inp: Math.round(entry.duration),
 inputDelay: Math.round(entry.inputDelay),
 processing: Math.round(entry.processing),
 presentation: Math.round(entry.presentation),
 loafBlocking: null,
 forcedLayout: null,
 topScripts: [],
 };
 }
 const end = entry.start + entry.duration;
 const frames = probe.loaf.filter((f) => f.start < end && f.start + f.duration > entry.start);
 const scripts = frames.flatMap((f) => f.scripts || []);
 const topScripts = [...scripts].sort((a, b) => b.duration - a.duration).slice(0, 5)
 .map((s) => ({ ...s, duration: Math.round(s.duration), forcedLayout: Math.round(s.forcedLayout) }));
 return {
 inp: Math.round(entry.duration),
 inputDelay: Math.round(entry.inputDelay),
 processing: Math.round(entry.processing),
 presentation: Math.round(entry.presentation),
 loafBlocking: Math.round(frames.reduce((sum, f) => sum + (f.blocking || 0), 0)),
 forcedLayout: Math.round(scripts.reduce((sum, s) => sum + (s.forcedLayout || 0), 0)),
 topScripts,
 };
}

export function parseRuns(raw) {
 const runs = Number(raw);
 if (!Number.isInteger(runs) || runs < 1 || runs > 20) {
 throw new Error(`--runs must be an integer between 1 and 20, got ${JSON.stringify(raw)}`);
 }
 return runs;
}

/** The INP of a tap that worked but stayed under the 16 ms Event Timing threshold, so left no entry. */
export const UNDER_THRESHOLD = '<16';

/** A tap whose effect showed up was fast, not missed, when it left no entry. */
export function tapShownByItsEffect(result) {
 if (result.tap?.inp !== null) return result;
 const { error: _noEntry, ...shown } = result;
 return { ...shown, ok: true, tap: { ...result.tap, inp: UNDER_THRESHOLD } };
}

export function medianInp(values) {
 const middle = median(values.map((v) => (v === UNDER_THRESHOLD ? 0 : v)));
 return middle !== null && middle < 16 ? UNDER_THRESHOLD : middle;
}

/** A run counts only when it produced its own number: the INP of a tap, the CLS of a scroll. */
export function isValidRun(result) {
 if (!result?.ok) return false;
 if (result.kind === 'scroll') return !result.scroll?.failedGesture && Number.isFinite(result.scroll?.cls);
 return result.tap?.inp === UNDER_THRESHOLD || Number.isFinite(result.tap?.inp);
}

/**
 * The probe succeeds only when EVERY scenario has at least one valid run: a
 * scenario that never measured must fail the workflow, not vanish from the
 * comparison. Returns the ids of the scenarios without a valid run. A run that
 * found nothing to do (`notApplicable`) is an answer, not a missing one.
 */
export function scenariosWithoutMeasurement(results, scenarioIds) {
 return scenarioIds.filter((id) => !results.some((r) => r.scenario === id && (isValidRun(r) || r.notApplicable)));
}

export function median(values, digits = 0) {
 const xs = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
 if (!xs.length) return null;
 const mid = Math.floor(xs.length / 2);
 return xs.length % 2 ? xs[mid] : Number(((xs[mid - 1] + xs[mid]) / 2).toFixed(digits));
}

/** How far a job listing may move under a reader who only scrolls it. `readingShift` is about two lines of text. */
export const SCROLL_LIMITS = { cls: 0.1, readingShift: 48 };

/** CLS as web-vitals computes it: the worst session window (gap under 1 s, length under 5 s). */
export function maxSessionCls(shifts, since = 0) {
 let max = 0;
 let sum = 0;
 let first = 0;
 let last = 0;
 for (const s of [...shifts].sort((a, b) => a.start - b.start)) {
 if (s.start < since || s.hadRecentInput) continue;
 if (sum > 0 && (s.start - last >= 1000 || s.start - first >= 5000)) sum = 0;
 if (sum === 0) first = s.start;
 sum += s.value;
 last = s.start;
 max = Math.max(max, sum);
 }
 return Math.round(max * 1000) / 1000;
}

/** 'data' | 'js' | 'other' for our own hosts, 'third-party' for the rest. */
export function classifyTransfer(url) {
 let parsed;
 try {
 parsed = new URL(url);
 } catch {
 return 'other';
 }
 if (!/(^|\.)frontaliereticino\.ch$/.test(parsed.hostname)) return 'third-party';
 if (parsed.pathname.endsWith('.json')) return 'data';
 return /\.m?js$/.test(parsed.pathname) ? 'js' : 'other';
}

export function transferKb(transfers, kind, since = 0) {
 const bytes = transfers.filter((t) => t.at >= since && classifyTransfer(t.url) === kind).reduce((sum, t) => sum + t.bytes, 0);
 return Math.round(bytes / 1024);
}

export function expectedScrollTop({ beforeTop, top, scrollYBefore, scrollYAfter, distance }) {
 const delta = scrollYAfter - scrollYBefore;
 // Se cambia la coordinata nel documento, il delta può includere lo scroll anchoring.
 // Il riferimento resta il gesto richiesto, così emerge lo spostamento rimasto a schermo.
 const sameDocumentPosition = top !== null && Math.abs(top - beforeTop + delta) < 1;
 return beforeTop - (distance > 0 && sameDocumentPosition ? delta : distance);
}

/**
 * Farthest, over the flicks and the final wait, that the link under the finger
 * ended from where the finger left it; null when it vanished, which is a breach
 * and not a missing number.
 */
export function readingShift(steps) {
 if (steps.some((s) => s.top === null)) return null;
 return Math.round(Math.max(0, ...steps.map((s) => Math.abs(s.top - s.expected))));
}

/** One run that lost the position is enough to report it lost. An even count takes the worse middle run. */
export function medianReadingShift(values) {
 if (!values.length || values.includes(null)) return null;
 return [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
}

/** The frame that blocked the main thread most from `since` on, named after its longest script. */
export function worstBlock(probe, since) {
 if (probe.loafSupported === false) return null;
 let worst = null;
 for (const f of probe.loaf) {
 if (f.start >= since && (!worst || f.blocking > worst.blocking)) worst = f;
 }
 const script = [...(worst?.scripts || [])].sort((a, b) => b.duration - a.duration)[0];
 return { blocking: Math.round(worst?.blocking || 0), script: script ? script.source || script.invoker : '' };
}

export function scrollBreaches(measured, limits = SCROLL_LIMITS) {
 const out = [];
 if (measured.cls > limits.cls) out.push(`CLS ${measured.cls} > ${limits.cls}`);
 if (measured.readingShift === null) out.push('reading position lost');
 else if (measured.readingShift > limits.readingShift) out.push(`reading position moved ${measured.readingShift} px`);
 return out;
}
