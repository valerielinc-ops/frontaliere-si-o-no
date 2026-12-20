/**
 * The last look before the final button: for every field the runner filled on this page, the value it wanted against
 * the value the page shows now.
 *
 * Until now the runner only checked that required fields were not EMPTY. Here a field can also be filled with
 * something else (a date the portal read the other way round, a menu on another option, a box left unticked). The
 * comparison normalizes what portals change on their own: spaces, case, accents and punctuation, date and phone
 * formats, the label of an option against its code, the text a portal cuts at its length limit.
 *
 * A difference on a required or sensitive field (contact, dates, permit, pay, consents) is corrected once or twice
 * with another filling method and compared again; if it stays, the send does not start and the cause is
 * `portal_field_value_mismatch`. A difference on an optional field is only reported. What cannot be decided (a date
 * that could be read both ways, an option not in the list read) is reported, never blocking.
 *
 * Switch ASSISTED_APPLICATION_PRESUBMIT_COMPARE: "off" (default) does nothing; "shadow" compares and records, changes
 * nothing, blocks nothing; "on" corrects and blocks. The values wanted live in memory for the run; the findings carry
 * the question's label (cleaned) and a reason code, never a value.
 */

import { DEFAULT_METHOD, FIELD_METHODS, methodFamily } from './field-methods.mjs';
import { cleanQuestionLabel, findSameField } from './field-memory.mjs';
import { fitToLength } from './fill.mjs';

export const PRESUBMIT_COMPARE_KEY = 'ASSISTED_APPLICATION_PRESUBMIT_COMPARE';
export const PORTAL_FIELD_MISMATCH = 'portal_field_value_mismatch';
const MODES = new Set(['off', 'shadow', 'on']);
/** Rounds of «correct with another method, compare again» before the send is stopped. */
export const MAX_CORRECTION_ROUNDS = 2;

export function presubmitCompareMode(env = process.env) {
  const value = String(env?.[PRESUBMIT_COMPARE_KEY] || 'off').trim().toLowerCase();
  return MODES.has(value) ? value : 'off';
}

const squash = (value) => String(value ?? '').normalize('NFC').replace(/\s+/g, ' ').trim().toLowerCase();
/** Letters and digits only, accents folded: «Via Esempio, 1» = «via esempio 1». */
const alnum = (value) => String(value ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

/** 'YYYY-MM-DD', 'YYYY-MM' or '' for the date forms portals show (ISO, 12.05.1990, 12/05/1990, 12-5-1990, 05/1990). */
export function dateKey(value) {
  const text = String(value ?? '').trim();
  let match = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T\s].*)?$/.exec(text);
  if (match) return `${match[1]}-${match[2].padStart(2, '0')}-${match[3].padStart(2, '0')}`;
  match = /^(\d{1,2})[./-](\d{1,2})[./-](\d{4})$/.exec(text);
  if (match) return `${match[3]}-${match[2].padStart(2, '0')}-${match[1].padStart(2, '0')}`;
  match = /^(\d{4})-(\d{1,2})$/.exec(text);
  if (match) return `${match[1]}-${match[2].padStart(2, '0')}`;
  match = /^(\d{1,2})[./-](\d{4})$/.exec(text);
  if (match) return `${match[2]}-${match[1].padStart(2, '0')}`;
  return '';
}

/** The same date with day and month read the other way, when both could be either; '' otherwise. */
const swappedDate = (key) => {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key);
  if (!match || Number(match[2]) > 12 || Number(match[3]) > 12 || match[2] === match[3]) return '';
  return `${match[1]}-${match[3]}-${match[2]}`;
};

/** Digits of a phone number without the international prefix marker and the national zero. */
export function phoneDigits(value) {
  // «+41 (0)79…»: the zero in brackets is the national one, not part of the number.
  let digits = String(value ?? '').replace(/\(0\)/g, '').replace(/\D/g, '');
  if (digits.startsWith('00')) digits = digits.slice(2);
  else if (digits.startsWith('0')) digits = digits.slice(1);
  return digits;
}

const phonesMatch = (a, b) => {
  const left = phoneDigits(a);
  const right = phoneDigits(b);
  if (!left || !right) return false;
  if (left === right) return true;
  // One shows the national number and the other the same with an international prefix in front: nothing else in front counts.
  const [short, long] = left.length <= right.length ? [left, right] : [right, left];
  return short.length >= 7 && long.endsWith(short) && DIAL_PREFIXES.includes(long.slice(0, long.length - short.length));
};
const DIAL_PREFIXES = ['41', '39', '33', '49', '43', '423'];

