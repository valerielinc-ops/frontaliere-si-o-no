/**
 * What each portal taught the runner about HOW its controls take a value (self-correction, level 3).
 *
 * knowledge.mjs learns button names after a confirmed send. This learns, per portal host and control type
 * (kind, input type, widget: the control's fingerprint, never an id), which way of filling kept the value after
 * «Save / Next» and which did not (field-methods.mjs), and keeps a work queue of the questions a portal does not
 * save: host, control type, the question's label with no candidate value in it, cause, how many times, last time.
 *
 * Safety: a note chooses only the ORDER of the methods for a control. It never chooses the value, never decides
 * whether to send, and nothing of the candidate is written: the label is cleaned of every value the run typed, of
 * e-mail addresses, links and long numbers, and the cause is a code. The values wanted are kept in memory for the
 * pre-submit comparison (presubmit-compare.mjs) and die with the run.
 *
 * Switch ASSISTED_APPLICATION_FIELD_MEMORY: "off" (default) does nothing; "shadow" records and changes nothing;
 * "on" also starts a field from the method that worked and, when a portal dropped or refused a value after
 * Next, tries that field again with the next method (at most twice), then the stop is the one of today.
 *
 * Server-only collection (no Firestore rule matches it); the owner panel reads it through the admin endpoint.
 */

import { FIELD_MEMORY_COLLECTION } from '../../../../functions/src/assistedApplicationFieldMemoryView.js';
import { DEFAULT_METHOD, FIELD_METHODS, methodFamily } from './field-methods.mjs';

import { compareEntry } from './presubmit-compare.mjs';

export { FIELD_MEMORY_COLLECTION };
export const FIELD_MEMORY_KEY = 'ASSISTED_APPLICATION_FIELD_MEMORY';

const MODES = new Set(['off', 'shadow', 'on']);
// Entries kept per host, so the document stays far from Firestore's 1 MiB.
const MAX_METHOD_NOTES = 120;
const MAX_FAILURE_NOTES = 80;
// A field is tried again at most twice with another method after the first one failed.
export const MAX_FIELD_RETRIES = 2;

/** Off unless the switch says "shadow" or "on": an absent or unknown value does nothing. */
export function fieldMemoryMode(env = process.env) {
  const value = String(env?.[FIELD_MEMORY_KEY] || 'off').trim().toLowerCase();
  return MODES.has(value) ? value : 'off';
}

const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The label of a question as it may be stored: collapsed, shortened, with every value the run typed, e-mail address,
 * link and long number replaced by «…». Nothing else of the page is kept.
 */
export function cleanQuestionLabel(label, values = []) {
  let cleaned = String(label ?? '').replace(/\s+/g, ' ').trim();
  for (const value of values) {
    const secret = String(value ?? '').replace(/\s+/g, ' ').trim();
    if (secret.length >= 3) cleaned = cleaned.replace(new RegExp(escapeRegExp(secret), 'gi'), '…');
  }
  return cleaned
    .replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, '…')
    .replace(/https?:\/\/\S+/gi, '…')
    .replace(/\+?\d[\d\s().+/-]{4,}\d/g, '…')
    .replace(/\s*\*+\s*$/, '')
    .slice(0, 80);
}

/** The control type of a field: no ids, no names, no label. */
export function controlFingerprint(field) {
  const part = (value) => String(value || '').toLowerCase().replace(/[^a-z0-9-]+/g, '').slice(0, 24);
  return [part(field?.kind), part(field?.inputType), part(field?.widget),
    field?.selectLike ? 'list' : '', field?.search ? 'search' : ''].join('|').replace(/\|+$/, '');
}

/** A failure cause as a code, never a page text. */
const causeCode = (cause) => (/^[a-z][a-z0-9_]{2,59}$/.test(String(cause || '')) ? String(cause) : 'apply_error');

