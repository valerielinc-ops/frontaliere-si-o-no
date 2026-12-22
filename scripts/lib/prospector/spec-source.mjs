/**
 * La fonte di uno spec e' l'insieme delle pagine da cui parte. Due spec con la
 * stessa fonte leggono gli stessi annunci: il candidato per sede
 * (`datore@localita`) ne produceva uno per ogni sede dello stesso sito, e ognuno
 * avrebbe occupato un posto nel tetto giornaliero di promozione.
 */

import fs from 'node:fs';
import path from 'node:path';
import { candidateForKey } from './candidate-store.mjs';

/** @param {unknown} value */
function normalizeSeed(value) {
  try {
    const url = new URL(String(value).trim());
    const host = url.hostname.toLowerCase().replace(/^www\./, '');
    // Query e hash restano: su molti portali identificano il datore.
    return `${host}${url.pathname.replace(/\/+$/, '')}${url.search}${url.hash}`;
  } catch {
    return '';
  }
}

/**
 * @param {{ seedUrls?: unknown } | null | undefined} spec
 * @returns {string} vuota quando lo spec non dichiara una fonte leggibile
 */
export function specSourceKey(spec) {
  const seeds = Array.isArray(spec?.seedUrls) ? spec.seedUrls : [];
  return [...new Set(seeds.map(normalizeSeed).filter(Boolean))].sort().join(' ');
}

/**
 * Chi legge gia' ogni fonte, per la sintesi. Il rifiuto di un gemello non e'
 * definitivo: il candidato resta in attesa finche' `holds()` il suo gemello, e
 * torna in coda quando quello non e' piu' in produzione ne' fra i vivi.
 */
export function createSourceClaims() {
  const bySource = new Map();
  const holders = new Set();
  return {
    /** @param {{ seedUrls?: unknown, candidateKey?: string }} spec @param {string} key */
    claim(spec, key) {
      const sourceKey = specSourceKey(spec);
      if (!sourceKey) return;
      holders.add(key);
      if (!bySource.has(sourceKey)) bySource.set(sourceKey, { key, candidateKey: spec.candidateKey });
    },
    /**
     * @param {{ seedUrls?: unknown }} spec
     * @param {{ key: string, crawlerKey?: string }} candidate
     * @returns {string} la chiave del crawler gemello, vuota se la fonte e' libera o sua
     */
    twinOf(spec, candidate) {
      const twin = bySource.get(specSourceKey(spec));
      return twin && twin.candidateKey !== candidate.key && twin.key !== candidate.crawlerKey ? twin.key : '';
    },
    /** @param {string} key */
    holds: (key) => holders.has(key),
  };
}

/**
 * I candidati `promoted` la cui chiave crawler ha una spec che dichiara, in
 * `candidateKey`, un altro candidato. Nessun giro li rimisura: la loro prova
 * scade e il gate li scarta per sempre.
 *
 * Una spec senza `candidateKey` non prova di chi e': VALIDATE la attribuisce
 * all'ultimo candidato con quella chiave, che puo' essere quello sbagliato. In
 * quel caso nessuno si sposta e il candidato resta nell'avviso di PROMOTE.
 *
 * @param {Parameters<typeof candidateForKey>[0]} store
 * @param {Record<string, any>[]} specs
 * @returns {{ candidate: Record<string, any>, crawlerKey: string, ownerKey: string }[]}
 */
export function findSpeclessPromotedTwins(store, specs) {
  const ownerByCrawlerKey = new Map();
  const served = new Set();
  for (const spec of specs) {
    const owner = spec.candidateKey ? candidateForKey(store, spec.candidateKey) : null;
    if (!owner) continue;
    served.add(owner.key);
    ownerByCrawlerKey.set(spec.companyKey, owner.key);
  }
  return Object.values(store.candidates)
    .filter((candidate) => candidate.status === 'promoted'
      && ownerByCrawlerKey.has(candidate.crawlerKey) && !served.has(candidate.key))
    .map((candidate) => ({
      candidate,
      crawlerKey: candidate.crawlerKey,
      ownerKey: ownerByCrawlerKey.get(candidate.crawlerKey),
    }));
}

/**
 * Il contesto del gate di promozione: le fonti gia' lette in produzione. I
 * crawler scritti a mano non hanno uno spec e non compaiono.
 *
 * @param {string} specDir
 * @param {Iterable<string>} productionKeys
 * @returns {{ sourceOwners: Map<string, string>, sourceKeyFor: (crawlerKey: string) => string }}
 */
export function promotionSourceContext(specDir, productionKeys) {
  const sourceKeyFor = (crawlerKey) => {
    try {
      return specSourceKey(JSON.parse(fs.readFileSync(path.join(specDir, `${crawlerKey}.json`), 'utf8')));
    } catch {
      return '';
    }
  };
  const sourceOwners = new Map();
  for (const key of productionKeys) {
    const sourceKey = sourceKeyFor(key);
    if (sourceKey && !sourceOwners.has(sourceKey)) sourceOwners.set(sourceKey, key);
  }
  return { sourceOwners, sourceKeyFor };
}
