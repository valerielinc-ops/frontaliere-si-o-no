/**
 * social-explainer-facts.mjs — the blocking fact validator of the explainer
 * scripts.
 *
 * A video that talks must not say anything the page it was made from does not
 * say. Every number, percentage, amount, date and time, every article/law
 * reference, acronym and institution name found in what the voice pronounces
 * (`say`) or the card shows (`show`) must be present in the source text. The
 * comparison is on MEANING, not on spelling: 1.250 = 1'250 = 1250 =
 * «milleduecentocinquanta», 80% = «80 per cento» = «ottanta per cento»,
 * 17/07/2023 = «17 luglio 2023».
 *
 * Pure module: no filesystem, no network. The same extractor runs on the
 * source and on the script, so both sides agree on what a «fact» is.
 */

const MONTHS = Object.freeze({
  gennaio: 1, febbraio: 2, marzo: 3, aprile: 4, maggio: 5, giugno: 6,
  luglio: 7, agosto: 8, settembre: 9, ottobre: 10, novembre: 11, dicembre: 12,
});
const MONTH_ALTERNATION = Object.keys(MONTHS).join('|');

/** Written in capitals but harmless: currencies and everyday abbreviations. */
export const ACRONYM_ALLOWLIST = Object.freeze(new Set([
  'CHF', 'EUR', 'USD', 'OK', 'PDF', 'ID', 'SMS', 'TV', 'CV', 'TI', 'CH', 'IT',
]));

const INSTITUTION_HEADS = 'Ufficio|Dipartimento|Agenzia|Istituto|Cassa|Consiglio|Segreteria|Servizio|Ministero|Tribunale|Commissione|Autorità|Ispettorato|Fondazione|Banca|Camera|Sezione|Direzione|Amministrazione|Ente|Sportello|Cantone|Comune|Confederazione';
const ENTITY_STOP = new Set(['che', 'e', 'ed', 'è', 'ha', 'hanno', 'può', 'possono', 'si', 'non', 'deve', 'devono', 'ti', 'ci', 'in', 'a', 'da', 'se', 'ma', 'o', 'come', 'quando', 'dove', 'chiede', 'dice', 'indica', 'prevede', 'ricorda', 'spiega']);

