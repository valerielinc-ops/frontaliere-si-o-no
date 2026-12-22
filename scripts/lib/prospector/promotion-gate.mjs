/**
 * The promotion gate — the only thing standing between a synthesised crawler
 * and production, now that no human looks at it.
 *
 * The validation stage answers "did this extraction match the employer's page
 * today". That is necessary and nowhere near sufficient for an unattended
 * promotion, because the ways a synthesised crawler goes wrong are mostly
 * ways it goes wrong LATER:
 *
 *   - a listing that renders differently between visits (A/B markup, a cookie
 *     wall on the second hit, a week with no vacancies) grades well once;
 *   - a template cluster that happened to catch a news archive grades well on
 *     titles and produces nonsense inventory;
 *   - an employer whose whole listing vanishes the day after we grade it.
 *
 * So the gate is not "score above threshold". It is a conjunction of
 * independent conditions, each of which has to hold, and one of them —
 * stability — cannot be satisfied by a single run at all: it needs two
 * gradings on two different days. A candidate that has only ever been graded
 * once is not rejected, it is simply not ready, and says so.
 *
 * Every rejection carries a reason, because with no human in the loop the
 * reasons ARE the audit trail.
 */

import { tenantHostOwner } from './coverage.mjs';
import { compareCandidateValue, selectWithRestCantonQuota } from './coverage-priority.mjs';
import { qualityContractVersionOf } from './quality-contract.mjs';
import { KNOWN_AGGREGATOR_DOMAINS } from '../known-aggregator-domains.mjs';
import { normalizeHost, registrableDomain } from './registrable.mjs';
import { recordedSourceAdapterVersion } from './source-adapter-version.mjs';

/**
 * The aggregator domain a candidate reads from, if any. The `aggregator` flag
 * comes from TRACE's structural test on a listing, which a single posting page
 * on a job search engine passes; the shared denylist covers that case.
 *
 * @param {Record<string, any>} candidate
 * @returns {string}
 */
function knownAggregatorDomainOf(candidate) {
  const hosts = [candidate.tenantHost];
  try { if (candidate.careersUrl) hosts.push(new URL(candidate.careersUrl).hostname); } catch { /* malformed URL: no host */ }
  for (const host of hosts) {
    const domain = registrableDomain(normalizeHost(String(host || '')));
    if (domain && KNOWN_AGGREGATOR_DOMAINS.has(domain)) return domain;
  }
  return '';
}

/** @typedef {{ passed: boolean, reasons: string[], checks: Record<string, boolean> }} GateResult */

export const GATE_DEFAULTS = {
  minScore: 0.9,
  minSampled: 3,
  minReachable: 1,
  minTitleMatch: 0.8,
  minContentful: 0.75,
  /**
   * Quota del campione che espone una localita' svizzera source-backed.
   *
   * Non e' una difesa contro un dato falso: quella e' gia' by construction,
   * perche' `runSpecInProduction()` SCARTA la riga quando la geografia non e'
   * source-backed (`geographyDrops`) invece di sostituirle un default
   * aziendale. Quel che misura e' la RESA: quanta parte dell'inventario
   * sopravviverebbe. A 1 la soglia chiedeva che ogni singola pagina del
   * datore esponesse la localita', e il costo di quella perfezione era misurato
   * il 2026-09-05 su anker-swiss.ch: 3 pagine su 4 nel campione, 279 annunci
   * pubblicabili con localita' vera (Rheinfelden AG, Wettingen AG, Dietikon
   * ZH) e descrizioni da ~3 KB, bloccati dalla quarta pagina. Allineata a
   * `minContentful` e `minJobLikeEvidence`: sono la stessa domanda posta su tre campi
   * diversi della stessa pagina.
   */
  minLocationSourceRate: 0.75,
  minDistinct: 0.8,
  /** A structured JobPosting can supply semantic proof for opaque details. */
  minJobLikeEvidence: 0.75,
  /** Most sampled pages must prove the expected employer identity. */
  minEmployerIdentityRate: 0.75,
  minVacancies: 1,
  /** Two gradings, on two distinct days. */
  minRuns: 2,
  minDistinctDays: 2,
  /** A listing may shrink between runs, but not collapse. */
  minVacancyRetention: 0.5,
  /** How many may enter production in one run. */
  maxPerRun: 15,
};

