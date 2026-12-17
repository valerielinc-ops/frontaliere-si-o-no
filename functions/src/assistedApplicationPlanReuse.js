/**
 * The plan of a form page, kept for the order's next run on the same form.
 *
 * The portal runner asks the model to plan every page and every new round, even for a form it has already
 * planned: slow, and the real send may get another plan than the dry run the candidate saw. Here the model's
 * answer is stored, encrypted with the order's other private data, under a key made of everything the answer
 * depends on; only the model call is skipped. A reused answer goes through the same guards as a fresh one
 * (the caller's `guard`), and is dropped when today's guards no longer give the result they gave when it was
 * stored. Within one order only (the key holds the candidate's facts), 14 days, deleted with the order's data
 * (assistedApplicationRetention.js). Switch: ASSISTED_APPLICATION_PLAN_REUSE, "off" by default.
 *
 * Today's date reaches the plan in two ways, and neither stops a form seen today from being sent tomorrow:
 * the candidate's age (an input of the key, so it changes only on the birthday) and a date the model wrote
 * into the form for the day it planned (a signature, «Data», «Ort, Datum»): such a plan holds only that day.
 */

import { createHash, createHmac } from 'node:crypto';
import { ASSISTED_APPLICATIONS_COLLECTION } from './assistedApplicationConstants.js';
import { decryptJson, encryptJson } from './lib/evidenceCrypto.js';

export const PLAN_REUSE_KEY = 'ASSISTED_APPLICATION_PLAN_REUSE';
export const PLAN_REUSE_DOC_ID = 'plan_reuse';
export const PLAN_REUSE_TTL_MS = 14 * 24 * 60 * 60 * 1000;
/** Bump it when a guard or the way a plan is read changes in a way the guard-result check could not see. */
export const PLAN_REUSE_RULES_VERSION = 1;
const MAX_ENTRIES = 30;
// Firestore stops at 1 MiB a document: the older plans go first, well before that (length of the JSON).
export const MAX_DOC_CHARS = 700_000;

/** Off unless the switch says "on": an absent or unknown value never reuses a plan. */
export function planReuseEnabled(env = process.env) {
  return String(env?.[PLAN_REUSE_KEY] || 'off').trim().toLowerCase() === 'on';
}

const sha = (text) => createHash('sha256').update(text).digest('hex');

/** JSON with sorted keys: the same value always gives the same text. */
export function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item === undefined ? null : item)).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).filter((key) => value[key] !== undefined).sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

// What names a step of a multi-page form, in the path, the query or the fragment.
const STEP_WORD = String.raw`(?:step|page|section|stage|part|phase|tab|screen|view|schritt|seite|abschnitt|etape|étape|passo|pagina|sezione|fase)`;
const STEP_NAME_RE = new RegExp(STEP_WORD, 'i');

/** A path segment or value: a step name or a short number stays, an id, a session or a token becomes `*`. */
function addressPart(part, max = 24) {
  const text = String(part).toLowerCase();
  if (/^\d{1,2}$/.test(text) || (STEP_NAME_RE.test(text) && text.length <= 24)) return text;
  return /\d/.test(text) || text.length > max ? '*' : text;
}

/**
 * The address of a page as far as it tells one step from another: host, path (ids, sessions and tokens replaced
 * by `*`, short numbers and step names kept), the query parameters and the fragment that name a step.
 */