const labelKey = (field) => String(field?.label || '').replace(/\s+/g, ' ').replace(/\s*\*+\s*$/, '').trim().toLowerCase();
const identity = (field) => ({ kind: String(field?.kind || ''), label: labelKey(field), name: String(field?.name || '') });

/** The field of a fresh reading that is the same control as `target` ({kind,label,name}), or null. */
export function findSameField(fields = [], target) {
  const sameKind = fields.filter((field) => String(field.kind || '') === target.kind && labelKey(field) === target.label);
  const exact = sameKind.filter((field) => String(field.name || '') === target.name);
  if (exact.length === 1) return exact[0];
  if (sameKind.length === 1) return sameKind[0];
  return null;
}

/**
 * The methods of a family from the best to the worst for the notes `stats` ({[method]: {ok, fail}}): the ones that
 * kept the value first (most successes first), those never tried in their usual order, the ones that only failed last.
 */
export function orderedMethods(family, stats = {}) {
  const methods = FIELD_METHODS[family] || [];
  const rank = (method) => {
    const note = stats[method] || { ok: 0, fail: 0 };
    if (note.ok > 0 && note.ok >= note.fail) return 0;
    return note.fail > note.ok ? 2 : 1;
  };
  return methods
    .map((method, index) => ({ method, index, rank: rank(method), ok: stats[method]?.ok || 0 }))
    .sort((a, b) => a.rank - b.rank || (a.rank === 0 ? b.ok - a.ok : 0) || a.index - b.index)
    .map((entry) => entry.method);
}

const mergeMethods = (known = [], delta = [], at) => {
  const byKey = new Map();
  for (const entry of known) {
    if (entry?.fp && entry?.method) byKey.set(`${entry.fp}\u0000${entry.method}`, { fp: String(entry.fp).slice(0, 80), method: String(entry.method).slice(0, 30), ok: Number(entry.ok) || 0, fail: Number(entry.fail) || 0, last: Number(entry.last) || 0 });
  }
  for (const entry of delta) {
    const key = `${entry.fp}\u0000${entry.method}`;
    const current = byKey.get(key) || { fp: entry.fp, method: entry.method, ok: 0, fail: 0, last: 0 };
    current.ok += entry.ok || 0;
    current.fail += entry.fail || 0;
    current.last = at;
    byKey.set(key, current);
  }
  return [...byKey.values()].sort((a, b) => b.last - a.last).slice(0, MAX_METHOD_NOTES);
};

const mergeFailures = (known = [], delta = [], at) => {
  const byKey = new Map();
  for (const entry of known) {
    if (entry?.fp !== undefined && entry?.cause) {
      byKey.set(`${entry.fp}\u0000${entry.label}\u0000${entry.cause}`, {
        fp: String(entry.fp).slice(0, 80), label: String(entry.label || '').slice(0, 80), cause: String(entry.cause).slice(0, 60),
        count: Number(entry.count) || 0, first: Number(entry.first) || 0, last: Number(entry.last) || 0,
      });
    }
  }
  for (const entry of delta) {
    const key = `${entry.fp}\u0000${entry.label}\u0000${entry.cause}`;
    const current = byKey.get(key) || { fp: entry.fp, label: entry.label, cause: entry.cause, count: 0, first: at, last: at };
    current.count += entry.count || 1;
    current.last = at;
    byKey.set(key, current);
  }
  // When the list is full the rarest and oldest go first.
  return [...byKey.values()].sort((a, b) => b.count - a.count || b.last - a.last).slice(0, MAX_FAILURE_NOTES);
};

/**
 * @param {{db: import('firebase-admin/firestore').Firestore}} deps
 */