const SENSITIVE_LABEL = /e-?mail|phone|telefon|cellul|mobile|handy|natel|birth|geburt|nascita|naissance|nationalit|nazional|permit|permesso|bewilligung|autorisation|salary|salari|gehalt|lohn|iban|\bahv\b|\bavs\b|address|indirizzo|adresse|stra(?:ss|ß)e|postal|\bplz\b|\bcap\b|consent|consenso|zustimm|einwillig|privacy|datenschutz/i;
const DATE_LABEL = /date|datum|\bdata\b|geburt|nascita|naissance|birth/i;
const PHONE_LABEL = /phone|telefon|cellul|mobile|handy|natel/i;

/** One of the kinds a wrong value costs the candidate dearly: contact, dates, permit, pay, address, consents. */
export function isSensitiveKind(entry) {
  return ['email', 'tel', 'date'].includes(entry.inputType)
    || (entry.kind === 'checkbox' && entry.action === 'check')
    || SENSITIVE_LABEL.test(entry.rawLabel || entry.label);
}

/** A required field, or a sensitive kind. */
export function isSensitiveEntry(entry) {
  return Boolean(entry.required) || isSensitiveKind(entry);
}

// A free text (a motivation, a note) loses nothing that matters when a portal cuts it; a short answer does.
const FREE_TEXT_CHARS = 100;
const isFreeText = (entry) => entry.multiline || String(entry.value).length >= FREE_TEXT_CHARS;

const findOption = (options, text) => {
  const wanted = alnum(text);
  if (!wanted) return null;
  return options.find((option) => alnum(option.label) === wanted || (option.value !== '' && alnum(option.value) === wanted)) || null;
};
const optionKey = (option) => (option ? alnum(option.value !== '' ? option.value : option.label) : null);

/**
 * One field: 'same', 'different' or 'unknown' (cannot be decided from what the page shows).
 * @returns {{status: 'same'|'different'|'unknown', reason: string}}
 */
export function compareEntry(entry, field) {
  const same = { status: 'same', reason: '' };
  const different = (reason) => ({ status: 'different', reason });
  const unknown = (reason) => ({ status: 'unknown', reason });
  if (entry.kind === 'checkbox') {
    return Boolean(field.checked) === (entry.action === 'check') ? same : different('choice_differs');
  }
  const shown = String(field.value ?? '');
  const options = entry.options.length ? entry.options : (field.options || []).map((option) => ({ label: String(option?.label ?? option ?? ''), value: String(option?.value ?? '') }));
  if (!squash(shown)) return different('value_missing');

  if (['select', 'radio', 'listbox', 'combobox'].includes(entry.kind) && options.length) {
    const wantedChoice = findOption(options, entry.value);
    const shownChoice = findOption(options, shown);
    if (wantedChoice && shownChoice) return optionKey(wantedChoice) === optionKey(shownChoice) ? same : different('option_differs');
    if (wantedChoice && !shownChoice) {
      // The page shows no option of the list: a decoration around the wanted label (whole words) is only reported; with every
      // option coded, something that is none of them is a different answer.
      const labelWords = words(wantedChoice.label);
      const shownChoiceWords = words(shown);
      if (containsWords(shownChoiceWords, labelWords) || containsWords(labelWords, shownChoiceWords)) return unknown('shown_not_in_options');
      return options.every((option) => option.value !== '') ? different('option_differs') : unknown('shown_not_in_options');
    }
    return unknown('wanted_not_in_options');
  }

  const dateLike = entry.inputType === 'date' || entry.kind === 'date' || (DATE_LABEL.test(entry.rawLabel || entry.label) && dateKey(entry.value));
  if (dateLike) {
    const wantedKey = dateKey(entry.value);
    const shownKey = dateKey(shown);
    if (wantedKey && shownKey) {
      if (wantedKey === shownKey) return same;
      return swappedDate(wantedKey) === shownKey ? unknown('date_read_both_ways') : different('date_differs');
    }
    if (!wantedKey) return unknown('wanted_date_unreadable');
    return alnum(shown) === alnum(entry.value) ? same : unknown('shown_date_unreadable');
  }

  if (entry.inputType === 'tel' || PHONE_LABEL.test(entry.rawLabel || entry.label)) {
    if (phonesMatch(entry.value, shown)) return same;
    // A phone number the page shows split in prefix and number, or a label that is not a phone: say what we know.
    return entry.inputType === 'tel' ? different('phone_differs') : unknown('phone_unclear');
  }

  if (entry.inputType === 'email') return squash(entry.value) === squash(shown) ? same : different('email_differs');

  if (entry.inputType === 'number' || /^(?:numeric|decimal)$/i.test(String(field.inputMode || ''))) {
    const a = Number(String(entry.value).replace(/[^\d.,-]/g, '').replace(',', '.'));
    const b = Number(String(shown).replace(/[^\d.,-]/g, '').replace(',', '.'));
    if (Number.isFinite(a) && Number.isFinite(b)) return a === b ? same : different('number_differs');
  }

  const wanted = squash(entry.value);
  const seen = squash(shown);
  if (wanted === seen || alnum(wanted) === alnum(seen)) return same;
  // A portal that cuts a text at its declared limit shows the wanted text cut exactly there: either at the limit or at the sentence end
  // fitToLength (fill.mjs) keeps. A start that is merely a start of the wanted text is not the cut.
  if (entry.maxLength && String(entry.value).length > entry.maxLength
    && [String(entry.value).slice(0, entry.maxLength), fitToLength(entry.value, entry.maxLength)].some((cut) => squash(cut) === seen)) {
    // Cut to a limit, an address, a name or a number loses what it said and a person looks; a long free text, even required, is normal.
    return isFreeText(entry) && !isSensitiveKind(entry) ? same : different('cut_at_limit');
  }
  const a = alnum(wanted);
  const b = alnum(seen);
  const wantedWords = words(wanted);
  const shownWords = words(seen);
  // The portal shows MORE (a unit, a city after the street): what was wanted is there as whole words, reported and not blocking.
  // «Via Roma 1» inside «Via Roma 10» is another number, not the same words.
  if (a && b.includes(a)) return containsWords(shownWords, wantedWords) ? unknown('shown_longer') : different('value_differs');
  // The portal shows LESS than was wanted. A piece missing at the start or in the middle («ario.rossi» for «mario.rossi»), or
  // less than half left, is a different value; a cut that keeps whole leading words («Via Esempio 1» of «Via Esempio 1, 6900
  // Lugano») may be a display limit: reported, never blocking.
  if (b && b.length < a.length && (a.includes(b) || isSubsequence(shownWords, wantedWords))) {
    const leadingWords = shownWords.every((word, index) => word === wantedWords[index]);
    return leadingWords && b.length * 2 >= a.length ? unknown('shown_shorter') : different('value_shorter');
  }
  return different('value_differs');
}