/**
 * A missing or malformed source-backed location measurement is a failure, not
 * an invitation to infer a default geography. Keep this predicate shared by
 * VALIDATE and PROMOTE so a `good` quality score cannot re-enter the promoted
 * queue while the production gate uses a different interpretation of the same
 * measurement.
 *
 * @param {unknown} rate
 * @param {unknown} [minRate]
 * @returns {boolean}
 */
export function passesSourceBackedLocationRate(rate, minRate = GATE_DEFAULTS.minLocationSourceRate) {
  const measured = typeof rate === 'number' ? rate : NaN;
  const threshold = Number(minRate);
  return Number.isFinite(measured)
    && measured >= 0
    && measured <= 1
    && Number.isFinite(threshold)
    && measured >= threshold;
}

/** Checks that intentionally mature only after entering the PROMOTE queue. */
const PROMOTION_QUEUE_DEFERRED_CHECKS = new Set(['status', 'runs', 'days']);

/**
 * Production checks that must already pass at the VALIDATE → PROMOTE handoff.
 * Returning their stable names gives VALIDATE an evidence-bound reason when it
 * keeps a candidate retryable instead of leaving a generic queue transition.
 *
 * @param {Record<string, any>} candidate
 * @param {{ existingKeys?: Set<string>, hostOwners?: Map<string, Set<string>> }} [ctx]
 * @param {Partial<typeof GATE_DEFAULTS>} [opts]
 * @returns {string[]}
 */
export function promotionQueueFailures(candidate, ctx = {}, opts = {}) {
  const queueProbe = { ...candidate, status: 'promoted' };
  const { checks } = evaluatePromotion(queueProbe, ctx, opts);
  return Object.entries(checks)
    .filter(([name, passed]) => passed === false && !PROMOTION_QUEUE_DEFERRED_CHECKS.has(name))
    .map(([name]) => name);
}

/**
 * Select the queue state after one validation run. A quality `good` verdict is
 * not sufficient for PROMOTE: every production predicate that the fresh run
 * can prove must pass before the candidate enters that queue. Only the two-day
 * stability window is allowed to remain open there, because another good run
 * can satisfy it without changing the crawler spec.
 *
 * @param {{ verdict?: unknown, locationSourceRate?: unknown }} [report]
 * @param {Record<string, any>|null} [candidate] candidate with the fresh
 *   validation entry already appended to `validationHistory`
 * @param {{ existingKeys?: Set<string>, hostOwners?: Map<string, Set<string>> }} [ctx]
 * @param {Partial<typeof GATE_DEFAULTS>} [opts]
 * @returns {'validated'|'promoted'|'rejected'}
 */
export function candidateStatusAfterValidation(report = {}, candidate = null, ctx = {}, opts = {}) {
  // A failed/incomplete runtime snapshot is evidence about neither a bad
  // employer nor an empty listing. Keep the candidate retryable and require
  // fresh good-day observations before it can satisfy promotion stability.
  if (report.runtimeSnapshotComplete === false) return 'validated';
  if (report.verdict === 'bad') return 'rejected';
  if (report.verdict !== 'good') return 'validated';

  // Preserve the small pure-report API used by callers that only need the
  // source-backed geography verdict. The live VALIDATE stage always supplies
  // the candidate snapshot below, where the complete production gate decides
  // the queue handoff.
  if (!candidate) {
    return passesSourceBackedLocationRate(report.locationSourceRate) ? 'promoted' : 'validated';
  }

  // `status` is the state this function is deciding, while `runs` and `days`
  // deliberately mature inside the PROMOTE queue. Every other failure is a
  // concrete quality, identity, coverage or extraction problem and therefore
  // remains retryable in VALIDATE instead of inflating PROMOTE indefinitely.
  return promotionQueueFailures(candidate, ctx, opts).length ? 'validated' : 'promoted';
}