export function fieldMemoryStore({ db }) {
  const ref = (host) => db.collection(FIELD_MEMORY_COLLECTION).doc(String(host || 'unknown').toLowerCase().slice(0, 200));
  return {
    async load(host) {
      const snapshot = await ref(host).get();
      const data = snapshot.exists ? snapshot.data() || {} : {};
      return { methods: Array.isArray(data.methods) ? data.methods : [], failures: Array.isArray(data.failures) ? data.failures : [] };
    },
    /** @param {{methods?: Array<{fp,method,ok,fail}>, failures?: Array<{fp,label,cause,count}>}} delta */
    async record(host, delta = {}, at = Date.now()) {
      await db.runTransaction(async (transaction) => {
        const snapshot = await transaction.get(ref(host));
        const data = snapshot.exists ? snapshot.data() || {} : {};
        transaction.set(ref(host), {
          host: String(host).toLowerCase().slice(0, 200),
          methods: mergeMethods(data.methods, delta.methods, at),
          failures: mergeFailures(data.failures, delta.failures, at),
          updatedAt: at,
        });
      });
    },
  };
}

const hostOf = (url) => {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return '';
  }
};

/**
 * The run's memory of the controls: the notes of the hosts it meets, what it applied and still has to confirm, the values
 * wanted (for the comparison), what failed in this run. One per run.
 *
 * @param {{store?: ReturnType<typeof fieldMemoryStore>|null, memoryMode?: string, compareMode?: string, now?: () => number, log?: (line: string) => void}} options
 */
