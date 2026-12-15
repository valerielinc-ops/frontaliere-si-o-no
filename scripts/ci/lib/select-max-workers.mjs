/**
 * selectMaxWorkers — sceglie il valore di --maxWorkers da passare a Vitest.
 *
 * VITEST_MAX_WORKERS è tarato sul caso comune di run-related-tests.mjs: un
 * grafo related piccolo (poche decine di file), dove il cap a 1 worker basta.
 * Per il percorso esplicito della suite intera (oggi una modifica al config
 * globale di Vitest), lo stesso cap serializzerebbe ~1900 file indipendenti su
 * un solo core — un profilo di costo diverso, non un grafo related piccolo.
 * VITEST_MAX_WORKERS_FALLBACK si applica solo a quel percorso: una dipendenza
 * non modellata non arriva qui, perche' il runner si arresta rapidamente.
 *
 * Per una selezione related grande il cap a 1 serializza invece file
 * indipendenti. La soglia di 100 file prende il caso osservato da 103 file,
 * senza cambiare i diff piccoli (1 e 38 file nel campione): porta il cap
 * ordinario da 1 a 2. Due è intenzionale: il timing reale di una selezione da
 * 106 file ha un test singolo da 213s, quindi un terzo worker non riduce il
 * collo di bottiglia ma aumenta la contesa/memoria su `pool: forks`.
 * Rimisurato il 2026-09-30 (banco della PR #10503, 948 file, `tsc` accanto):
 * 2 worker ~560 s contro ~1.144 s a 1; 3 e 4 worker un altro 15-20% ma non in
 * modo coerente fra i giri e rallentando `tsc` fino a 257 s. Resta 2.
 *
 * Il limite seriale introdotto a 300 file dopo il run 43014097848 proteggeva
 * dal picco di memoria mentre TSC girava accanto a Vitest. Da #18121 il
 * workflow avvia TSC solo dopo Vitest e dopo il drain dei gate detached. Tenerlo
 * a 1 lasciava quindi una selezione da 1.724 file in serie per 2.688 s (run
 * 43113127909) senza la contesa che aveva motivato il limite: le selezioni
 * related grandi restano a 2 worker, come quelle da 100 a 299 file.
 *
 * Questi valori arrivano davvero a Vitest solo attraverso vitestChildEnv (sotto):
 * prima del 2026-09-30 la variabile ereditata li annullava tutti a 1.
 */
const MEDIUM_RELATED_TEST_COUNT = 4;
const MEDIUM_RELATED_WORKERS = '2';
const LARGE_RELATED_TEST_COUNT = 16;
const LARGE_RELATED_WORKERS = '3';

export function selectMaxWorkers({
  usedFullFallback,
  maxWorkers,
  maxWorkersFallback,
  relatedTestCount = 0,
}) {
  if (usedFullFallback && maxWorkersFallback) return maxWorkersFallback;
  if (!usedFullFallback
    && maxWorkers === '1'
    && Number.isInteger(relatedTestCount)) {
    if (relatedTestCount >= LARGE_RELATED_TEST_COUNT) return LARGE_RELATED_WORKERS;
    if (relatedTestCount >= MEDIUM_RELATED_TEST_COUNT) return MEDIUM_RELATED_WORKERS;
  }
  return maxWorkers;
}

/**
 * vitestChildEnv — l'env con cui run-related-tests.mjs avvia Vitest.
 *
 * Vitest legge da sé `process.env.VITEST_MAX_WORKERS` e lo applica DOPO le
 * opzioni della riga di comando (in `resolveConfig`: `if
 * (process.env.VITEST_MAX_WORKERS) resolved.maxWorkers = …`). `tests.yml`
 * imposta `VITEST_MAX_WORKERS: 1` come INPUT di selectMaxWorkers, e il figlio
 * lo ereditava: il `--maxWorkers` scelto qui veniva sovrascritto a 1 in ogni
 * caso. Misurato il 2026-09-30 sui 76 artifact `shard-timing-related` di una
 * mattina di PR: concorrenza massima 1 in tutte, comprese le 38 con 100 o più
 * file, per cui i 2 worker di #9026 e i 3 del fallback a suite intera non
 * sono mai stati applicati. Allineare la variabile al valore scelto rende
 * l'override di Vitest concorde con la decisione invece di annullarla; senza
 * un valore scelto la variabile viene tolta e vale il default di Vitest.
 */
export function vitestChildEnv(env, maxWorkers) {
  const child = { ...env };
  if (maxWorkers) child.VITEST_MAX_WORKERS = String(maxWorkers);
  else delete child.VITEST_MAX_WORKERS;
  return child;
}