export function anonymizedPageAddress(url) {
  let parsed;
  try { parsed = new URL(url); } catch { return ''; }
  const path = parsed.pathname.split('/').filter(Boolean).map((segment) => addressPart(segment)).join('/');
  const query = [...parsed.searchParams.entries()]
    .filter(([name]) => STEP_NAME_RE.test(name))
    .map(([name, value]) => `${name.toLowerCase()}=${addressPart(value, 40)}`).sort().join('&');
  const fragment = STEP_NAME_RE.test(parsed.hash)
    ? parsed.hash.slice(1).replace(/[^/&?=#]+/g, (part) => addressPart(part)) : '';
  return `${parsed.hostname.toLowerCase()}/${path}${query ? `?${query}` : ''}${fragment ? `#${fragment}` : ''}`;
}

/** The facts the plan was made from: the candidate without the posting, and the posting apart. */
function candidateParts(candidate) {
  const { job = null, ...facts } = candidate && typeof candidate === 'object' ? candidate : {};
  return { facts, job };
}

/** The key of a plan: one HMAC over the digests of every input; changing any one changes the key. */
export function planReuseId({ secret, url, payload, systemPrompt, schema, model, age = null, rulesVersion = PLAN_REUSE_RULES_VERSION }) {
  const { facts, job } = candidateParts(payload?.candidate);
  const components = {
    page: anonymizedPageAddress(url),
    fields: sha(canonicalJson(payload?.form?.fields || [])),
    // Whatever else the model reads of the page (its title...): twin steps with the same fields differ here.
    page_text: sha(canonicalJson(Object.fromEntries(Object.entries(payload?.form || {})
      .filter(([name]) => name !== 'fields' && name !== 'url')))),
    facts: sha(canonicalJson(facts)),
    // The age-threshold rules count against today's date: the age in whole years, not the day.
    age: Number.isInteger(age) ? age : null,
    posting: sha(canonicalJson(job)),
    rules: rulesVersion,
    prompt: sha(`${systemPrompt}\n${canonicalJson(schema)}`),
    model: String(model || ''),
  };
  return createHmac('sha256', secret).update(canonicalJson(components)).digest('hex');
}

const zurichDayFormat = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Zurich', year: 'numeric', month: '2-digit', day: '2-digit' });
/** The calendar day (YYYY-MM-DD) in Zurich, where the candidate and the portals are. */
export const zurichDay = (ms) => zurichDayFormat.format(new Date(ms));
const utcDay = (ms) => new Date(ms).toISOString().slice(0, 10);

const DATE_TOKEN_RE = /(?<!\d)(\d{1,4})([./-])(\d{1,2})\2(\d{1,4})(?!\d)/g;
const pad = (value) => String(value).padStart(2, '0');

/** Every calendar day (YYYY-MM-DD) a date-like token of the text can mean: ISO, dd.mm.yyyy, dd/mm/yyyy and mm/dd/yyyy. */
export function datesIn(text) {
  const days = new Set();
  const add = (year, month, day) => {
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) days.add(`${year}-${pad(month)}-${pad(day)}`);
  };
  for (const [, a, , b, c] of String(text ?? '').matchAll(DATE_TOKEN_RE)) {
    if (a.length === 4 && c.length <= 2) add(a, Number(b), Number(c));
    else if (c.length === 4 && a.length <= 2) {
      add(c, Number(b), Number(a));
      add(c, Number(a), Number(b));
    }
  }
  return days;
}

/** The dates the candidate's own data states: a value that is a date and nothing else (not a timestamp). */
function candidateDates(value, found = new Set(), depth = 0) {
  if (typeof value === 'string') {
    if (/^\s*\d{1,4}[./-]\d{1,2}[./-]\d{1,4}\s*$/.test(value)) for (const day of datesIn(value)) found.add(day);
  } else if (depth < 8 && value && typeof value === 'object') {
    for (const item of Object.values(value)) candidateDates(item, found, depth + 1);
  }
  return found;
}

/**
 * Whether a stored plan holds today's date written into the form for the day it was made (a signature, «Data»,
 * «Ort, Datum»), a date the candidate's data does not state, and that day is over. Such a plan would put an old
 * date on the form: it is good for that day only (Zurich; the UTC day too when the model wrote that one).
 */
export function planHoldsPastDate({ raw, candidate, at, nowMs }) {
  const stated = candidateDates(candidate);
  const bound = new Map([[utcDay(at), utcDay(nowMs)], [zurichDay(at), zurichDay(nowMs)]]);
  for (const action of Array.isArray(raw?.actions) ? raw.actions : []) {
    for (const day of datesIn(action?.value)) {
      if (bound.has(day) && !stated.has(day) && bound.get(day) !== day) return true;
    }
  }
  return false;
}

/** A value against the JSON schema subset the plan schema uses (type, enum, properties, required, items). */
export function matchesSchema(value, schema) {
  if (!schema || typeof schema !== 'object') return true;
  const types = [].concat(schema.type || []);
  const typeOf = (item) => (item === null ? 'null' : Array.isArray(item) ? 'array'
    : Number.isInteger(item) ? 'integer' : typeof item);
  if (types.length && !types.some((type) => type === typeOf(value) || (type === 'number' && typeOf(value) === 'integer'))) return false;
  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) return false;
  if (Array.isArray(value)) return !schema.items || value.every((item) => matchesSchema(item, schema.items));
  if (value && typeof value === 'object') {
    const properties = schema.properties || {};
    if ((schema.required || []).some((key) => !Object.hasOwn(value, key))) return false;
    if (schema.additionalProperties === false && Object.keys(value).some((key) => !Object.hasOwn(properties, key))) return false;
    return Object.entries(properties).every(([key, sub]) => !Object.hasOwn(value, key) || matchesSchema(value[key], sub));
  }
  return true;
}