/**
 * Normalizza la leva di verifica `--min-days`.
 *
 * A 0 la condizione del gate diventa `distinctDays >= 0`, cioe' sempre vera: il
 * vincolo sui giorni sparisce del tutto mentre l'etichetta continua a dire
 * «ridotto a 1 giorno». L'input arriva da `workflow_dispatch` e non e'
 * validato, e una leva che mente su quanto ha allentato e' peggio di nessuna
 * leva. Un valore assente o non numerico torna al default pieno, non al minimo.
 *
 * @param {unknown} raw
 * @param {number} [fallback]
 * @returns {number}
 */
export function clampMinDays(raw, fallback = GATE_DEFAULTS.minDistinctDays) {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.max(1, Math.floor(n));
}

/**
 * @param {any[]} history
 * @returns {number} distinct calendar days present
 */
function distinctDays(history) {
  return new Set(history.map((h) => String(h.at || '').slice(0, 10)).filter(Boolean)).size;
}

/**
 * Decide whether one candidate may enter production unattended.
 *
 * @param {Record<string, any>} candidate
 * @param {{ existingKeys?: Set<string>, hostOwners?: Map<string, Set<string>>, sourceOwners?: Map<string, string>, sourceKeyFor?: (crawlerKey: string) => string }} [ctx]
 * @param {Partial<typeof GATE_DEFAULTS>} [opts]
 * @returns {GateResult}
 */
