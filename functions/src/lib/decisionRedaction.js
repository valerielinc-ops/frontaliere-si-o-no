/**
 * decisionRedaction.js — what leaves for a decision model is the page, not the
 * person. Before decisionModel.js sends a text to any provider it strikes out:
 *   - every value the caller knows (name, e-mail, phone, address, birth date,
 *     any value filled into the form), in the forms a page prints it, compared
 *     without accents; the words of a name also when glued to another word
 *     («Ciao<Surname>,»);
 *   - e-mail addresses, IBANs, Swiss AVS numbers, phone numbers and a birth
 *     date introduced by its label («nato il», «Geburtsdatum»…), known or not.
 * Over-striking is the safe side: a decision never needs the person's data.
 */

import { isoDateOf } from './cvPeriod.js';

export const REDACTION = Object.freeze({
  known: '[personal]',
  email: '[email]',
  phone: '[phone]',
  iban: '[iban]',
  avs: '[avs]',
  birthDate: '[birth-date]',
});

const LETTER_OR_DIGIT = '[\\p{L}\\p{N}]';
const SEPARATORS = '[\\s.\\-/()]*';
const NAME_KEYS = new Set(['name', 'fullName', 'firstName', 'lastName', 'givenName', 'familyName']);
const MIN_KNOWN_LENGTH = 3;
// A name word is struck out even inside a longer word when it is at least this long: a shorter one would cut common words.
const MIN_GLUED_NAME_LENGTH = 4;

const EMAIL = /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}.-]+\.\p{L}{2,}/giu;
const IBAN = /(?<![\p{L}\p{N}])[A-Z]{2}\d{2}(?:[ \u00a0]?[A-Z0-9]{3,4}){3,7}(?![\p{L}\p{N}])/gu;
const AVS = /(?<![\p{L}\p{N}])756[ .]?\d{4}[ .]?\d{4}[ .]?\d{2}(?![\p{L}\p{N}])/gu;
const BIRTH_LABEL = '(?:nato|nata)\\s+(?:il|a)|data\\s+di\\s+nascita|date\\s+of\\s+birth|born(?:\\s+on)?|geburtsdatum|geboren\\s+am|n[ée]e?\\s+le|date\\s+de\\s+naissance';
const BIRTH_DATE = new RegExp(
  `(?<![\\p{L}\\p{N}])((?:${BIRTH_LABEL})\\s*[:\\-]?\\s*)(\\d{1,2}[./-]\\d{1,2}[./-]\\d{2,4}|\\d{4}-\\d{2}-\\d{2}|\\d{1,2}\\.?\\s+\\p{L}+\\s+\\d{4})`,
  'giu',
);
// +41 79 000 00 00, 0041 79…, 079 000 00 00: international or national prefix, then 8-12 more digits.
const PHONE = /(?<![\p{L}\p{N}.])(?:(?:\+|00)\d{1,3}|0\d)(?:[\s.\-/()]{0,2}\d){7,12}(?!\d)/gu;

const escaped = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function dateVariants(text) {
  const iso = isoDateOf(text);
  if (!iso) return [];
  const [year, month, day] = iso.split('-');
  const out = new Set([iso]);
  for (const separator of ['.', '/', '-']) {
    out.add([day, month, year].join(separator));
    out.add([String(Number(day)), String(Number(month)), year].join(separator));
  }
  return [...out];
}

/** Every string value of `known` (an array, or an object whose values may be strings or arrays of them). */
function knownEntries(known) {
  const entries = [];
  const visit = (value, key = '') => {
    if (Array.isArray(value)) value.forEach((item) => visit(item, key));
    else if (value && typeof value === 'object') Object.entries(value).forEach(([k, v]) => visit(v, k));
    else if (typeof value === 'string' || typeof value === 'number') entries.push({ key, value: String(value).trim() });
  };
  visit(known ?? []);
  return entries;
}

/** Letters without their accents; each folded character keeps the span of the original one it came from. */
function foldedView(text) {
  let folded = '';
  const spans = [];
  let index = 0;
  for (const character of text) {
    const plain = character.normalize('NFD').replace(/\p{M}/gu, '');
    for (let i = 0; i < plain.length; i += 1) spans.push([index, index + character.length]);
    folded += plain;
    index += character.length;
  }
  return { folded, spans };
}

const foldAccents = (value) => foldedView(value).folded;

/** Replaces every match of `regex` (written for accent-free text) in `text`, whatever accents the text carries. */
function replaceFolded(text, regex, replacement) {
  const { folded, spans } = foldedView(text);
  let out = '';
  let last = 0;
  for (const match of folded.matchAll(regex)) {
    if (!match[0].length) continue;
    const from = spans[match.index][0];
    const to = spans[match.index + match[0].length - 1][1];
    if (from < last) continue;
    out += text.slice(last, from) + replacement;
    last = to;
  }
  return out + text.slice(last);
}

/** The patterns to strike out, longest first, and the digit runs of known phone numbers. */
function knownPatterns(known) {
  const strings = new Map();
  const phones = new Set();
  const add = (value, glued = false) => {
    const folded = foldAccents(value);
    strings.set(folded, Boolean(strings.get(folded)) || glued);
  };
  for (const { key, value } of knownEntries(known)) {
    const text = value.normalize('NFC');
    if (text.length < MIN_KNOWN_LENGTH) continue;
    add(text);
    for (const date of dateVariants(text)) add(date);
    const digits = text.replace(/\D/g, '');
    if (digits.length >= 7 && digits.length >= text.replace(/[\s+().\-/]/g, '').length - 1) phones.add(digits.slice(-9));
    if (NAME_KEYS.has(key)) {
      const parts = /\s/.test(text) ? text.split(/\s+/) : [text];
      for (const part of parts) {
        if (part.length >= MIN_KNOWN_LENGTH && /^\p{L}[\p{L}'’.-]*$/u.test(part)) add(part, part.length >= MIN_GLUED_NAME_LENGTH);
      }
    }
  }
  const stringPatterns = [...strings].sort((a, b) => b[0].length - a[0].length)
    .map(([value, glued]) => ({
      regex: new RegExp(
        glued
          ? escaped(value)
          : `(?<!${LETTER_OR_DIGIT})${escaped(value).replace(/\s+/g, '\\s+')}(?!${LETTER_OR_DIGIT})`,
        'giu',
      ),
      folded: true,
    }));
  const phonePatterns = [...phones].map((digits) => ({
    regex: new RegExp(`(?<!\\d)(?:\\+|00)?\\d{0,3}${SEPARATORS}${[...digits].join(SEPARATORS)}(?!\\d)`, 'gu'),
    folded: false,
  }));
  return [...stringPatterns, ...phonePatterns];
}

/**
 * @param {unknown} text
 * @param {unknown} [known] values the caller knows about the person: an array of strings, or an object
 *   (`{name, email, phone, address, birthDate, values: [...]}`); the keys name / fullName / firstName /
 *   lastName also strike out each word of the name.
 * @returns {string}
 */
export function redactPersonalData(text, known = []) {
  // E-mails first: a known name inside an address must not cut it in two.
  let out = String(text ?? '').normalize('NFC')
    .replace(EMAIL, REDACTION.email)
    .replace(IBAN, REDACTION.iban)
    .replace(AVS, REDACTION.avs)
    .replace(BIRTH_DATE, (_all, label) => `${label}${REDACTION.birthDate}`);
  for (const { regex, folded } of knownPatterns(known)) {
    out = folded ? replaceFolded(out, regex, REDACTION.known) : out.replace(regex, REDACTION.known);
  }
  return out.replace(PHONE, REDACTION.phone);
}