const words = (value) => squash(value).normalize('NFD').replace(/[\u0300-\u036f]/g, '').split(/[^\p{L}\p{N}]+/u).filter(Boolean);
/** The words of `small` as a run of consecutive words of `big`. */
const containsWords = (big, small) => small.length > 0
  && big.some((_, start) => small.every((word, offset) => big[start + offset] === word));
const isSubsequence = (small, big) => {
  let at = 0;
  for (const word of big) if (word === small[at]) at += 1;
  return at === small.length;
};

/**
 * @param {Array<object>} wantedEntries entries from field-memory afterApply
 * @param {Array<object>} fields a fresh reading of the page
 */
export function compareWanted(wantedEntries, fields) {
  const blocking = [];
  const warnings = [];
  const checks = [];
  let checked = 0;
  for (const entry of wantedEntries) {
    if (!entry.value && entry.kind !== 'checkbox') continue;
    const field = findSameField(fields, entry);
    const readable = field && (entry.kind === 'checkbox' ? typeof field.checked === 'boolean' : field.value != null);
    const result = readable ? compareEntry(entry, field) : { status: 'unknown' };
    checks.push({ entry, field, status: result.status });
    if (!readable) continue;
    checked += 1;
    if (result.status === 'same') continue;
    const item = { entry, field, reason: result.reason };
    if (result.status === 'different' && isSensitiveEntry(entry)) blocking.push(item);
    else warnings.push(item);
  }
  return { checked, blocking, warnings, checks };
}

const publicFinding = (item, values) => ({
  label: cleanQuestionLabel(item.entry.rawLabel, values) || '(senza etichetta)', reason: item.reason, required: Boolean(item.entry.required),
});

/** The method to correct a field with at round `round` (1-based): the next ones after the usual, never the one that left the difference. */
export function correctionMethod(field, round) {
  const family = methodFamily(field);
  if (!family) return null;
  const others = FIELD_METHODS[family].filter((method) => method !== DEFAULT_METHOD[family]);
  return others[Math.min(round - 1, others.length - 1)];
}

