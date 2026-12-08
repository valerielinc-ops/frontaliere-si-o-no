/** Locale-aware exact phrases and nearby concept pairs/triples. No I/O or AI.
 * Entries may describe tools, guides or published articles; offsets always
 * refer to the original text, including accents and non-ASCII characters.
 */
function normalize(value) {
  return value.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/ß/g, 'ss');
}

function tokens(value) {
  return Array.from(String(value || '').matchAll(/[\p{L}\p{N}][\p{L}\p{N}\p{M}]*/gu), m => ({
    value: normalize(m[0]), start: m.index, end: m.index + m[0].length,
  }));
}

/** aliases[locale] = phrases; combinations[locale] = arrays of 2–3 groups
 * of synonyms. Every group must occur within maxGap intervening words, in
 * the same sentence. A bare ambiguous word is never added implicitly.
 */
export function createContentKeywordMatcher(entries, { maxGap = 3 } = {}) {
  const compiled = entries.map(entry => ({
    ...entry,
    phrases: Object.fromEntries(Object.entries(entry.aliases || {}).map(([locale, phrases]) =>
      [locale, phrases.map(phrase => tokens(phrase).map(t => t.value)).filter(p => p.length)])),
    groups: Object.fromEntries(Object.entries(entry.combinations || {}).map(([locale, combinations]) =>
      [locale, combinations.filter(groups => groups.length >= 2 && groups.length <= 3)
        .map(groups => groups.map(variants => new Set(variants.map(normalize))))])),
  }));

  return (text, locale = 'it') => {
    const words = tokens(text);
    const candidates = [];
    const add = (entry, first, last, size, gaps = 0) => {
      const start = words[first].start, end = words[last].end;
      candidates.push({ id: entry.id, start, end, text: text.slice(start, end),
        score: size * 10 - gaps + (entry.priority || 0), target: entry.target });
    };
    for (const entry of compiled) {
      for (const phrase of entry.phrases[locale] || []) {
        for (let i = 0; i <= words.length - phrase.length; i++) {
          if (!phrase.every((word, j) => words[i + j].value === word)) continue;
          const end = i + phrase.length - 1;
          if (/[.!?;\n]/u.test(text.slice(words[i].end, words[end].start))) continue;
          add(entry, i, end, phrase.length);
        }
      }
      for (const groups of entry.groups[locale] || []) {
        for (let i = 0; i < words.length; i++) {
          if (!groups.some(g => g.has(words[i].value))) continue;
          const positions = [];
          // Bound the search by the number of concepts, independently of body length.
          const last = Math.min(words.length - 1, i + groups.length + maxGap - 1);
          for (let j = i; j <= last; j++) {
            if (/[.!?;\n]/u.test(text.slice(words[i].end, words[j].start))) break;
            positions.push(j);
            const assign = (group, used) => {
              if (group === groups.length) return used;
              for (const pos of positions) {
                if (!used.includes(pos) && groups[group].has(words[pos].value)) {
                  const result = assign(group + 1, [...used, pos]);
                  if (result) return result;
                }
              }
              return null;
            };
            const matched = assign(0, []);
            if (matched && Math.min(...matched) === i) {
              const end = Math.max(...matched);
              add(entry, i, end, groups.length, end - i + 1 - groups.length);
              break;
            }
          }
        }
      }
    }
    candidates.sort((a, b) => b.score - a.score || a.start - b.start || a.id.localeCompare(b.id));
    const selected = [];
    for (const match of candidates) {
      if (!selected.some(m => match.start < m.end && match.end > m.start)) selected.push(match);
    }
    return selected.sort((a, b) => a.start - b.start);
  };
}

/** Rank destinations; title/lede matches outweigh repeated incidental terms. */
export function rankContentDestinations(match, { title = '', excerpt = '', body = '', locale = 'it' } = {}) {
  const scores = new Map();
  for (const [text, weight] of [[title, 6], [excerpt, 3], [body, 1]]) {
    const counts = new Map();
    for (const hit of match(text, locale)) {
      // Saturate repeated terms so a long paragraph cannot dominate the title.
      const count = counts.get(hit.id) || 0;
      if (count < 3) scores.set(hit.id, (scores.get(hit.id) || 0) + hit.score * weight);
      counts.set(hit.id, count + 1);
    }
  }
  return [...scores].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([id, score]) => ({ id, score }));
}