export function evaluatePromotion(candidate, ctx = {}, opts = {}) {
  const g = { ...GATE_DEFAULTS, ...opts };
  const reasons = [];
  /** @type {Record<string, boolean>} */
  const checks = {};
  const mark = (name, ok, why) => { checks[name] = ok; if (!ok) reasons.push(why); return ok; };

  const validationHistory = Array.isArray(candidate.validationHistory) ? candidate.validationHistory : [];
  // A generic runSpec grading cannot establish stability for a candidate that
  // now uses a dedicated source adapter. Keep both the two-day proof and the
  // latest quality measurements on that adapter's history.
  const qualityContractVersion = qualityContractVersionOf(candidate);
  const compatibleHistory = validationHistory.filter((entry) =>
    qualityContractVersionOf(entry) === qualityContractVersion);
  const sourceAdapterVersion = recordedSourceAdapterVersion(candidate);
  // A re-keyed candidate starts over: its earlier gradings may have measured
  // another employer's spec written under the same key.
  const rekeyedAt = String(candidate.rekeyedAt || '');
  const currentSpecHistory = rekeyedAt
    ? compatibleHistory.filter((entry) => String(entry?.at || '') > rekeyedAt)
    : compatibleHistory;
  const history = currentSpecHistory.filter((entry) =>
    recordedSourceAdapterVersion(entry) === sourceAdapterVersion);
  const lastIncompleteIndex = history.findLastIndex((entry) => entry.runtimeSnapshotComplete === false);
  const stabilityHistory = history.slice(lastIncompleteIndex + 1);
  const good = stabilityHistory.filter((h) => h.verdict === 'good');
  const latest = history[history.length - 1] || {};

  // `promoting` significa che il candidato e' gia' dentro una PR di promozione
  // aperta. Riselezionarlo aprirebbe una SECONDA PR con gli stessi file, perche'
  // il passaggio a `production` vive sul branch della PR e non su main finche'
  // quella non merge — e il loop riparte ogni notte da main fresco.
  mark('status', candidate.status === 'promoted',
    candidate.status === 'promoting'
      ? `gia' in promozione nella PR ${candidate.promotionPr || '(aperta)'}`
      : `stato ${candidate.status}, atteso "promoted"`);

  const aggregatorDomain = knownAggregatorDomainOf(candidate);
  mark('notAggregator', candidate.aggregator !== true && !aggregatorDomain,
    aggregatorDomain
      ? `legge da ${aggregatorDomain}, un aggregatore: non e' la pagina del datore`
      : 'e\' un aggregatore: porta inventario che hanno gia\' tutti');

  mark('hasCrawlerKey', Boolean(candidate.crawlerKey),
    'nessuna chiave crawler: la spec non e\' stata sintetizzata');

  // Nessun check sul flag `detailEnrichment`. Il rischio che motivava quel
  // check — una spec template che pubblica l'employer default (storicamente
  // Lugano) e un teaser come se fossero fatti per-annuncio — non dipende dal
  // flag: `needsDetailEnrichment()` in spec-crawler.mjs tratta la MODALITA'
  // come invariante e arricchisce OGNI spec `template`, flag o non flag
  // (pinnato da tests/prospector-core.test.ts). Il check chiedeva invece il
  // flag proprio alle spec template, cioe' a quelle sempre arricchite, e le
  // spec sintetizzate prima del 2026-08-27 non lo portano; poiche' un
  // candidato gia' `promoted` non torna mai a SYNTHESIZE, il blocco era
  // permanente e vacuo: 29 delle 34 candidate ferme li' il 2026-09-05.
  // Il rischio vero resta coperto da chi misura la pagina di dettaglio
  // vera — `sourceBackedLocation` e `contentful` — piu' il drop a runtime di
  // ogni riga senza geografia source-backed.

  mark('keyFree', !candidate.crawlerKey || !(ctx.existingKeys || new Set()).has(candidate.crawlerKey),
    `la chiave ${candidate.crawlerKey} esiste gia' in produzione`);

  // La copertura si chiede UNA volta, alla scoperta; un candidato entrato in
  // coda prima di un segnale di copertura non se la sente chiedere mai piu'.
  // Qui la si richiede sull'host del tenant, l'ultimo momento in cui la
  // risposta cambia l'esito: `recruitingapp-2998.umantis.com` e' arrivato in
  // produzione come doppione di `bethesda-spital` proprio cosi' (issue 5253).
  const tenantOwner = tenantHostOwner(candidate, ctx.hostOwners);
  mark('tenantFree', !tenantOwner,
    `il tenant ${candidate.tenantHost} e' gia' letto dal crawler ${tenantOwner}: sarebbe lo stesso datore due volte`);

  // Stessa pagina annunci di un crawler in produzione: pubblicherebbe gli
  // stessi posti una seconda volta.
  const sourceKey = ctx.sourceKeyFor?.(candidate.crawlerKey) || '';
  const sourceOwner = sourceKey ? ctx.sourceOwners?.get(sourceKey) : undefined;
  mark('sourceFree', !sourceOwner || sourceOwner === candidate.crawlerKey,
    `la stessa pagina annunci e' gia' letta dal crawler ${sourceOwner}`);

  mark('runs', good.length >= g.minRuns,
    `solo ${good.length} validazione/i buona/e su ${g.minRuns} richieste`);

  mark('days', distinctDays(good) >= g.minDistinctDays,
    `validato su ${distinctDays(good)} giorno/i distinto/i su ${g.minDistinctDays} richiesti`);

  mark('score', Number(latest.score || 0) >= g.minScore,
    `qualita' ${Number(latest.score || 0).toFixed(2)} sotto la soglia ${g.minScore}`);

  // Il campione richiesto non puo' superare gli annunci che il datore ha.
  // Con una soglia fissa a 3, un datore con 2 annunci non e' promuovibile MAI —
  // ed e' esattamente il segmento per cui il loop esiste, la micro-impresa che
  // pubblica una o due posizioni e che nessun altro indicizza. Per lei
  // giudicare 2 pagine su 2 e' copertura totale, piu' forte che campionarne 3
  // su 50: il requisito e' quindi «tutte, fino a minSampled».
  const vacancies = Number(latest.vacancyCount || 0);
  const needSample = Math.max(1, Math.min(g.minSampled, vacancies));
  mark('sampled', Number(latest.sampled || 0) >= needSample,
    `giudicato su ${latest.sampled || 0} pagine di dettaglio su ${vacancies} annunci, ne servono ${needSample}`);

  mark('reachable', Number(latest.reachableRate || 0) >= g.minReachable,
    'non tutti gli URL che pubblicheremmo risolvono');

  mark('titles', Number(latest.titleMatchRate || 0) >= g.minTitleMatch,
    `i titoli combaciano al ${Math.round(Number(latest.titleMatchRate || 0) * 100)}%, serve ${Math.round(g.minTitleMatch * 100)}%`);

  mark('contentful', Number(latest.contentfulRate || 0) >= g.minContentful,
    'troppe pagine di dettaglio senza prosa: probabile render lato client');

  const locationSourceRate = latest.locationSourceRate;
  mark('sourceBackedLocation',
    passesSourceBackedLocationRate(locationSourceRate, g.minLocationSourceRate),
    locationSourceRate === undefined
      ? 'nessuna misura della localita\' source-backed nell\'ultima validazione: serve una nuova validazione'
      : `solo il ${Math.round(Number(locationSourceRate) * 100)}% delle pagine campionate espone una localita' svizzera source-backed, serve ${Math.round(g.minLocationSourceRate * 100)}%`);

  // Titoli ripetuti nel listing sono il sintomo di DUE cose diverse: il
  // selettore che ha agganciato N copie di una riga di chrome, e il datore che
  // pubblica davvero lo stesso ruolo N volte (l'agenzia interinale, la catena
  // con piu' filiali). Solo le pagine di dettaglio le separano — e quando sono
  // fra loro diverse, il selettore ha fatto il suo lavoro. Misurato il
  // 2026-09-05 su anker-swiss.ch: 0,23 di titoli distinti, 4 pagine campionate
  // su 4 diverse, 279 annunci pubblicabili con localita' e descrizione proprie.
  // `detailDistinctRate` assente = validazione anteriore alla misura: si ricade
  // sui soli titoli, cioe' sul comportamento precedente.
  const detailDistinctRate = latest.detailDistinctRate;
  mark('distinct',
    Number(latest.distinctRate || 0) >= g.minDistinct
      || Number(detailDistinctRate || 0) >= g.minDistinct,
    detailDistinctRate === undefined
      ? 'troppi titoli ripetuti nel listing'
      : 'troppi titoli ripetuti nel listing e pagine di dettaglio non distinte fra loro');

  // Semantica, non coerenza interna. Le quattro condizioni qui sopra misurano
  // se abbiamo copiato fedelmente cio' che il datore serve; nessuna chiede se
  // cio' che serve sia un annuncio di lavoro. hotel-international le ha passate
  // tutte a 1.00 pubblicando quattro offerte di camere d'albergo.
  //
  // I tre valori sono distinti apposta:
  //   assente -> validazione anteriore al controllo, MAI misurata: blocca, e la
  //              prossima validazione fornisce il dato. Trattare "non misurato"
  //              come "passato" e' esattamente il buco che stiamo chiudendo.
  //   null    -> legacy report senza prova semantica: blocca.
  //   numero  -> confronto con la soglia.
  const jobLikeEvidenceRate = latest.jobLikeEvidenceRate;
  mark('jobLike',
    typeof jobLikeEvidenceRate === 'number' && jobLikeEvidenceRate >= g.minJobLikeEvidence,
    jobLikeEvidenceRate === undefined
      ? 'nessuna prova semantica sufficiente nell\'ultima validazione: serve una nuova validazione'
      : `solo il ${Math.round(Number(jobLikeEvidenceRate) * 100)}% dei campioni ha prova semantica sufficiente di annuncio di lavoro, serve ${Math.round(g.minJobLikeEvidence * 100)}%`);

  mark('employerIdentity',
    Number(latest.employerIdentityMismatchCount || 0) === 0
      && Number(latest.employerIdentityRate || 0) >= g.minEmployerIdentityRate,
    Number(latest.employerIdentityMismatchCount || 0) > 0
      ? `${latest.employerIdentityMismatchCount} campione/i riportano un datore diverso: da riesaminare e riprovare`
      : `identita' confermata sul ${Math.round(Number(latest.employerIdentityRate || 0) * 100)}% del campione, serve ${Math.round(g.minEmployerIdentityRate * 100)}%`);

  // Logo aziendale obbligatorio, stessa disciplina di jobLike qui sopra: senza
  // nessuno che guarda, un crawler che entra in produzione senza un logo
  // verificabile pubblica pagine annuncio col badge generico a iniziali colorate
  // al posto del brand del datore — l'esatto difetto che l'audit
  // `scripts/audit-missing-company-logos.mjs` misura sul corpus gia' in
  // produzione. Qui si chiude la falla a monte: un candidato non ci arriva mai.
  // `logoFound` e' scritto da `prospect-validate.mjs` via
  // `scripts/lib/prospector/logo-probe.mjs`, che verifica DIRETTAMENTE il
  // dominio della spec (niente da indovinare, a differenza delle aziende
  // arbitrarie che l'audit deve riconciliare a posteriori).
  //   assente -> validazione anteriore al controllo, MAI misurata: blocca.
  //   false   -> probato, nessun logo trovato sul dominio: blocca.
  //   true    -> passa.
  mark('logo', latest.logoFound === true,
    latest.logoFound === undefined
      ? 'nessuna misura del logo nell\'ultima validazione: e\' anteriore al controllo, serve una nuova validazione'
      : 'nessun logo aziendale verificabile trovato per il dominio del candidato');

  mark('vacancies', Number(latest.vacancyCount || 0) >= g.minVacancies,
    'nessun annuncio nell\'ultima validazione');

  // Stability of volume: the listing may shrink, it may not collapse. Compared
  // against the best run rather than the previous one, so a slow bleed over
  // several runs is caught too.
  const peak = Math.max(...good.map((h) => Number(h.vacancyCount || 0)), 0);
  const retention = peak > 0 ? Number(latest.vacancyCount || 0) / peak : 0;
  mark('retention', peak === 0 || retention >= g.minVacancyRetention,
    `gli annunci sono scesi al ${Math.round(retention * 100)}% del massimo osservato (${peak})`);

  return { passed: reasons.length === 0, reasons, checks };
}