/**
 * The comparison before the final button. In "on", corrects and compares again; returns `blocked: true` when a required
 * or sensitive field still differs, which the caller turns into the stop `portal_field_value_mismatch`.
 *
 * @param {{
 *   mode: string, epoch: number, url: string, memory: ReturnType<import('./field-memory.mjs').createFieldMemory>,
 *   extract: () => Promise<{fields: object[]}>,
 *   apply: (fields: object[], actions: object[], methodFor: (field: object) => string|null) => Promise<Array<{fieldId: string, ok: boolean}>>,
 *   evidence?: object, log?: (line: string) => void,
 * }} input
 */
export async function comparePlannedValues({ mode, epoch, url, memory, extract, apply, evidence = {}, log = () => {} }) {
  if (mode === 'off') return { blocked: false };
  const wanted = memory.wantedFor(epoch);
  if (!wanted.length) return { blocked: false };
  const values = wanted.map((entry) => entry.value);
  let snapshot = (await extract().catch(() => null)) || { fields: [] };
  let outcome = compareWanted(wanted, snapshot.fields);
  const firstBlocking = outcome.blocking.map((item) => item.entry);
  let round = 0;
  const corrected = new Map(); // `${kind}|${label}` -> method that fixed it
  while (mode === 'on' && outcome.blocking.length && round < MAX_CORRECTION_ROUNDS) {
    round += 1;
    const methods = new Map();
    const actions = outcome.blocking.map(({ entry, field }) => {
      const method = correctionMethod(field, round);
      if (method) methods.set(field.id, method);
      return { fieldId: field.id, action: entry.action, value: entry.value, source: 'precompare', evidence: '' };
    });
    const applied = await apply(outcome.blocking.map((item) => item.field), actions, (field) => methods.get(field.id) || null).catch(() => []);
    for (const { entry, field } of outcome.blocking) {
      const result = applied.find((item) => item.fieldId === field.id);
      if (result?.ok) corrected.set(entry, { method: result.method || methods.get(field.id) || null, field });
    }
    snapshot = await extract().catch(() => snapshot);
    outcome = compareWanted(wanted, snapshot.fields);
  }
  const matched = new Set(outcome.checks.filter((item) => item.status === 'same').map((item) => item.entry));
  // What the comparison found teaches the order of methods and fills the work queue.
  for (const entry of firstBlocking) {
    const fixed = corrected.get(entry);
    const field = fixed?.field || findSameField(snapshot.fields, entry) || entry;
    memory.noteComparison({ url, field: { ...field, label: entry.rawLabel }, cause: 'value_mismatch' });
    if (fixed?.method && matched.has(entry)) memory.noteComparison({ url, field, method: fixed.method, ok: true });
  }
  for (const item of outcome.warnings) {
    memory.noteComparison({ url, field: { ...item.field, label: item.entry.rawLabel }, cause: item.reason === 'value_differs' || item.reason === 'option_differs' ? 'value_differs_optional' : 'value_unclear' });
  }
  evidence.presubmitCompare = {
    mode,
    checked: outcome.checked,
    fields: outcome.checks.map(({ entry, status }) => ({
      fieldId: entry.fieldId, kind: entry.kind, status, required: Boolean(entry.required),
      method: corrected.get(entry)?.method ?? entry.method ?? null,
      rereadAfterTransition: corrected.has(entry) ? false : Boolean(entry.rereadAfterTransition),
    })),
    corrected: firstBlocking.length - outcome.blocking.length,
    blocking: outcome.blocking.map((item) => publicFinding(item, values)),
    warnings: outcome.warnings.slice(0, 20).map((item) => publicFinding(item, values)),
  };
  if (mode === 'shadow') {
    const differences = {};
    for (const { reason } of [...outcome.blocking, ...outcome.warnings]) {
      if (reason) differences[reason] = (differences[reason] || 0) + 1;
    }
    (evidence.presubmitShadowObservations ??= []).push({ rows: outcome.checks.length, differences });
  }
  Object.defineProperty(evidence, 'presubmitReviewValues', {
    configurable: true,
    value: outcome.checks.flatMap(({ entry, field, status }, index) => status === 'different' ? [{
      index,
      approved: entry.kind === 'checkbox' ? entry.action === 'check' : entry.value,
      reread: entry.kind === 'checkbox' ? field.checked : field.value,
    }] : []),
  });
  await memory.flush();
  if (outcome.blocking.length || outcome.warnings.length) {
    log(`pre-submit comparison: ${outcome.blocking.length} blocking, ${outcome.warnings.length} reported (${mode})`);
  }
  return { blocked: mode === 'on' && outcome.blocking.length > 0, ...evidence.presubmitCompare };
}