// Examples can begin with proper nouns; German also capitalizes common nouns.
const INTRODUCING_ABBREVIATION = {
  it: /(?:^|[^\p{L}\p{M}\p{N}])(?:ad[^\S\r\n]+es|p\.[^\S\r\n]*es)\.$/iu,
  en: /(?:^|[^\p{L}\p{M}\p{N}])(?:e\.[^\S\r\n]*g|i\.[^\S\r\n]*e)\.$/iu,
  de: /(?:^|[^\p{L}\p{M}\p{N}])(?:z\.[^\S\r\n]*b|d\.[^\S\r\n]*h)\.$/iu,
  fr: /(?:^|[^\p{L}\p{M}\p{N}])p\.[^\S\r\n]*ex\.$/iu,
};
// A list ending can also close the sentence. Require a lowercase continuation.
const LIST_ABBREVIATION = {
  it: /(?:^|[^\p{L}\p{M}\p{N}])(?:ecc|etc)\.$/iu,
  en: /(?:^|[^\p{L}\p{M}\p{N}])etc\.$/iu,
  de: /(?:^|[^\p{L}\p{M}\p{N}])usw\.$/iu,
  fr: /(?:^|[^\p{L}\p{M}\p{N}])etc\.$/iu,
};

// Capitalization alone cannot separate a proper noun from a new sentence.
// Keep ambiguous examples in the preceding sentence so negation is retained.
const SENTENCE_STARTERS = {
  it: new Set(['Il', 'La', 'I', 'Gli', 'Le', 'Un', 'Una', 'Questo', 'Questa', 'Tuttavia']),
  en: new Set(['The', 'A', 'An', 'This', 'These', 'Those', 'However', 'It', 'We', 'They']),
  de: new Set(['Der', 'Die', 'Das', 'Ein', 'Eine', 'Es', 'Er', 'Sie', 'Wir', 'Ihr', 'Man', 'Jedoch']),
  fr: new Set(['Le', 'La', 'Les', 'Un', 'Une', 'Ce', 'Cette', 'Ces', 'Il', 'Elle', 'Cependant']),
};

const PERSONAL_TITLE = /(?:^|[^\p{L}\p{M}\p{N}])(?:Dr|Prof|Dott|Dott\.ssa|Mr|Mrs|Ms|M|Mme)\.$/u;

