/**
 * localize-only-skip — quando il passo 5 del template (localize-only) non ha lavoro da fare.
 *
 * Misura (CRF_STIMA, 16-12, ondata hu3f0 sulla VM): ogni membro paga circa 85 s mediani (p90 165 s)
 * fra la fine del crawl e l'uscita del processo, anche con zero chiamate AI. Il passo e'
 * `runDedicatedBaseCrawler({ localizeExistingOnly: true })`: importa il crawler condiviso (7k righe),
 * carica i punteggi dei modelli da Firestore, fa la discovery dei provider e rilegge il working set,
 * solo per concludere che nessun annuncio va tradotto. L'attribuzione di quel costo a questo passo e'
 * inferita dai log (che non avevano timestamp per passo: vedi `console-ts.mjs`), non misurata.
 *
 * Con `SKIP_AI_TRANSLATION=1` (default di ogni gruppo sulla VM e su Cloud Run) il passo non traduce:
 * marca `needsRetranslation` secondo `shouldMarkSkipAiRetranslation` (dedicated-crawler-common.mjs) e
 * ricache. Quella regola e' gia' una funzione pura dell'annuncio e della baseline della slice precedente:
 * un annuncio con mappe locale complete, non marcato e con testo sorgente invariato non produce nulla.
 * Se TUTTI gli annunci del membro sono in quel caso e il diff non ha nuovi ne' cambiati, il passo e'
 * un no-op e si salta. Ogni dubbio (baseline assente, mappe incomplete, flag gia' alzato, AI attiva)
 * lascia girare il passo, come prima.
 *
 * Non si salta con l'AI attiva: li' il passo traduce davvero e la regola sopra non basta.
 * `CRAWLER_LOCALIZE_ONLY_ALWAYS=1` ripristina il comportamento precedente senza toccare il codice.
 */

/**
 * @param {object} input
 * @param {object[]} input.jobs     annunci del membro che il passo elaborerebbe (il working set `clean`)
 * @param {{ newJobs?: object[], updatedJobs?: object[] }} input.diff   diff del passo 4
 * @param {string} input.companyKey chiave della baseline di ritraduzione (quella del template)
 * @param {NodeJS.ProcessEnv} [input.env]
 * @param {(job: object, options: object) => boolean} [input.needsWork]  per i test; di default
 *        `shouldMarkSkipAiRetranslation`, importata solo se i controlli economici passano
 * @returns {Promise<{ skip: boolean, reason: string }>}
 */
export async function decideLocalizeOnlySkip({ jobs, diff, companyKey, env = process.env, needsWork } = {}) {
  if (String(env.CRAWLER_LOCALIZE_ONLY_ALWAYS || '') === '1') {
    return { skip: false, reason: 'CRAWLER_LOCALIZE_ONLY_ALWAYS=1' };
  }
  if (String(env.SKIP_AI_TRANSLATION || '') !== '1') {
    return { skip: false, reason: 'traduzione AI attiva: il passo puo\' tradurre' };
  }
  const added = Array.isArray(diff?.newJobs) ? diff.newJobs.length : null;
  const changed = Array.isArray(diff?.updatedJobs) ? diff.updatedJobs.length : null;
  if (added === null || changed === null) return { skip: false, reason: 'diff non disponibile' };
  if (added > 0) return { skip: false, reason: `${added} annunci nuovi` };
  if (changed > 0) return { skip: false, reason: `${changed} annunci cambiati` };
  if (!Array.isArray(jobs)) return { skip: false, reason: 'working set non leggibile' };
  const key = String(companyKey || '').trim();
  if (!key) return { skip: false, reason: 'chiave del membro assente' };

  let predicate = needsWork;
  if (!predicate) {
    ({ shouldMarkSkipAiRetranslation: predicate } = await import('./dedicated-crawler-common.mjs'));
  }
  let pending = 0;
  for (const job of jobs) {
    if (predicate(job, { crawlerKey: key })) pending += 1;
  }
  if (pending > 0) return { skip: false, reason: `${pending} annunci da ritradurre o senza baseline` };
  return { skip: true, reason: `${jobs.length} annunci invariati con traduzioni complete, nessun nuovo ne' cambiato` };
}
