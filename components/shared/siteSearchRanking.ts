/**
 * Ranking of the header search.
 *
 * Words are compared without accents and apostrophes, by a light stem (singular
 * and plural), through small synonym groups in the four languages. An entry that
 * answers more of the query comes first; at equal coverage, tools and guides
 * come before news.
 */

import { normalizeSearchText } from '@/services/searchText';

export type SearchKind = 'tool' | 'guide' | 'place' | 'glossary' | 'article';

export interface RankableEntry {
  id: string;
  title: string;
  description: string;
  section: string;
  keywords: string[];
  /** Defaults to 'tool'. */
  kind?: SearchKind;
}

const STOPWORDS = new Set((
  'di d del della dello dei degli delle il lo la i gli le l un uno una al alla allo e per con su da come '
  + 'the of to for and an on how what '
  + 'der das den dem ein eine und fur im zu von mit als wie '
  + 'les de des du et pour au aux comment'
).split(' '));

/** Each group is one idea; any of its phrases finds the others. */
const SYNONYM_GROUPS: readonly string[][] = [
  ['telelavoro', 'smart working', 'smartworking', 'lavoro da remoto', 'home office', 'homeoffice', 'remote work', 'teleworking', 'teletravail'],
  ['cassa malati', 'lamal', 'assicurazione sanitaria', 'assicurazione malattia', 'health insurance', 'krankenkasse', 'krankenversicherung', 'assurance maladie', 'caisse maladie'],
  ['diritto d opzione', 'opzione lamal', 'right of option', 'option right', 'optionsrecht', 'droit d option'],
  ['curriculum', 'curriculum vitae', 'cv', 'lebenslauf', 'resume'],
  ['valico', 'dogana', 'frontiera', 'border crossing', 'customs', 'grenzubergang', 'zoll', 'douane', 'poste frontiere'],
  ['stipendio', 'salario', 'salary', 'lohn', 'gehalt', 'salaire'],
  ['busta paga', 'payslip', 'lohnabrechnung', 'fiche de paie'],
  ['permesso', 'permit', 'bewilligung', 'permis'],
  ['pensione', 'pension', 'rente', 'retraite'],
  ['cambio valuta', 'tasso di cambio', 'exchange rate', 'wechselkurs', 'taux de change'],
  ['imposta alla fonte', 'withholding tax', 'quellensteuer', 'impot a la source'],
  ['disoccupazione', 'naspi', 'unemployment', 'arbeitslosigkeit', 'chomage'],
  ['offerte di lavoro', 'annunci di lavoro', 'jobs', 'stellen', 'emploi'],
  ['dichiarazione dei redditi', 'tax return', 'steuererklarung', 'declaration d impots'],
  ['tredicesima', '13th salary', '13 monatslohn', '13e salaire'],
];

function stem(word: string): string {
  if (word.length <= 3 || /^\d+$/.test(word)) return word;
  let out = word;
  if (/(ch|gh)[ei]$/.test(out)) return out.slice(0, -2);
  if (out.length > 4 && out.endsWith('ies')) out = `${out.slice(0, -3)}y`;
  else if (out.length > 4 && out.endsWith('es')) out = out.slice(0, -2);
  else if (out.endsWith('s') && !out.endsWith('ss')) out = out.slice(0, -1);
  while (out.length > 3 && /[aeio]$/.test(out)) out = out.slice(0, -1);
  return out;
}

const stemCache = new Map<string, string[]>();

function stemsOf(text: string): string[] {
  let stems = stemCache.get(text);
  if (!stems) {
    stems = normalizeSearchText(text).split(' ').filter(Boolean).map(stem);
    stemCache.set(text, stems);
  }
  return stems;
}

const contentWords = (phrase: string): string[] =>
  normalizeSearchText(phrase).split(' ').filter((word) => word && !STOPWORDS.has(word));
const contentStems = (phrase: string): string[] => contentWords(phrase).map(stem);

/**
 * A way of saying one idea: every one of its words must be found. `typed` holds
 * the words as written, for the words the visitor typed.
 */
interface Phrase { words: string[]; weight: number; typed?: string[] }

const GROUPS = SYNONYM_GROUPS.map((group) => group.map(contentStems));

/** Split a query into ideas, each with the phrases that satisfy it. */
function queryIdeas(query: string): Phrase[][] {
  const typedWords = contentWords(query);
  const words = typedWords.map(stem);
  const ideas: Phrase[][] = [];
  for (let i = 0; i < words.length;) {
    let best: { group: string[][]; length: number } | null = null;
    for (const group of GROUPS) {
      for (const phrase of group) {
        if (phrase.length > (best?.length ?? 0) && phrase.every((word, j) => words[i + j] === word)) {
          best = { group, length: phrase.length };
        }
      }
    }
    if (best) {
      const typed = words.slice(i, i + best.length);
      ideas.push([
        { words: typed, weight: 1, typed: typedWords.slice(i, i + best.length) },
        ...best.group.filter((phrase) => phrase.join(' ') !== typed.join(' ')).map((phrase) => ({ words: phrase, weight: 0.8 })),
      ]);
      i += best.length;
    } else {
      ideas.push([{ words: [words[i]], weight: 1, typed: [typedWords[i]] }]);
      i += 1;
    }
  }
  return ideas;
}

/** 1 for the same word, less for a longer word that starts with or contains it. */
function wordQuality(word: string, tokens: readonly string[], typed: string): number {
  let best = 0;
  for (const token of tokens) {
    if (token === word) return 1;
    // Short words ("g", "cv") count only when whole.
    if (word.length >= 3 && token.startsWith(word)) best = Math.max(best, 0.6);
    // German compounds: "grenzubergang" inside a longer word. The word as typed:
    // the stem of "lettera" is inside "newsletter", the word is not.
    else if (word.length >= 6 && token.includes(typed)) best = Math.max(best, 0.4);
  }
  return best;
}

const phraseQuality = (phrase: Phrase, tokens: readonly string[]): number =>
  phrase.weight * Math.min(...phrase.words.map((word, i) => wordQuality(word, tokens, phrase.typed?.[i] ?? word)));

const KIND_BOOST: Record<SearchKind, number> = { tool: 10, guide: 10, place: 8, glossary: 3, article: 0 };

export function rankSearchEntries<T extends RankableEntry>(entries: readonly T[], query: string, limit = 8): T[] {
  const ideas = queryIdeas(query);
  if (ideas.length === 0) return [];

  const scored: Array<{ entry: T; coverage: number; score: number }> = [];
  for (const entry of entries) {
    const fields: Array<[readonly string[], number]> = [
      [stemsOf(entry.title), 10],
      [stemsOf(entry.keywords.join(' ')), 8],
      [stemsOf(entry.description), 4],
      [stemsOf(entry.section), 1],
    ];
    let coverage = 0;
    let score = 0;
    for (const phrases of ideas) {
      let best = 0;
      let rest = 0;
      for (const [tokens, weight] of fields) {
        const value = weight * Math.max(...phrases.map((phrase) => phraseQuality(phrase, tokens)));
        if (value > best) {
          rest += best;
          best = value;
        } else rest += value;
      }
      if (best > 0) coverage += 1;
      score += best + rest * 0.1;
    }
    if (coverage > 0) scored.push({ entry, coverage, score: score + KIND_BOOST[entry.kind ?? 'tool'] });
  }
  return scored
    .sort((a, b) => b.coverage - a.coverage || b.score - a.score)
    .slice(0, limit)
    .map((item) => item.entry);
}
