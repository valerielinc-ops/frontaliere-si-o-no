import { readFileSync } from 'node:fs';

/** Shared whole-word pairs are a proxy for demand for the title in the job slug. */
function wordPairs(text) {
  const words = text.toLowerCase().normalize('NFKD').replace(/\p{M}/gu, '').match(/[a-z]+/g) || [];
  const pairs = [];
  for (let i = 1; i < words.length; i++) {
    if (words[i - 1].length >= 3 && words[i].length >= 3) pairs.push(`${words[i - 1]} ${words[i]}`);
  }
  return pairs;
}

export function buildJobDemand(evidence) {
  if (/\bpass1\b/.test(String(evidence?.gsc?.error ?? ''))) throw new Error('GSC query export incomplete');
  const queries = evidence?.gsc?.queries;
  if (!queries || typeof queries !== 'object' || Array.isArray(queries)) throw new Error('GSC queries unavailable');
  const phrases = new Set();
  for (const [query, row] of Object.entries(queries)) {
    if (row?.imp > 0) for (const pair of wordPairs(query)) phrases.add(pair);
  }
  if (!phrases.size) throw new Error('no impressed GSC query phrases');
  return (url) => wordPairs(url.split('/').at(-2) || '').some((pair) => phrases.has(pair));
}

export function loadJobDemand() {
  const path = new URL('../../data/evidence-index.json', import.meta.url);
  try {
    return buildJobDemand(JSON.parse(readFileSync(path, 'utf8')));
  } catch (error) {
    console.log(`[indexing-plan] GSC demand unavailable (${error.code || error.message}); g2 empty`);
    return () => false;
  }
}