/** The order's stored plans: `automation/plan_reuse`, one encrypted envelope per key. */
export function planReuseStore({ db, orderId, key, nowMs = () => Date.now() }) {
  const ref = db.collection(ASSISTED_APPLICATIONS_COLLECTION).doc(String(orderId)).collection('automation').doc(PLAN_REUSE_DOC_ID);
  return {
    async get(id) {
      const entry = (await ref.get()).data()?.entries?.[id];
      if (!entry?.enc || !(Number(entry.expiresAt) > nowMs())) return null;
      try { return decryptJson(entry.enc, key); } catch { return null; }
    },
    /** Adds one plan, newest first, keeping the document under MAX_DOC_CHARS; a plan that alone exceeds it is not stored. */
    async put(id, payload) {
      const now = nowMs();
      const fresh = { at: now, expiresAt: now + PLAN_REUSE_TTL_MS, enc: encryptJson(payload, key) };
      if (JSON.stringify({ entries: { [id]: fresh } }).length > MAX_DOC_CHARS) return false;
      await db.runTransaction(async (transaction) => {
        const others = Object.entries((await transaction.get(ref)).data()?.entries || {})
          .filter(([otherId, entry]) => otherId !== id && Number(entry?.expiresAt) > now)
          .sort((a, b) => Number(b[1].at) - Number(a[1].at));
        const kept = [[id, fresh]];
        for (const other of others.slice(0, MAX_ENTRIES - 1)) {
          if (JSON.stringify({ entries: Object.fromEntries([...kept, other]) }).length > MAX_DOC_CHARS) break;
          kept.push(other);
        }
        transaction.set(ref, { entries: Object.fromEntries(kept) });
      });
      return true;
    },
  };
}

/**
 * The `reuse` that planPage takes. `plan` returns what `guard` makes of the model's answer, from the store
 * when the same form was planned before, else from `ask`; the counters are for the run's summary.
 */
export function createPlanReuse({ store, secret, model, nowMs = () => Date.now(), log = () => {} }) {
  const stats = { reused: 0, modelCalls: 0, discarded: 0, bypassed: 0, repeated: 0 };
  // The keys planned in this run: a page that comes back within it was not settled by its first plan.
  const seen = new Set();
  const digestOf = (guarded) => sha(canonicalJson(JSON.parse(JSON.stringify(guarded))));
  return {
    stats: () => ({ ...stats, callsAvoided: stats.reused }),
    async plan({ url, payload, fields, errors, systemPrompt, schema, age = null, ask, guard }) {
      // The portal refused a value: this is a repair, never the plan that was sent.
      if ((Array.isArray(errors) && errors.length) || fields.some((field) => field?.invalid)) {
        stats.bypassed += 1;
        stats.modelCalls += 1;
        return guard(await ask());
      }
      const id = planReuseId({ secret, url, payload, systemPrompt, schema, model, age });
      const again = seen.has(id);
      seen.add(id);
      if (again) {
        stats.repeated += 1;
        log('plan reuse: the same page came back in this run, planning again');
      }
      let stored = null;
      try { stored = again ? null : await store.get(id); } catch { stored = null; }
      if (stored) {
        try {
          if (matchesSchema(stored.raw, schema)
            && !planHoldsPastDate({ raw: stored.raw, candidate: payload?.candidate, at: stored.at, nowMs: nowMs() })) {
            const guarded = guard(stored.raw);
            if (digestOf(guarded) === stored.guarded) {
              stats.reused += 1;
              return guarded;
            }
          }
        } catch { /* a stored plan the guards cannot read is a plan to make again */ }
        stats.discarded += 1;
        log('plan reuse: stored plan no longer valid, planning again');
      }
      const raw = await ask();
      stats.modelCalls += 1;
      // Stored as the model gave it, before the guard can touch it.
      const rawCopy = JSON.parse(JSON.stringify(raw));
      const guarded = guard(raw);
      if (matchesSchema(rawCopy, schema)) {
        try { await store.put(id, { raw: rawCopy, guarded: digestOf(guarded), at: nowMs() }); } catch { /* the plan stands without its copy */ }
      }
      return guarded;
    },
  };
}