function isQuotedPersonalTitleContinuation(text, before, tail, after, period, locale) {
  const closingQuotes = text.slice(period + 1, after);
  const continuation = tail.match(/^[^\S\r\n]+(\p{Lu}[\p{L}\p{M}\p{N}'’-]*)/u)?.[1];
  return /^[»”’"']+$/u.test(closingQuotes) && PERSONAL_TITLE.test(before)
    && Boolean(continuation) && !SENTENCE_STARTERS[locale].has(continuation);
}

function isAbbreviationContinuation(text, before, tail, after, period, locale, exampleIndex) {
  const continuation = tail.match(/^[^\S\r\n]*[(«“‘"']*([\p{L}\p{M}\p{N}]+)/u)?.[1];
  if (!continuation) return false;
  const sentenceStarter = SENTENCE_STARTERS[locale].has(continuation);
  if (exampleIndex !== undefined) {
    if (/^[\p{Ll}\p{N}]/u.test(continuation)) return true;
    // A comma immediately before the example marker ties it to the clause.
    // A quoted abbreviation can itself be the last word of the sentence.
    const introducedByComma = /,[^\S\r\n]*$/u.test(before.slice(0, exampleIndex + 1));
    return !sentenceStarter || (after === period + 1 && introducedByComma);
  }
  return (after === period + 1 && PERSONAL_TITLE.test(before)
    && /^[^\S\r\n]+\p{Lu}/u.test(tail) && !sentenceStarter)
    || isQuotedPersonalTitleContinuation(text, before, tail, after, period, locale);
}

function isAbbreviationPeriod(text, period, after, locale) {
  const introducing = INTRODUCING_ABBREVIATION[locale];
  if (!introducing) return false;
  const before = text.slice(0, period + 1);
  const tail = text.slice(after);
  if (after === period + 1) {
    // A space inside the abbreviation can make its first dot look like an end.
    const nextPart = tail.match(/^[^\S\r\n]+\p{L}{1,2}\./u)?.[0];
    if (nextPart && introducing.test(before + nextPart)) return true;
  }
  const example = introducing.exec(before);
  if (isAbbreviationContinuation(text, before, tail, after, period, locale, example?.index)) return true;
  return LIST_ABBREVIATION[locale].test(before) && /^[^\S\r\n]*\p{Ll}/u.test(tail);
}

function isSentenceBoundary(text, punctuation, after, locale) {
  const mark = text[punctuation];
  if (mark === ';' || mark === '\n') return after === punctuation + 1;
  return /[.!?]/u.test(mark || '') && /\s/u.test(text[after] || ' ')
    && (mark !== '.' || !isAbbreviationPeriod(text, punctuation, after, locale));
}

/** Sentence (stripped text) containing [start, end), with locale-aware abbreviation handling. */
export function sentenceAt(text, start, end, locale = 'it') {
  let a = start;
  for (; a > 0; a -= 1) {
    // Closing quotes or parentheses may sit between punctuation and whitespace.
    let punctuation = a - 1;
    while (punctuation >= 0 && /[)"»”’']/u.test(text[punctuation])) punctuation -= 1;
    if (isSentenceBoundary(text, punctuation, a, locale)) break;
  }
  const boundaries = /[.!?][)"»”’']*|[;\n]/gu;
  boundaries.lastIndex = end;
  for (const match of text.matchAll(boundaries)) {
    if (isSentenceBoundary(text, match.index, match.index + match[0].length, locale)) {
      return text.slice(a, match.index);
    }
  }
  return text.slice(a);
}

// Safari/WebKit older than 16.4 throws at parse time on regex lookbehind, and this module ships in
// the client bundle (check-client-lookbehind). The patterns below therefore express «not preceded by
// a letter» as a left word boundary checked here, with the same semantics as `(?<!\p{L})`.
const LETTER = /^\p{L}$/u;

function letterBefore(text, index) {
  if (index <= 0) return false;
  const last = [...text.slice(Math.max(0, index - 2), index)].pop();
  return LETTER.test(last);
}

/** Next match of the global regex `re` from `from` whose start is not preceded by a letter. */
export function execLeftBounded(re, text, from = 0) {
  re.lastIndex = from;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (!letterBefore(text, m.index)) return m;
    re.lastIndex = m.index + ((text.codePointAt(m.index) ?? 0) > 0xffff ? 2 : 1);
  }
  return null;
}

/** `re.test(text)` with a «not preceded by a letter» start; `re` must be global. */
export function testLeftBounded(re, text) {
  return execLeftBounded(re, text) !== null;
}

function replaceLeftBounded(re, text, replacement) {
  let out = '';
  let pos = 0;
  for (let m = execLeftBounded(re, text, 0); m; m = execLeftBounded(re, text, pos)) {
    out += text.slice(pos, m.index) + replacement;
    pos = m.index + m[0].length;
    if (m[0].length === 0) break;
  }
  return out + text.slice(pos);
}

// Every pattern here is matched through the *LeftBounded helpers: the start must not follow a letter.
// «non solo X», «not only X», «nicht nur X», «pas seulement X» introduce the topic: not a negation.
const NOT_NEGATION = {
  it: /non\s+(?:(?:è|sono|e|si\s+tratta)\s+)?(?:solo|soltanto|solamente|tanto|che)(?!\p{L})/giu,
  en: /not\s+(?:only|just|merely|simply)(?!\p{L})/giu,
  de: /nicht\s+(?:nur|bloss|bloß|allein)(?!\p{L})/giu,
  fr: /(?:ne\s+)?pas\s+(?:seulement|uniquement|que)(?!\p{L})/giu,
};
// Negation or exclusion in the same sentence: the topic is cited to say it is NOT covered.
const NEGATION = {
  it: /(?:non|né|nè|nemmeno|neppure|neanche|senza|nessun[oa]?|niente|nulla|lascia\s+fuori|fuori\s+dal|resta(?:no)?\s+fuori|esclus[aeio])(?![\p{L}\p{N}])/giu,
  en: /(?:not|no|nor|neither|never|none|nobody|nothing|without|cannot|can[’']t|\p{L}+n[’']t|leaves?\s+out|left\s+out|excluded?|outside\s+the\s+(?:text|scope))(?![\p{L}\p{N}])/giu,
  de: /(?:nicht|nichts|kein(?:e|en|em|er|es)?|niemals|nie|weder|ohne|ausserhalb|außerhalb|ausgeklammert|aussen\s+vor|außen\s+vor)(?![\p{L}\p{N}])/giu,
  fr: /(?:(?:ne\s+|n[’'])(?:\p{L}+\s+){0,3}?(?:pas|plus|jamais|aucun(?:e|es|s)?|rien|guère)|(?:pas|aucun(?:e|es|s)?|ni|non|sans|rien|exclu(?:e|es|s)?|hors\s+du\s+texte|laisse\s+de\s+côté))(?![\p{L}\p{N}])/giu,
};

/** True when the sentence denies or excludes its topic (IT/EN/DE/FR). */
export function isNegatedSentence(sentence, locale = 'it') {
  const re = NEGATION[locale];
  if (!re) return false;
  const cleaned = replaceLeftBounded(NOT_NEGATION[locale], sentence, ' ');
  return testLeftBounded(re, cleaned);
}

/** Words that name the whole site, not a subject: they never count as a shared keyword. */
// Stems, not words: the tokenizer folds one trailing vowel (`ticino` -> `ticin`, `lavoro` -> `lavor`).
const GENERIC_STEMS = ['frontalier', 'grenzg', 'ticin', 'tessin', 'svizzer', 'swiss', 'schweiz', 'suisse', 'switzerl', 'lavor'];
const isGenericToken = token => GENERIC_STEMS.some(stem => token.startsWith(stem));

/** Weight of a keyword by where it occurs; the higher wins when it occurs in several places. */
const PROFILE_WEIGHT = { title: 3, tag: 2, excerpt: 2, titleToken: 1, tagToken: 1 };

/**
 * Aliases that name an entity only in a given context. «secondo pilastro» is
 * the LPP when the text speaks of pensions, and an unrelated figure of speech
 * in «l'Italia secondo pilastro della banca»: such a hit is dropped unless the
 * same text carries another hit of the entity or one of the context stems.
 */
const AMBIGUOUS_ALIASES = [{
  entity: 'pension',
  aliases: ['secondo pilastro', 'second pillar', 'zweite saule', 'deuxieme pilier'],
  context: /^(lpp|bvg|avs|ahv|pension|previden|prevoyan|rent|retrait|altersvorsorg|prelev|riscatt|capital|cassa$|kasse)/,
}];
const AMBIGUOUS_BY_ENTITY = new Map(AMBIGUOUS_ALIASES.map(rule => [rule.entity, rule]));

/** Hits that stay once ambiguous aliases without their context are dropped. */
function dropAmbiguousHits(hits, text) {
  const kept = [];
  const words = tokens(text).map(t => t.value);
  for (const hit of hits) {
    const rule = AMBIGUOUS_BY_ENTITY.get(hit.id);
    const phrase = tokens(hit.text).map(t => t.value).join(' ');
    if (!rule || !rule.aliases.includes(phrase)) { kept.push(hit); continue; }
    const supported = words.some(word => rule.context.test(word)) || hits.some(other => other !== hit && other.id === hit.id
      && !rule.aliases.includes(tokens(other.text).map(t => t.value).join(' ')));
    if (supported) kept.push(hit);
  }
  return kept;
}

/**
 * Keyword profile of an article for cross-section matching. Entities come from
 * the shared vocabulary (`match`, a matcher built with createContentKeywordMatcher),
 * tokens from the title and tags only: an excerpt is too wide to prove a shared
 * subject on single words. `tokenize` is injected (the related-articles tokenizer)
 * so the folding of accents and endings stays defined in one place. A token that
 * is part of an entity phrase is not counted again as a token: the entity already
 * says it, and a «specific» token must add something beyond it.
 *
 * @param {{ title?: string, excerpt?: string, tags?: string[] }} [article]
 * @param {{
 *   match?: (text: string, locale?: string) => Array<{ id: string, text: string }>,
 *   locale?: string,
 *   tokenize?: (text: string) => Iterable<string>,
 * }} [options]
 */
export function buildKeywordProfile({ title = '', excerpt = '', tags = [] } = {}, { match, locale = 'it', tokenize } = {}) {
  const entities = new Map();
  const tokenWeights = new Map();
  const titleKeys = new Set();
  // Every non-generic token of title, tags and excerpt: only a corroboration of a
  // match found on title/tags (an excerpt alone never proves a shared subject).
  const contextTokens = new Set();
  const put = (map, key, weight) => { if ((map.get(key) || 0) < weight) map.set(key, weight); };
  const addEntities = (text, weight, inTitle, covered = new Set()) => {
    if (!match || !text) return covered;
    for (const hit of dropAmbiguousHits(match(String(text), locale), String(text))) {
      put(entities, hit.id, weight);
      if (inTitle) titleKeys.add(`e:${hit.id}`);
      if (tokenize) for (const token of tokenize(hit.text)) covered.add(token);
    }
    return covered;
  };
  const addTokens = (text, weight, inTitle, covered) => {
    if (!tokenize || !text) return;
    for (const token of tokenize(String(text))) {
      if (token.length < 5 || isGenericToken(token) || covered.has(token)) continue;
      contextTokens.add(token);
      if (weight === 0) continue;
      put(tokenWeights, token, weight);
      if (inTitle) titleKeys.add(`t:${token}`);
    }
  };
  const titleCovered = addEntities(title, PROFILE_WEIGHT.title, true);
  addTokens(title, PROFILE_WEIGHT.titleToken, true, titleCovered);
  addTokens(excerpt, 0, false, addEntities(excerpt, PROFILE_WEIGHT.excerpt, false, new Set(titleCovered)));
  for (const tag of tags) addTokens(tag, PROFILE_WEIGHT.tagToken, false, addEntities(tag, PROFILE_WEIGHT.tag, false));
  return { entities, tokens: tokenWeights, titleKeys, contextTokens };
}

/**
 * Relevance of `target` to `source`: shared entities add their lower weight, shared
 * tokens add theirs up to a cap of 4 (a long title must not pass on loose words).
 * `anchored` tells whether a shared keyword is visible in the target's title, which
 * is the anchor text of the link. `titleEntity` tells whether an entity of the shared
 * vocabulary is in the TITLE of both articles; `tokenCount` is the number of shared
 * title/tag tokens and `contextCount` the number of tokens shared anywhere (title,
 * tags, excerpt). The caller removes the high-frequency tokens from the source
 * profile first, so what is left is specific.
 */
export function scoreSharedKeywords(source, target) {
  const shared = [];
  let score = 0;
  let tokenScore = 0;
  let tokenCount = 0;
  let titleEntity = false;
  for (const [id, weight] of source.entities) {
    const other = target.entities.get(id);
    if (other === undefined) continue;
    score += Math.min(weight, other);
    shared.push(`e:${id}`);
    if (source.titleKeys.has(`e:${id}`) && target.titleKeys.has(`e:${id}`)) titleEntity = true;
  }
  for (const [token, weight] of source.tokens) {
    const other = target.tokens.get(token);
    if (other === undefined) continue;
    tokenScore += Math.min(weight, other);
    tokenCount += 1;
    shared.push(`t:${token}`);
  }
  score += Math.min(tokenScore, 4);
  shared.sort();
  let contextCount = 0;
  for (const token of source.contextTokens || []) if (target.contextTokens?.has(token)) contextCount += 1;
  return { score, shared, anchored: shared.some(key => target.titleKeys.has(key)), titleEntity, tokenCount, contextCount };
}