/** Lowercase, no accents, ASCII apostrophes, single spaces: the form used to compare names. */
export function foldText(text) {
  return String(text ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[’‘`´]/g, "'")
    .replace(/[\u00a0\u202f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// ───────────────────────── Italian number words ─────────────────────────

const UNITS = Object.freeze({
  zero: 0, due: 2, tre: 3, quattro: 4, cinque: 5, sei: 6, sette: 7, otto: 8, nove: 9,
  dieci: 10, undici: 11, dodici: 12, tredici: 13, quattordici: 14, quindici: 15,
  sedici: 16, diciassette: 17, diciotto: 18, diciannove: 19,
});
const UNIT_FOR_COMPOUND = Object.freeze({ uno: 1, ...UNITS });
const TENS = Object.freeze({
  venti: 20, trenta: 30, quaranta: 40, cinquanta: 50, sessanta: 60, settanta: 70, ottanta: 80, novanta: 90,
});

function foldWord(word) {
  return String(word).toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
}

/** 0–99 as a single word: «ventitre», «ottantuno», «quarantotto», «tredici». */
function parseUnderHundred(word) {
  if (word === '') return 0;
  if (Object.hasOwn(UNIT_FOR_COMPOUND, word)) return UNIT_FOR_COMPOUND[word];
  for (const [tens, value] of Object.entries(TENS)) {
    const stem = tens.slice(0, -1); // «vent», «trent»…
    if (word === tens) return value;
    for (const form of [tens, stem]) {
      if (word.startsWith(form)) {
        const rest = word.slice(form.length);
        if (rest && Object.hasOwn(UNIT_FOR_COMPOUND, rest)) {
          const unit = UNIT_FOR_COMPOUND[rest];
          if (unit > 0 && unit < 10) return value + unit;
        }
      }
    }
  }
  return null;
}

/** 0–999 as one word: «duecentocinquanta», «cento», «centottanta». */
function parseUnderThousand(word) {
  if (word === '') return 0;
  // «cento» + «ottanta» drops a vowel: «centottanta», «duecentotto».
  const hundred = /^(.*?)cent(?:(?=ott)|o)(.*)$/.exec(word);
  if (hundred) {
    const prefix = hundred[1];
    const multiplier = prefix === '' ? 1 : (Object.hasOwn(UNIT_FOR_COMPOUND, prefix) ? UNIT_FOR_COMPOUND[prefix] : null);
    if (multiplier === null || multiplier === 0) return null;
    const rest = parseUnderHundred(hundred[2]);
    return rest === null ? null : multiplier * 100 + rest;
  }
  return parseUnderHundred(word);
}

/**
 * One Italian cardinal written as a single word (up to millions):
 * «milleduecentocinquanta» → 1250, «ventimila» → 20000, «tre» → 3.
 * Returns null for anything that is not wholly a number.
 */
export function parseItalianNumberWord(rawWord) {
  const word = foldWord(rawWord).replace(/[^a-z]/g, '');
  if (!word) return null;
  if (word === 'un' || word === 'uno' || word === 'una') return null; // articles, never a claim
  let rest = word;
  let total = 0;
  const million = /^(.*?)(milione|milioni)(.*)$/.exec(rest);
  if (million) {
    const head = million[1] === '' ? 1 : parseUnderThousand(million[1]);
    if (head === null) return null;
    total += head * 1_000_000;
    rest = million[3];
  }
  const thousand = /^(.*?)(mila|mille)(.*)$/.exec(rest);
  if (thousand && rest.includes('mil')) {
    const head = thousand[2] === 'mille' && thousand[1] === '' ? 1 : (thousand[1] === '' ? null : parseUnderThousand(thousand[1]));
    if (head === null || head === 0) return null;
    total += head * 1000;
    rest = thousand[3];
  }
  const tail = parseUnderThousand(rest);
  if (tail === null) return null;
  const value = total + tail;
  return Number.isFinite(value) ? value : null;
}

// ───────────────────────── claim extraction ─────────────────────────

/** Canonical key of a numeric value: no trailing zeros, no exponent. */
function numberKey(value) {
  return String(Number(Number(value).toFixed(6)));
}

function parseDigits(raw) {
  const text = String(raw).replace(/[\u00a0\u202f]/g, ' ');
  if (/^\d{1,3}(?:[.'’ ]\d{3})+(?:,\d+)?$/.test(text) && !/^0[.'’ ]/.test(text)) {
    const [integer, decimals = ''] = text.split(',');
    return Number(`${integer.replace(/[.'’ ]/g, '')}${decimals ? `.${decimals}` : ''}`);
  }
  return Number(text.replace(',', '.'));
}

const DIGITS = /(?<![\p{L}\d])(\d{1,3}(?:[.'’\u202f\u00a0 ]\d{3})+(?:,\d+)?|\d+(?:[.,]\d+)?)(?!\d)/gu;
const PERCENT_AFTER = /^\s*(?:%|per\s*cento\b|percento\b)/iu;

function blank(text, start, end) {
  return `${text.slice(0, start)}${' '.repeat(end - start)}${text.slice(end)}`;
}

/**
 * Everything a script or a page can state as a checkable fact.
 *
 * @param {string} rawText
 * @param {{ decorative?: boolean }} [opts] decorative text (kickers, stamps,
 *   badges) is still checked for numbers and dates but not for acronyms/entities.
 * @returns {{ numbers: Array<{key:string, raw:string, percent:boolean}>,
 *   dates: Array<{d:number|null,m:number,y:number|null,raw:string}>,
 *   times: string[], articles: Array<{key:string, raw:string}>,
 *   acronyms: string[], entities: Array<{key:string, raw:string}> }}
 */
export function extractFacts(rawText, { decorative = false } = {}) {
  let text = String(rawText ?? '').replace(/[\u00a0\u202f]/g, ' ');
  const facts = { numbers: [], dates: [], times: [], articles: [], acronyms: [], entities: [] };

  // 1) dates (consumed first: their digits are not separate numbers)
  const dateRules = [
    [/\b(\d{1,2})[/.](\d{1,2})[/.](\d{4}|\d{2})\b/gu, (m) => ({ d: +m[1], m: +m[2], y: m[3].length === 2 ? 2000 + +m[3] : +m[3] })],
    [/\b(\d{4})-(\d{2})-(\d{2})\b/gu, (m) => ({ d: +m[3], m: +m[2], y: +m[1] })],
    [new RegExp(`\\b(\\d{1,2})\\s*[°º]?\\s+(${MONTH_ALTERNATION})(?:\\s+(\\d{4}))?\\b`, 'giu'), (m) => ({ d: +m[1], m: MONTHS[m[2].toLowerCase()], y: m[3] ? +m[3] : null })],
    [new RegExp(`\\b(${MONTH_ALTERNATION})\\s+(\\d{4})\\b`, 'giu'), (m) => ({ d: null, m: MONTHS[m[1].toLowerCase()], y: +m[2] })],
  ];
  for (const [regex, build] of dateRules) {
    for (const match of [...text.matchAll(regex)]) {
      const date = build(match);
      if (date.m >= 1 && date.m <= 12 && (date.d === null || (date.d >= 1 && date.d <= 31))) {
        facts.dates.push({ ...date, raw: match[0] });
        text = blank(text, match.index, match.index + match[0].length);
      }
    }
  }

  // 2) clock times
  for (const match of [...text.matchAll(/\b([01]?\d|2[0-3]):([0-5]\d)\b/gu)]) {
    facts.times.push(`${String(+match[1]).padStart(2, '0')}:${match[2]}`);
    text = blank(text, match.index, match.index + match[0].length);
  }

  // 3) article references: «art. 9», «articolo 9a»
  for (const match of [...text.matchAll(/\bart(?:icol[oi])?\.?\s*(\d+[a-z]?)\b/giu)]) {
    facts.articles.push({ key: match[1].toLowerCase(), raw: match[0] });
    text = blank(text, match.index, match.index + match[0].length);
  }

  // 4) digit numbers (and whether a percent follows)
  for (const match of [...text.matchAll(DIGITS)]) {
    const value = parseDigits(match[1]);
    if (!Number.isFinite(value)) continue;
    const after = text.slice(match.index + match[0].length, match.index + match[0].length + 12);
    facts.numbers.push({ key: numberKey(value), raw: match[0], percent: PERCENT_AFTER.test(after) });
  }

  // 5) number words
  const wordMatches = [...text.matchAll(/\p{L}+/gu)];
  for (let i = 0; i < wordMatches.length; i += 1) {
    const word = wordMatches[i][0];
    const value = parseItalianNumberWord(word);
    if (value === null) continue;
    // «ottanta per cento»: that «cento» is the percent sign, not a hundred.
    if (foldWord(word) === 'cento' && foldWord(wordMatches[i - 1]?.[0] ?? '') === 'per') continue;
    const next = wordMatches[i + 1]?.[0]?.toLowerCase() ?? '';
    // «sei» is far more often the verb: a number only before a unit, never alone.
    if (foldWord(word) === 'sei' && !/^(mesi|anni|giorni|settimane|ore|minuti|mila|euro|franchi|per|volte|punti)$/u.test(next)) continue;
    const afterIndex = wordMatches[i].index + word.length;
    const after = text.slice(afterIndex, afterIndex + 12);
    let finalValue = value;
    let consumed = 0;
    if (/^(milion[ei]|miliard[oi])$/u.test(next) && value < 1000) {
      finalValue = value * (next.startsWith('milion') ? 1_000_000 : 1_000_000_000);
      consumed = 1;
    }
    facts.numbers.push({ key: numberKey(finalValue), raw: word, percent: PERCENT_AFTER.test(after) });
    i += consumed;
  }

  // 6) acronyms and institution names (not for decorative text)
  if (!decorative) {
    for (const match of String(rawText ?? '').matchAll(/(?<![\p{L}\d])(?=[\p{L}]*\p{Lu}[\p{L}]*\p{Lu})\p{Lu}[\p{L}]{1,9}(?![\p{L}])/gu)) {
      const acronym = match[0];
      if (acronym.length > 7) continue;
      const upper = acronym.toUpperCase();
      if (!ACRONYM_ALLOWLIST.has(upper)) facts.acronyms.push(acronym);
    }
    const entityRegex = new RegExp(`(?<![\\p{L}])(${INSTITUTION_HEADS})(?![\\p{L}])((?:\\s+[\\p{L}'’-]+){0,4})`, 'gu');
    for (const match of String(rawText ?? '').matchAll(entityRegex)) {
      const tail = [];
      for (const token of match[2].trim().split(/\s+/u).filter(Boolean)) {
        if (ENTITY_STOP.has(token.toLowerCase())) break;
        tail.push(token);
      }
      // A head alone («il Comune», «la Cassa») names nothing checkable.
      if (tail.length === 0) continue;
      const phrase = [match[1], ...tail].join(' ');
      facts.entities.push({ key: foldText(phrase), raw: phrase });
    }
  }

  return facts;
}

// ───────────────────────── source index and comparison ─────────────────────────

/** Index a source text once, to compare many scripts against it. */
export function indexSource(sourceText) {
  const facts = extractFacts(sourceText);
  const folded = foldText(sourceText);
  return {
    folded,
    words: new Set(folded.split(/[^a-z0-9']+/u).filter(Boolean)),
    numbers: new Set(facts.numbers.map((n) => n.key)),
    percents: new Set(facts.numbers.filter((n) => n.percent).map((n) => n.key)),
    dates: facts.dates,
    times: new Set(facts.times),
    articles: new Set(facts.articles.map((a) => a.key)),
    acronyms: new Set(facts.acronyms.map((a) => a.toUpperCase())),
  };
}

function dateSupported(claim, source) {
  return source.dates.some((candidate) => candidate.m === claim.m
    && (claim.d === null || candidate.d === claim.d)
    && (claim.y === null || candidate.y === claim.y));
}

/**
 * @param {ReturnType<typeof extractFacts>} claims
 * @param {ReturnType<typeof indexSource>} source
 * @returns {Array<{ type: string, claim: string }>} the unsupported claims
 */
export function unsupportedClaims(claims, source) {
  const missing = [];
  for (const number of claims.numbers) {
    if (number.percent) {
      if (!source.percents.has(number.key)) missing.push({ type: 'percentuale', claim: `${number.raw}${/\d/.test(number.raw) ? '%' : ' per cento'}` });
    } else if (!source.numbers.has(number.key)) {
      missing.push({ type: 'numero', claim: number.raw });
    }
  }
  for (const date of claims.dates) {
    if (!dateSupported(date, source)) missing.push({ type: 'data', claim: date.raw });
  }
  for (const time of claims.times) {
    if (!source.times.has(time)) missing.push({ type: 'orario', claim: time });
  }
  for (const article of claims.articles) {
    if (!source.articles.has(article.key)) missing.push({ type: 'articolo di legge', claim: article.raw });
  }
  for (const acronym of claims.acronyms) {
    const upper = acronym.toUpperCase();
    const asWord = source.words.has(foldText(acronym));
    if (!source.acronyms.has(upper) && !asWord) missing.push({ type: 'sigla', claim: acronym });
  }
  for (const entity of claims.entities) {
    if (!source.folded.includes(entity.key)) missing.push({ type: 'ente', claim: entity.raw });
  }
  return missing;
}

// ───────────────────────── script traversal ─────────────────────────

const SKIP_KEYS = new Set(['type', 'rank', 'decimals', 'wrong', 'tone']);
const DECORATIVE_KEYS = new Set(['kicker', 'stamp', 'badge', 'cta']);

/**
 * Every text a viewer or listener receives, with where it comes from.
 * @returns {Array<{ where: string, text: string, decorative: boolean }>}
 */
export function scriptTextParts(script) {
  const parts = [];
  const push = (where, text, decorative = false) => {
    const value = String(text ?? '').trim();
    if (value) parts.push({ where, text: value, decorative });
  };
  const walk = (node, where, key, context) => {
    if (node === null || node === undefined) return;
    if (typeof node === 'string') { push(where, node, DECORATIVE_KEYS.has(key)); return; }
    if (typeof node === 'number') {
      if (SKIP_KEYS.has(key)) return;
      if (key === 'value') {
        const unit = String(context?.unit ?? '').trim();
        push(where, unit === '%' ? `${node}%` : `${node} ${unit}`.trim());
      } else if (key === 'day' || key === 'year') {
        // composed by the `date` branch below
      } else {
        push(where, String(node));
      }
      return;
    }
    if (Array.isArray(node)) {
      node.forEach((item, index) => walk(item, `${where}[${index}]`, key, context));
      return;
    }
    if (typeof node === 'object') {
      if ('day' in node && 'month' in node) {
        push(where, `${node.day} ${node.month} ${node.year ?? ''}`.trim());
      }
      for (const [childKey, value] of Object.entries(node)) {
        if (SKIP_KEYS.has(childKey) || childKey === 'unit') continue;
        if (('day' in node && 'month' in node) && ['day', 'month', 'year'].includes(childKey)) continue;
        walk(value, `${where}.${childKey}`, childKey, node);
      }
    }
  };
  (script?.scenes ?? []).forEach((scene, index) => {
    const label = `scena ${index + 1} (${scene?.type ?? '?'})`;
    push(`${label} · say`, scene?.say);
    walk(scene?.show, `${label} · show`, '', null);
    if (scene?.source) push(`${label} · source`, scene.source, true);
  });
  if (script?.summary) push('riassunto', script.summary);
  return parts;
}

/**
 * Blocking fact check of a whole script against its source text.
 *
 * @param {object} script
 * @param {string} sourceText the exact text the script was written from
 * @param {{ allowedNumbers?: number[] }} [opts] numbers that are structural, not
 *   facts (rank positions of a countdown): allowed without being in the source.
 * @returns {{ ok: boolean, checked: number, errors: string[], unsupported: Array<{type:string, claim:string, where:string}> }}
 */
export function validateScriptFacts(script, sourceText, { allowedNumbers = [] } = {}) {
  const source = indexSource(sourceText);
  for (const n of allowedNumbers) source.numbers.add(numberKey(n));
  let checked = 0;
  const unsupported = [];
  const seen = new Set();
  for (const part of scriptTextParts(script)) {
    const claims = extractFacts(part.text, { decorative: part.decorative });
    checked += claims.numbers.length + claims.dates.length + claims.times.length + claims.articles.length + claims.acronyms.length + claims.entities.length;
    for (const miss of unsupportedClaims(claims, source)) {
      const id = `${miss.type}|${miss.claim}|${part.where}`;
      if (seen.has(id)) continue;
      seen.add(id);
      unsupported.push({ ...miss, where: part.where });
    }
  }
  const errors = unsupported.map((u) => `${u.type} «${u.claim}» (${u.where}) non compare nella fonte: toglilo o sostituiscilo con un dato che c'è.`);
  return { ok: unsupported.length === 0, checked, errors, unsupported };
}