export function createFieldMemory({ store = null, memoryMode = 'off', compareMode = 'off', evidence = {}, now = Date.now, log = () => {} } = {}) {
  const remembering = memoryMode !== 'off';
  const comparing = compareMode !== 'off';
  const notes = new Map(); // host -> Map(fp -> {method: {ok, fail}})
  const deltas = new Map(); // host -> {methods: Map, failures: Map}
  const choices = new WeakMap();
  const tried = new Map(); // `${host}|${kind}|${label}` -> Set(methods that failed in this run)
  const wanted = new Map(); // `${kind}|${label}|${name}` -> entry (kept in memory only)
  let pending = [];
  let typed = []; // every value this run typed, to keep them out of the labels

  const triedKey = (host, field) => `${host}|${field.kind}|${labelKey(field)}`;

  const delta = (host) => {
    if (!deltas.has(host)) deltas.set(host, { methods: new Map(), failures: new Map() });
    return deltas.get(host);
  };

  const noteMethod = (host, field, method, ok) => {
    if (!remembering || !host || !method) return;
    const fp = controlFingerprint(field);
    const key = `${fp}\u0000${method}`;
    const bucket = delta(host).methods;
    const entry = bucket.get(key) || { fp, method, ok: 0, fail: 0 };
    if (ok) entry.ok += 1;
    else entry.fail += 1;
    bucket.set(key, entry);
    const known = notes.get(host) || new Map();
    const stats = known.get(fp) || {};
    stats[method] = stats[method] || { ok: 0, fail: 0 };
    stats[method][ok ? 'ok' : 'fail'] += 1;
    known.set(fp, stats);
    notes.set(host, known);
  };

  const noteFailure = (host, field, cause) => {
    if (!host || (!remembering && !comparing)) return;
    const fp = controlFingerprint(field);
    const label = cleanQuestionLabel(field.label, typed) || '(senza etichetta)';
    const code = causeCode(cause);
    const key = `${fp}\u0000${label}\u0000${code}`;
    const bucket = delta(host).failures;
    const entry = bucket.get(key) || { fp, label, cause: code, count: 0 };
    entry.count += 1;
    bucket.set(key, entry);
  };

  // What a write that failed carries to the next flush: once. Written twice without success it is dropped, so a store that stays down
  // never makes the run's memory grow.
  const requeued = new Map(); // host -> payload

  const flush = async () => {
    const saved = new Set();
    if (!store || (!remembering && !comparing)) return saved;
    const hosts = new Set([...deltas.keys(), ...requeued.keys()]);
    for (const host of hosts) {
      const pendingDelta = deltas.get(host);
      const carried = requeued.get(host);
      deltas.delete(host);
      requeued.delete(host);
      const payload = {
        methods: [...(carried?.methods || []), ...(pendingDelta ? pendingDelta.methods.values() : [])],
        failures: [...(carried?.failures || []), ...(pendingDelta ? pendingDelta.failures.values() : [])],
      };
      if (!payload.methods.length && !payload.failures.length) continue;
      try {
        await store.record(host, payload, now());
        saved.add(host);
      } catch (error) {
        log(`field memory not saved${carried ? '' : ', will retry'}: ${String(error?.message || error).slice(0, 80)}`);
        if (!carried) requeued.set(host, payload);
      }
    }
    return saved;
  };

  const prepare = async (host) => {
    if (!store || !remembering || !host || notes.has(host)) return;
    const loaded = await store.load(host).catch(() => ({ methods: [] }));
    const known = new Map();
    for (const entry of loaded.methods || []) {
      const stats = known.get(entry.fp) || {};
      stats[entry.method] = { ok: Number(entry.ok) || 0, fail: Number(entry.fail) || 0 };
      known.set(entry.fp, stats);
    }
    notes.set(host, known);
  };

  /** The method for a field: the default one in shadow (nothing changes), the best known one that has not failed in this run in "on". */
  const methodFor = (host) => (field) => {
    const family = methodFamily(field);
    if (!family) return null;
    if (!remembering) return DEFAULT_METHOD[family];
    const failed = tried.get(triedKey(host, field)) || new Set();
    if (failed.size > MAX_FIELD_RETRIES) return DEFAULT_METHOD[family];
    const stats = notes.get(host)?.get(controlFingerprint(field)) || {};
    const order = orderedMethods(family, stats);
    const defaultMethod = DEFAULT_METHOD[family];
    const proposed = order.find((method) => !failed.has(method)) || defaultMethod;
    if (memoryMode === 'shadow' || proposed !== defaultMethod) {
      choices.set(field, { mode: memoryMode, proposed, defaultMethod, priorFailures: stats[proposed]?.fail || 0 });
    } else {
      choices.delete(field);
    }
    return memoryMode === 'shadow' ? defaultMethod : proposed;
  };

  return {
    memoryMode,
    compareMode,
    get active() { return remembering || comparing; },

    /** Ask the filler to report its default method even when only the comparison is active. */
    async applyOptions(url) {
      if (!remembering && !comparing) return {};
      const host = hostOf(url);
      await prepare(host);
      return { methodFor: methodFor(host) };
    },

    /**
     * Right after applyActions: remembers what was applied (to be confirmed once the portal saved the page) and the
     * values wanted (for the comparison); a failed application is a note at once.
     */
    afterApply({ url, fields = [], actions = [], results = [], epoch = 0 }) {
      if (!remembering && !comparing) return;
      const host = hostOf(url);
      const byId = new Map(fields.map((field) => [field.id, field]));
      pending = [];
      typed = [...new Set([...typed, ...actions.map((action) => String(action.value ?? '')).filter((value) => value.length >= 3)])].slice(-200);
      for (const result of results) {
        const field = byId.get(result.fieldId);
        const action = actions.find((item) => item.fieldId === result.fieldId);
        if (!field || !action || action.action === 'skip' || action.action === 'upload' || field.inputType === 'password') continue;
        if (!result.ok) {
          const choice = choices.get(field);
          if (choice) (evidence.fieldMemoryChecks ??= []).push({
            fieldId: field.id, kind: field.kind, status: 'different',
            method: result.method, applyFailed: true, rereadAfterTransition: false, choice,
          });
          if (result.method) noteMethod(host, field, result.method, false);
          noteFailure(host, field, result.error);
          if (result.method) {
            const key = triedKey(host, field);
            tried.set(key, new Set([...(tried.get(key) || []), result.method]));
          }
          continue;
        }
        const target = {
          epoch, ...identity(field), fieldId: field.id, method: result.method || null,
          rereadAfterTransition: false, inputType: String(field.inputType || ''), rawLabel: String(field.label || ''),
          required: Boolean(field.required), action: action.action, value: String(action.value ?? ''),
          options: (field.options || []).slice(0, 300).map((option) => ({ label: String(option?.label ?? option ?? ''), value: String(option?.value ?? '') })),
          maxLength: Number(field.maxLength) > 0 ? Number(field.maxLength) : 0,
          multiline: field.kind === 'textarea',
        };
        if (comparing) wanted.set(`${field.kind}|${labelKey(field)}|${field.name || ''}`, target);
        pending.push({ host, field, target, choice: choices.get(field) });
      }
    },

    /** Only a matching reread after «Save / Next» verifies the method. */
    async afterTransition({ snapshot, moved, before = null, verifiedTransition = true }) {
      const entries = pending;
      pending = [];
      if (!entries.length) return;
      const checks = [];
      for (const entry of entries) {
        const { target } = entry;
        const current = moved ? null : findSameField(snapshot?.fields || [], target);
        target.rereadAfterTransition = Boolean(current && (target.kind === 'checkbox'
          ? typeof current.checked === 'boolean' : current.value != null));
        const comparison = target.rereadAfterTransition ? compareEntry(target, current) : { status: 'unknown' };
        target.rereadAfterTransition &&= verifiedTransition;
        const beforeField = memoryMode === 'shadow' && moved && findSameField(before?.fields || [], target);
        const verifiedBeforeMove = beforeField && !beforeField.invalid && compareEntry(target, beforeField).status === 'same';
        if (!remembering) continue;
        const cause = current?.invalid ? 'value_rejected'
          : comparison.status === 'different'
            ? (['value_missing', 'choice_differs'].includes(comparison.reason) ? 'value_lost' : 'value_mismatch')
            : '';
        checks.push({ host: entry.host, check: {
          fieldId: target.fieldId, kind: target.kind, status: cause ? 'different' : comparison.status,
          method: target.method, rereadAfterTransition: target.rereadAfterTransition,
          ...(entry.choice && { choice: entry.choice }),
        } });
        if (cause || comparison.status === 'same' || verifiedBeforeMove) noteMethod(entry.host, entry.field, target.method, !cause);
        if (cause) {
          noteFailure(entry.host, entry.field, cause);
          if (target.method) {
            const key = triedKey(entry.host, entry.field);
            tried.set(key, new Set([...(tried.get(key) || []), target.method]));
          }
        }
      }
      const saved = await flush();
      if (checks.length) {
        (evidence.fieldMemoryChecks ??= []).push(...checks.map(({ host, check }) => ({
          ...check,
          ...(check.choice && { noteSaved: Boolean(check.method && check.status !== 'unknown' && saved.has(host)) }),
        })));
      }
    },

    observeAgentFill({ field, action, value, epoch }) {
      if (compareMode !== 'shadow' || field.inputType === 'password') return;
      const key = `${field.kind}|${labelKey(field)}|${field.name || ''}`;
      const planned = wanted.get(key);
      if (planned?.epoch === epoch && !planned.agent) return;
      if (String(value).length >= 3) typed = [...typed, String(value)].slice(-200);
      wanted.set(key, {
        ...identity(field), epoch, fieldId: field.id, inputType: field.inputType, rawLabel: field.label,
        required: Boolean(field.required), action, value, options: field.options || [],
        multiline: field.kind === 'textarea', agent: true,
      });
    },

    /** The values wanted on the page `epoch`, for the comparison. Kept in memory only. */
    wantedFor(epoch) {
      return [...wanted.values()].filter((entry) => entry.epoch === epoch);
    },

    /** The comparison's findings go in the same queue and teach the order of methods. */
    noteComparison({ url, field, cause = '', method = '', ok = false }) {
      const host = hostOf(url);
      if (cause) noteFailure(host, field, cause);
      if (method) noteMethod(host, field, method, ok);
    },

    flush,
  };
}