/**
 * L'identita' che apre le PR di promozione reali: l'App via token
 * installato (vedi `prospector-loop.yml`, step "Mint App token").
 */
export const PROMOTION_BOT_LOGIN = 'frontaliere-automation';

/**
 * `gh pr list --json author` normalizza il login di una GitHub App come
 * `app/<slug>`, la REST API grezza come `<slug>[bot]` — due grafie per la
 * stessa identita'. Le spoglia entrambe prima del confronto.
 *
 * @param {string} [login]
 * @returns {string}
 */
function normalizeAuthorLogin(login) {
  return String(login || '').replace(/^app\//, '').replace(/\[bot\]$/i, '');
}

/**
 * La PR di promozione gia' in volo, se c'e'.
 *
 * Estratto qui perche' sia verificabile: la decisione «apro o non apro una
 * seconda PR» e' quella che, sbagliata, blocca l'intera pipeline — due PR aperte
 * rigenerano gli stessi 22 `crawler-group-*.yml` dalla stessa base e non mergia
 * piu' nessuna delle due.
 *
 * Il match e' su prefisso del branch E autore: un branch aperto a mano con lo
 * stesso prefisso (es. un test manuale) non conta come promozione reale.
 * Contare solo il prefisso bloccherebbe il loop indefinitamente su quel
 * branch, indistinguibile da una vera promozione in volo, finche' un umano
 * non lo nota e lo chiude — vanificando l'auto-riparazione descritta sopra
 * (follow-up #6305 item 3).
 *
 * @param {{ number: number|string, createdAt?: string, title?: string, url?: string, headRefName?: string, author?: { login?: string } }[]} openPrs
 * @param {string} [prefix]
 * @param {string} [expectedAuthor]
 * @returns {{ number: string, createdAt: string, title: string, url: string }|null}
 */
export function findOpenPromotionPr(openPrs = [], prefix = 'prospector/promote-', expectedAuthor = PROMOTION_BOT_LOGIN) {
  const candidates = (openPrs || []).filter((r) => String(r?.headRefName || '').startsWith(prefix));
  const hit = candidates.find((r) => normalizeAuthorLogin(r?.author?.login) === expectedAuthor);
  if (hit) return { number: String(hit.number), createdAt: hit.createdAt || '', title: hit.title || '', url: hit.url || '' };
  const impostor = candidates[0];
  if (impostor) {
    // Stesso prefisso, autore diverso: segnala esplicitamente invece di
    // ignorare in silenzio, cosi' un branch di test rimasto aperto si
    // riconosce nei log invece di sembrare "nessuna promozione in volo".
    const who = normalizeAuthorLogin(impostor.author?.login) || '(sconosciuto)';
    console.log(`branch di promozione "${impostor.headRefName}" (#${impostor.number}) ignorato: autore "${who}" diverso da "${expectedAuthor}"`);
  }
  return null;
}

/**
 * Rank and cap the promotable set.
 *
 * Rank by shared vacancy value after the full quality gate, with the same
 * geographic share used by the other stages.
 *
 * @param {Record<string, any>[]} candidates
 * @param {{ existingKeys?: Set<string>, hostOwners?: Map<string, Set<string>>, sourceOwners?: Map<string, string>, sourceKeyFor?: (crawlerKey: string) => string }} [ctx]
 * @param {Partial<typeof GATE_DEFAULTS>} [opts]
 * @returns {{ promotable: any[], blocked: { candidate: any, reasons: string[], checks: Record<string, boolean>, sameRunTwinOf?: string }[], capped: number }}
 */
export function selectForPromotion(candidates, ctx = {}, opts = {}) {
  const g = { ...GATE_DEFAULTS, ...opts };
  const promotable = [];
  const blocked = [];
  for (const c of candidates) {
    const res = evaluatePromotion(c, ctx, opts);
    if (res.passed) promotable.push(c);
    else blocked.push({ candidate: c, reasons: res.reasons, checks: res.checks });
  }
  const now = Date.now();
  const compare = (a, b) => compareCandidateValue(a, b, now)
    || String(a.key ?? a.crawlerKey ?? '').localeCompare(String(b.key ?? b.crawlerKey ?? ''));
  // Fra candidati dello stesso giro con la stessa fonte passa il migliore.
  const claimed = new Map();
  const distinct = [];
  for (const c of [...promotable].sort(compare)) {
    const sourceKey = ctx.sourceKeyFor?.(c.crawlerKey) || '';
    const twin = sourceKey ? claimed.get(sourceKey) : undefined;
    if (twin) {
      blocked.push({
        candidate: c, reasons: [`stessa pagina annunci di ${twin}`], checks: { sourceFree: false }, sameRunTwinOf: twin,
      });
      continue;
    }
    if (sourceKey) claimed.set(sourceKey, c.crawlerKey);
    distinct.push(c);
  }
  const selected = selectWithRestCantonQuota(distinct, g.maxPerRun, { compare });
  return { promotable: selected, blocked, capped: distinct.length - selected.length };
}

/** @param {{ checks?: Record<string, boolean> }} item */
function failedChecksOf(item) {
  return Object.entries(item?.checks || {})
    .filter(([, passed]) => passed === false)
    .map(([name]) => name);
}

/** @param {{ candidate?: Record<string, any> }} item */
function promotionCandidateKey(item) {
  return String(item?.candidate?.key || item?.candidate?.crawlerKey || '(senza chiave)');
}

/** I soli predicati che una run successiva puo' soddisfare da se'. */
const STABILITY_CHECKS = new Set(['runs', 'days']);

/** @param {string[]} failed */
function isStabilityOnly(failed) {
  return failed.length > 0 && failed.every((name) => STABILITY_CHECKS.has(name));
}

/**
 * Separate candidates waiting only for the two-day stability window from
 * candidates failing any other production condition. The distinction keeps
 * the PROMOTE log actionable: the first group needs another validation run,
 * while the second group needs a concrete data or gate diagnosis.
 *
 * Missing check details are deliberately classified as `other`, so an
 * incomplete audit record cannot be mistaken for a stability-only block.
 *
 * @param {{ checks?: Record<string, boolean> }[]} blocked
 * @returns {{ stabilityOnly: number, other: number }}
 */
export function summarizePromotionBlocks(blocked = []) {
  let stabilityOnly = 0;
  let other = 0;
  for (const item of blocked) {
    if (isStabilityOnly(failedChecksOf(item))) stabilityOnly += 1;
    else other += 1;
  }
  return { stabilityOnly, other };
}

/** Oltre questi giorni un blocco non dovuto alla stabilita' e' una prova mai rifatta. */
export const STALE_PROMOTED_DAYS = 3;

/**
 * I `promoted` fermi per motivi diversi dalla sola stabilita' che VALIDATE non
 * rimisura da piu' di `maxAgeDays` giorni, o non ha mai misurato. Un giro di
 * VALIDATE li conferma o li riporta a `validated`: chi resta qui non riceve lo
 * slot, e gli «0%» del gate non descrivono il suo sito. Chi ha passato il gate
 * e cede il posto a un gemello dello stesso giro non e' fermo: non conta.
 *
 * @param {{ candidate?: Record<string, any>, checks?: Record<string, boolean>, sameRunTwinOf?: string }[]} blocked
 * @param {{ now?: number, maxAgeDays?: number }} [opts]
 * @returns {{ key: string, lastValidationAt: string|null }[]}
 */
export function stalePromotedBlocks(blocked = [], { now = Date.now(), maxAgeDays = STALE_PROMOTED_DAYS } = {}) {
  return blocked
    .filter((item) => !item.sameRunTwinOf && !isStabilityOnly(failedChecksOf(item)))
    .map((item) => ({
      key: promotionCandidateKey(item),
      lastValidationAt: lastValidationAt(item.candidate),
    }))
    .filter(({ lastValidationAt: at }) => !at || now - Date.parse(at) > maxAgeDays * 86_400_000)
    .sort((a, b) => a.key.localeCompare(b.key));
}

/**
 * L'ultima validazione registrata, sotto qualunque contratto di qualita'.
 *
 * @param {Record<string, any>|null|undefined} candidate
 * @returns {string|null}
 */
export function lastValidationAt(candidate) {
  const history = Array.isArray(candidate?.validationHistory) ? candidate.validationHistory : [];
  return history.map((entry) => String(entry?.at || ''))
    .filter((at) => Number.isFinite(Date.parse(at)))
    .sort().at(-1) || null;
}

/**
 * Attribuisce ogni blocco `other` ai predicati che ha effettivamente fallito
 * (#9680). La sola partizione stabilita'/altro dice QUANTI candidati servono
 * una diagnosi, non QUALE: il tally per testo della ragione si frammenta,
 * perche' le ragioni portano i valori misurati ("qualita' 0.62 sotto...",
 * "qualita' 0.71 sotto..."), e la sua top-10 nasconde la coda. Qui si conta
 * per NOME del check, che e' stabile fra le run e confrontabile nel tempo.
 *
 * `unattributed` elenca i candidati `other` senza una causa concreta: nessun
 * check a `false` oppure nessuna ragione registrata. Deve restare vuoto; un
 * elemento qui e' un blocco che nessun predicato spiega, cioe' un difetto
 * del gate o del record, non del candidato.
 *
 * I conteggi di `failedChecks` si sovrappongono: un candidato puo' fallire
 * piu' predicati. Ordinati per frequenza decrescente, poi per nome, cosi'
 * l'output e' deterministico.
 *
 * @param {{ candidate?: Record<string, any>, reasons?: string[], checks?: Record<string, boolean> }[]} blocked
 * @returns {{ stabilityOnly: number, other: number, failedChecks: Record<string, number>, stabilityOnlyKeys: string[], unattributed: string[], candidateFailures: { key: string, failedChecks: string[] }[] }}
 */
export function diagnosePromotionBlocks(blocked = []) {
  const { stabilityOnly, other } = summarizePromotionBlocks(blocked);
  /** @type {Record<string, number>} */
  const tally = {};
  const stabilityOnlyKeys = [];
  const unattributed = [];
  const candidateFailures = [];
  for (const item of blocked) {
    const failed = failedChecksOf(item);
    const key = promotionCandidateKey(item);
    candidateFailures.push({ key, failedChecks: failed });
    if (isStabilityOnly(failed)) {
      stabilityOnlyKeys.push(key);
      continue;
    }
    for (const name of failed) tally[name] = (tally[name] || 0) + 1;
    const hasReason = Array.isArray(item?.reasons) && item.reasons.some((r) => String(r || '').trim());
    if (failed.length === 0 || !hasReason) unattributed.push(key);
  }
  const failedChecks = Object.fromEntries(
    Object.entries(tally).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])),
  );
  candidateFailures.sort((a, b) => a.key.localeCompare(b.key)
    || a.failedChecks.join(',').localeCompare(b.failedChecks.join(',')));
  return {
    stabilityOnly,
    other,
    failedChecks,
    stabilityOnlyKeys: stabilityOnlyKeys.sort(),
    unattributed: unattributed.sort(),
    candidateFailures,
  };
}
