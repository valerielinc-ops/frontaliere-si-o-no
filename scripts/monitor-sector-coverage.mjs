#!/usr/bin/env -S npx tsx
import { pathToFileURL } from 'node:url';
import { readJsonFile } from './lib/read-large-json.mjs';
import { realpathSync } from 'node:fs';
/**
 * monitor-sector-coverage.mjs — Post-deploy check for job-matching coverage
 * gaps across every canton×profession page family, not just Ticino.
 *
 * frontaliere-si-o-no ships job data via 580+ per-employer crawlers
 * (docs/CRAWLERS.md). A zero in one canton is not, by itself, proof of a
 * missing crawler or a matcher defect: this monitor reports only causes
 * supported by its current corpus evidence and preserves unknown otherwise.
 * Any profession/sector whose local employers aren't individually onboarded
 * may show 0 real matches, in ANY canton. That is the root cause behind issue #4824
 * ("camerieri" TI sector: 0 match) — but it was only VISIBLE
 * for Ticino because only a TI-only monitor existed. Identical gaps in
 * GR/VS/VD/ZH/etc were invisible to CI. This script generalizes detection
 * to every canton×profession page family so the class of bug (not just
 * the one Ticino instance) gets tracked.
 *
 * Checks three independently-gated page families and opens/updates one
 * tracking issue per family (dedup by stable title via
 * github-issue-creator.mjs):
 *
 *   A. TI sector hubs (`/cerca-lavoro-ticino/{settore}/`,
 *      jobSectorLanding.ts / jobSectorPagesPlugin.ts) — no job-count floor
 *      (owner decision 2026-07-16), pages stay indexed even at 0 real
 *      matches. Original #4824 check, behavior unchanged.
 *   B. TI legacy profession pages (`/lavoro-ticino-{ruolo}/`,
 *      professionLandingsData.ts / professionLandingsPlugin.ts) — UNLIKE A,
 *      this family has had a MIN_JOBS floor + noindex bridge since #5322/
 *      #5323 (`professionJobsFloor.ts`), with a 30-day grace window on
 *      recently-expired postings. A 0-live profession here is therefore
 *      either still indexed (riding the grace window on expired listings)
 *      or already bridged to noindex — never automatically a live thin
 *      page the way A's sector hubs are. The check below re-derives the
 *      same verdict the real page emitter uses so the two never drift.
 *   C. All-canton profession-canton pages (`/lavoro-{cantone}-{ruolo}/`,
 *      professionCantonLandings.ts, every canton except TI) — these DO
 *      have a MIN_JOBS floor + automatic noindex bridge, so a 0-match pair
 *      is never a thin-content risk there. Still worth surfacing: a
 *      profession with 0 matches in EVERY canton nationally (incl. TI) is
 *      a pure crawler-category gap — same root cause as A/B, just masked
 *      by the bridge instead of showing up as a live empty page. A
 *      profession missing in only some cantons is a lower-priority
 *      coverage signal for crawler-onboarding backlog triage.
 *
 * Reuses the real build-time aggregators (aggregateProfessionJobs,
 * aggregateProfessionJobsByCanton from professionJobsAggregate.ts) so
 * counts never drift from what the live pages actually show. Those
 * aggregators hardcode reading `<rootDir>/data/jobs.json`; this post-deploy
 * job only restores `public/data/jobs.json` (data/jobs.json is gitignored
 * and absent in that checkout), so we symlink it into a scratch `data/`
 * dir rather than duplicating the matching logic here.
 *
 * Always exits 0 — non-blocking, alerting only.
 * Usage: node --import tsx/esm scripts/monitor-sector-coverage.mjs [--dry-run]
 *        --dry-run: valuta e stampa, ma non scrive l'artefatto e non apre issue.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { GH_EXEC_MAX_BUFFER } from './lib/gh-exec-buffer.mjs';
import { selectLiveListingInventory } from './lib/active-job-liveness.mjs';
import { buildScheda } from './lib/monitor-scheda.mjs';
import { SECTION_LEGACY_TI_PATH } from '../build-plugins/shared/cantonSection.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

const JOBS_PATH = path.join(REPO_ROOT, 'public/data/jobs.json');
const EXPIRED_JOBS_PATH = path.join(REPO_ROOT, 'public/data/expired-jobs.json');

// Mirrors MIN_JOBS in build-plugins/professionCantonLandings.ts — the floor
// below which a profession-canton page falls back to a noindex bridge.
const MIN_JOBS = 3;
const DRY_RUN = process.argv.includes('--dry-run');
const TI_SECTOR_HUB_PATH = SECTION_LEGACY_TI_PATH.it;

/**
 * Zero TI già verificati come strutturali: il mercato watchmaking è
 * concentrato fuori dal Ticino e l'audit del corpus non ha trovato una
 * vacancy genuina di orologeria in TI. Questo è un'eccezione osservabile,
 * non un'allowlist di silenziamento: resta applicata solo mentre il settore
 * è davvero nello zero set calcolato qui sotto. Una vacancy TI verificata
 * lo fa uscire automaticamente da questa classificazione.
 */
export const STRUCTURAL_TI_ZERO_EVIDENCE = Object.freeze({
  orologeria: Object.freeze({
    reason: 'Mercato watchmaking concentrato fuori TI; nessuna vacancy TI genuina verificata nel corpus.',
    reclassifyWhen: 'Una vacancy TI verificata entra nel corpus pubblicato.',
  }),
});

const STRUCTURAL_TI_ZERO_SECTOR_SET = new Set(Object.keys(STRUCTURAL_TI_ZERO_EVIDENCE));

/**
 * Separa gli zeri TI già spiegati da quelli che richiedono ancora una
 * verifica di copertura. `zeroSectors` deriva da offerte reali pubblicate:
 * non può quindi classificare strutturalmente un settore che abbia già una
 * vacancy TI verificata.
 *
 * @param {Iterable<string>} zeroSectors
 * @returns {{structuralZeroSectors: string[], actionableZeroSectors: string[]}}
 */
export function classifyTiSectorZeros(zeroSectors) {
  const structuralZeroSectors = [];
  const actionableZeroSectors = [];
  for (const sector of zeroSectors) {
    if (STRUCTURAL_TI_ZERO_SECTOR_SET.has(sector)) structuralZeroSectors.push(sector);
    else actionableZeroSectors.push(sector);
  }
  return { structuralZeroSectors, actionableZeroSectors };
}

function log(emoji, msg) {
  console.log(`${emoji} ${msg}`);
}

function runUrl() {
  return process.env.GITHUB_REPOSITORY && process.env.GITHUB_RUN_ID
    ? `https://github.com/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}`
    : '(local run)';
}

// --- DELTA + ARTEFATTO DEL GAP SET (issue #5323) -----------------------------
// #5323 non e' un difetto di codice — le pagine sono gia' protette da MIN_JOBS
// + bridge noindex — ma il SEGNALE era rotto: il check gira a ogni post-deploy
// e ri-postava sempre lo STESSO commento di 15 bullet, identico al precedente,
// consumando budget del fixer e seppellendo l'informazione utile sotto le
// ricorrenze. Due cambiamenti:
//
//   1. DELTA: lo stato del gap set viaggia dentro il commento stesso come
//      marker HTML machine-readable. Al giro dopo lo rileggiamo e commentiamo
//      SOLO se qualcosa e' cambiato (gap nuovi / gap chiusi). Nessun delta →
//      nessun commento.
//   2. ARTEFATTO: il gap set COMPLETO viene persistito come JSON. Prima veniva
//      buttato via (`belowFloorByProfession` moriva a fine funzione) e l'unica
//      traccia erano i 15 bullet troncati del commento — lossy per costruzione.
//
// Perche' lo stato sta nel COMMENTO e non in un file: il runner post-deploy e'
// effimero e il workflow committa solo `data/previous-slug-winners.json`, non
// un `data/**` arbitrario. Un file su disco non sopravvive fra due deploy senza
// toccare il workflow (che il token GitHub App non puo' nemmeno pushare, #1724).
// L'issue canonica, che gia' esiste ed e' gia' deduplicata per titolo, e' l'unico
// store persistente disponibile a costo zero.
//
// BIAS ESPLICITO: qualunque fallimento nella lettura dello stato precedente
// (issue non trovata, gh in errore, marker assente o corrotto) → `null` →
// commentiamo come si faceva prima. Il rumore e' un fastidio, la soppressione
// silenziosa di una regressione no: non sopprimiamo mai su incertezza.
const GAP_ISSUE_TITLE = 'Copertura professioni per cantone: gap sistemici rilevati';
const GAP_STATE_MARKER = 'COVERAGE_GAP_STATE_V1';
const GAP_ARTIFACT_PATH = path.join(REPO_ROOT, 'data/profession-canton-coverage-gaps.json');

/**
 * Stato confrontabile del gap set: professioni a zero nazionale + coppie
 * `professione:cantone` sotto soglia. Ordinato → diff stabile. Pura.
 * @param {{nationalZero: string[], belowFloorByProfession: Map<string, {cantonKey: string, liveCount: number}[]>}} input
 */
export function buildGapState({ nationalZero, belowFloorByProfession }) {
  return {
    nationalZero: [...nationalZero].sort(),
    pairs: [...belowFloorByProfession.entries()]
      .flatMap(([id, entries]) => entries.map((e) => `${id}:${e.cantonKey}`))
      .sort(),
  };
}

/** Marker HTML machine-readable da appendere al corpo del commento. Pura. */
export function serializeGapState(state) {
  return `<!-- ${GAP_STATE_MARKER}: ${JSON.stringify(state)} -->`;
}

/**
 * Ultimo stato serializzato presente nel testo (body + commenti concatenati),
 * o null se assente/corrotto. Prende l'ULTIMO: i commenti sono cronologici.
 * Pura → testabile.
 * @param {string} text
 */
export function parseGapState(text) {
  const re = new RegExp(`<!--\\s*${GAP_STATE_MARKER}:\\s*([\\s\\S]*?)\\s*-->`, 'g');
  let last = null;
  for (const m of String(text || '').matchAll(re)) last = m[1];
  if (last === null) return null;
  try {
    const parsed = JSON.parse(last);
    if (!parsed || !Array.isArray(parsed.nationalZero) || !Array.isArray(parsed.pairs)) return null;
    return parsed;
  } catch {
    return null; // marker corrotto → trattato come "nessuno stato" → commenta
  }
}

/**
 * Delta fra due stati. `prev` null (primo giro / stato illeggibile) → tutto e'
 * "nuovo" e `changed` e' true, cioe' si commenta la baseline. Pura.
 */
export function diffGapState(prev, next) {
  const prevZero = new Set(prev?.nationalZero || []);
  const prevPairs = new Set(prev?.pairs || []);
  const nextZero = new Set(next.nationalZero);
  const nextPairs = new Set(next.pairs);
  const openedZero = next.nationalZero.filter((x) => !prevZero.has(x));
  const closedZero = [...prevZero].filter((x) => !nextZero.has(x)).sort();
  const openedPairs = next.pairs.filter((x) => !prevPairs.has(x));
  const closedPairs = [...prevPairs].filter((x) => !nextPairs.has(x)).sort();
  return {
    openedZero,
    closedZero,
    openedPairs,
    closedPairs,
    changed:
      openedZero.length + closedZero.length + openedPairs.length + closedPairs.length > 0,
  };
}

/**
 * Gap set completo in forma ordinata e deterministica, pronto per il JSON.
 * Ordinamento: numero di cantoni sotto soglia desc, poi id asc — lo stesso
 * criterio del commento, ma SENZA il troncamento a 15. Pura.
 */
export function buildGapArtifact({ nationalZero, belowFloorByProfession, minJobs, cantonCount }) {
  return {
    _generatedAt: new Date().toISOString(),
    _minJobs: minJobs,
    _nonTiCantonCount: cantonCount,
    _ordering:
      'cantoni-sotto-soglia desc, poi professionId asc. NON ordinato per volume di ricerca: vedi _orderingNote.',
    _orderingNote:
      'Un ordinamento per domanda (volume x cantone) richiederebbe un segnale non circolare per (professione, cantone), che oggi non esiste nel repo: le coppie sotto soglia rendono un bridge noindex e quindi guadagnano ~0 impression PER COSTRUZIONE, percio\' data/evidence-index.json (gsc.pages) ordinerebbe per "gap che gia\' serviamo in parte", l\'inverso dell\'intento. Attenzione: il campo `cantons` di data/profession-keyword-opportunities.json e\' OFFERTA (conteggi annunci), non domanda.',
    nationalZero: [...nationalZero].sort(),
    belowFloor: [...belowFloorByProfession.entries()]
      .map(([professionId, entries]) => ({
        professionId,
        cantonCount: entries.length,
        cantons: [...entries].sort((a, b) => a.cantonKey.localeCompare(b.cantonKey)),
      }))
      .sort((a, b) => b.cantonCount - a.cantonCount || a.professionId.localeCompare(b.professionId)),
  };
}

/**
 * Sezione markdown del delta. Estratta e pura proprio perche' e' la parte
 * fragile: e' un'unica concatenazione di rami opzionali, e un ramo vuoto che
 * non porta il proprio separatore incolla due grassetti ("**Nessun gap
 * nuovo.****3 gap CHIUSI**"). Ogni blocco qui termina con la propria riga
 * vuota, e il caso "solo chiusure" ha un test dedicato.
 *
 * @param {{openedZero: string[], closedZero: string[], openedPairs: string[], closedPairs: string[]}} delta
 * @param {{minJobs: number, totalPairs: number, totalZero: number, pairLabel: (p: string) => string}} ctx
 */
export function renderDeltaSection(delta, { minJobs, totalPairs, totalZero, pairLabel }) {
  const bulletList = (items, max = 20) => {
    const shown = items.slice(0, max).map((p) => `- ${pairLabel(p)}`);
    if (items.length > max) shown.push(`- …e altri ${items.length - max} (elenco completo nell'artefatto)`);
    return shown.join('\n');
  };
  const blocks = [];
  if (delta.openedZero.length === 0 && delta.openedPairs.length === 0) {
    blocks.push('**Nessun gap nuovo.**');
  }
  if (delta.openedZero.length > 0) {
    blocks.push(
      `**${delta.openedZero.length} professione/i passata/e a ZERO nazionale:**\n\n${delta.openedZero.map((id) => `- \`${id}\``).join('\n')}`,
    );
  }
  if (delta.openedPairs.length > 0) {
    blocks.push(
      `**${delta.openedPairs.length} gap NUOVI** (coppia professione×cantone scesa sotto ${minJobs}):\n\n${bulletList(delta.openedPairs)}`,
    );
  }
  if (delta.closedZero.length > 0) {
    blocks.push(
      `**${delta.closedZero.length} professione/i non più a zero nazionale:**\n\n${delta.closedZero.map((id) => `- \`${id}\``).join('\n')}`,
    );
  }
  if (delta.closedPairs.length > 0) {
    blocks.push(
      `**${delta.closedPairs.length} gap CHIUSI** (coppia risalita a ≥${minJobs}):\n\n${bulletList(delta.closedPairs)}`,
    );
  }
  blocks.push(`Totale corrente: ${totalPairs} coppie sotto soglia, ${totalZero} professioni a zero nazionale.`);
  return `### Delta rispetto alla rilevazione precedente\n\n${blocks.join('\n\n')}\n`;
}

/** Scrive l'artefatto. Best-effort: un errore di IO non deve rompere il post-deploy. */
function writeGapArtifact(artifact) {
  if (DRY_RUN) {
    log('🔎', `[dry-run] salterei la scrittura di ${path.relative(REPO_ROOT, GAP_ARTIFACT_PATH)}`);
    return;
  }
  try {
    fs.mkdirSync(path.dirname(GAP_ARTIFACT_PATH), { recursive: true });
    fs.writeFileSync(GAP_ARTIFACT_PATH, `${JSON.stringify(artifact, null, 2)}\n`);
    log('📄', `Gap set completo scritto in ${path.relative(REPO_ROOT, GAP_ARTIFACT_PATH)} (${artifact.belowFloor.length} professioni sotto soglia, ${artifact.nationalZero.length} a zero nazionale)`);
  } catch (e) {
    log('⚠️', `scrittura artefatto fallita (non bloccante): ${String(e).slice(0, 140)}`);
  }
}

// --- STATO A INSIEME DI ID PER LE FAMIGLIE A E B (issue 5429, issue 9938) ----
// Le famiglie A (settori TI) e B (professioni TI legacy) chiamavano createIssue
// a ogni post-deploy senza condizioni: github-issue-creator.mjs trasforma ogni
// chiamata su una issue aperta in un commento «Recurrence», e la issue 5429 ne
// ha accumulati 184, 174 dei quali con lo stesso insieme di ruoli del commento
// precedente. Stesso rimedio della famiglia C qui sopra, in forma generica:
// lo stato viaggia come marker HTML nel commento, e si commenta solo quando
// l'insieme cambia — oppure come BATTITO quando l'ultimo commento con lo stato
// ha piu' di RECURRENCE_HEARTBEAT_DAYS giorni. Il battito serve perche' quando
// il gap si azzera il ramo esce senza scrivere niente (non puo' registrare la
// risoluzione): se poi il gap ricompare identico, senza il battito resterebbe
// muto per sempre.
//
// Stesso BIAS della famiglia C: stato illeggibile, issue chiusa o assente,
// data del commento non interpretabile → nessuna soppressione.
export const TI_SECTOR_ISSUE_TITLE = 'TI sector coverage: settori a 0 match reali';
export const TI_SECTOR_STATE_MARKER = 'COVERAGE_TI_SECTOR_STATE_V1';
export const TI_LEGACY_ISSUE_TITLE = 'TI profession coverage (legacy): ruoli a 0 match reali';
export const TI_LEGACY_STATE_MARKER = 'COVERAGE_TI_LEGACY_STATE_V1';
export const RECURRENCE_HEARTBEAT_DAYS = 7;
const DAY_MS = 86_400_000;

const markerRegex = (marker) =>
  new RegExp(`<!--\\s*${String(marker).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}:\\s*([\\s\\S]*?)\\s*-->`, 'g');

const isStringArray = (v) => Array.isArray(v) && v.every((x) => typeof x === 'string');

/** Stato `{ ids: [...] }` valido: forma minima di ogni stato a insieme di id. Pura. */
export function isIdSetState(state) {
  return !!state && typeof state === 'object' && isStringArray(state.ids);
}

/** Stato della famiglia B: gli id piu' la ripartizione grace window / noindex. Pura. */
export function isTiLegacyState(state) {
  if (
    !isIdSetState(state) ||
    !isStringArray(state.indexedViaGrace) ||
    !isStringArray(state.bridgedNoindex) ||
    !isStringArray(state.crawlerGap) ||
    !isStringArray(state.matcherGap) ||
    !isStringArray(state.unknown)
  ) return false;

  const causeIds = [...state.crawlerGap, ...state.matcherGap, ...state.unknown];
  const uniqueCauseIds = new Set(causeIds);
  return uniqueCauseIds.size === causeIds.length && sameMembers(causeIds, state.ids);
}

/**
 * Classifica uno zero TI solo con evidenza esplicita. `verifiedUnmatchedTiTitleCount`
 * deve provenire da una fonte indipendente e validata di titoli TI pertinenti:
 * il monitor attuale non ne ha una e il chiamante passa `null`, quindi non
 * inferisce mai un matcher-gap da categoria o titolo localizzato. Un match del
 * matcher professionale negli altri cantoni prova invece il crawler-gap; ogni
 * evidenza mancante o ambigua resta unknown. Pura.
 */
export function classifyTiLegacyZeroCause({
  tiLiveCount,
  nonTiLiveCounts,
  verifiedUnmatchedTiTitleCount = null,
}) {
  if (tiLiveCount !== 0) return 'unknown';
  if (Number.isInteger(verifiedUnmatchedTiTitleCount) && verifiedUnmatchedTiTitleCount > 0) {
    return 'matcher-gap';
  }
  if (Array.isArray(nonTiLiveCounts) && nonTiLiveCounts.some((count) => Number.isFinite(count) && count > 0)) {
    return 'crawler-gap';
  }
  return 'unknown';
}

/** Rende una riga evidence-based per ciascun id zero, senza omettere unknown. Pura. */
export function renderTiLegacyZeroCauseLines(zeroIds, classificationById) {
  return zeroIds.map((id) => {
    const { cause = 'unknown', matchingCantons = [] } = classificationById.get(id) ?? {};
    if (cause === 'crawler-gap') {
      const evidence = matchingCantons.map(({ cantonKey, liveCount }) => `${cantonKey} (${liveCount})`).join(', ');
      return `- \`${id}\`: \`crawler-gap\` — lo stesso matcher trova offerte in ${evidence}, ma non in TI.`;
    }
    if (cause === 'matcher-gap') {
      return `- \`${id}\`: \`matcher-gap\` — titoli TI pertinenti ma non riconosciuti, verificati da una fonte indipendente.`;
    }
    return `- \`${id}\`: \`unknown\` — nessun match cross-canton disponibile e nessuna evidenza indipendente di titoli TI pertinenti non riconosciuti.`;
  }).join('\n');
}

/** Marker HTML machine-readable da appendere al corpo del commento. Pura. */
export function serializeStateMarker(marker, state) {
  return `<!-- ${marker}: ${JSON.stringify(state)} -->`;
}

/**
 * ULTIMO marker `marker` presente nel testo, o null se assente, JSON corrotto
 * o forma rifiutata da `isValid`. Come parseGapState: un ultimo marker
 * invalido NON ricade su uno piu' vecchio (sarebbe uno stato superato). Pura.
 * @param {string} marker
 * @param {string} text
 * @param {(state: unknown) => boolean} [isValid]
 */
export function parseStateMarker(marker, text, isValid = isIdSetState) {
  let last = null;
  for (const m of String(text || '').matchAll(markerRegex(marker))) last = m[1];
  if (last === null) return null;
  try {
    const parsed = JSON.parse(last);
    return isValid(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** `{ ids }` deduplicato e ordinato → confronto stabile. Pura. */
export function buildIdSetState(ids) {
  return { ids: [...new Set(ids)].sort() };
}

const sameMembers = (a, b) => {
  const left = [...new Set(Array.isArray(a) ? a : [])].sort();
  const right = [...new Set(Array.isArray(b) ? b : [])].sort();
  return left.length === right.length && left.every((x, i) => x === right[i]);
};

/**
 * Delta fra due stati a insieme di id. `opened`/`closed` riguardano `ids`;
 * `regrouped` elenca le ALTRE liste dello stato (per B: grace/noindex) la cui
 * composizione e' cambiata a parita' di id — un ruolo che esce dalla grace
 * window e passa a noindex e' un cambio vero. `prev` null → `changed: true`,
 * anche con insieme vuoto: su incertezza non si sopprime. Pura.
 */
export function diffIdSets(prev, next) {
  const nextIds = [...new Set(next.ids)].sort();
  if (!prev) return { opened: nextIds, closed: [], regrouped: [], changed: true };
  const prevSet = new Set(prev.ids);
  const nextSet = new Set(nextIds);
  const opened = nextIds.filter((x) => !prevSet.has(x));
  const closed = [...prevSet].filter((x) => !nextSet.has(x)).sort();
  const listKeys = new Set(
    [...Object.keys(prev), ...Object.keys(next)].filter(
      (k) => k !== 'ids' && (Array.isArray(prev[k]) || Array.isArray(next[k])),
    ),
  );
  const regrouped = [...listKeys].filter((k) => !sameMembers(prev[k], next[k])).sort();
  return { opened, closed, regrouped, changed: opened.length + closed.length + regrouped.length > 0 };
}

/**
 * Decisione di soppressione del commento di ricorrenza. true SOLO se esiste
 * uno stato precedente leggibile, con data interpretabile, identico a `next`
 * e scritto da meno di `maxAgeDays` giorni. Ogni altro caso → false (si
 * commenta). Pura.
 * @param {{previous: {state: object, createdAt: string|null} | null, next: object, now: number|Date, maxAgeDays?: number}} input
 */
export function shouldSuppressRecurrence({ previous, next, now, maxAgeDays = RECURRENCE_HEARTBEAT_DAYS }) {
  if (!previous || !previous.state) return false;
  const writtenAt = Date.parse(previous.createdAt ?? '');
  const nowMs = now instanceof Date ? now.getTime() : Number(now);
  if (!Number.isFinite(writtenAt) || !Number.isFinite(nowMs)) return false;
  if (nowMs - writtenAt >= maxAgeDays * DAY_MS) return false; // battito
  return !diffIdSets(previous.state, next).changed;
}

/**
 * Stato piu' recente dentro una issue gia' letta (`gh issue view --json
 * body,createdAt,comments`), con la data del testo che lo conteneva: il body
 * vale la `createdAt` della issue, ogni commento la propria. Si guarda il
 * testo PIU' RECENTE che porta il marker e, dentro quello, l'ultimo marker.
 * Pura.
 * @returns {{state: object, createdAt: string|null} | null}
 */
export function latestStateEntry(issue, marker, isValid = isIdSetState) {
  const pieces = [
    { text: issue?.body || '', createdAt: issue?.createdAt ?? null },
    ...(issue?.comments || []).map((c) => ({ text: c?.body || '', createdAt: c?.createdAt ?? null })),
  ];
  for (let i = pieces.length - 1; i >= 0; i -= 1) {
    if (!markerRegex(marker).test(pieces[i].text)) continue;
    const state = parseStateMarker(marker, pieces[i].text, isValid);
    return state ? { state, createdAt: pieces[i].createdAt } : null;
  }
  return null;
}

/**
 * Sezione `### Delta` del commento per le famiglie A e B. Ogni blocco termina
 * col proprio separatore (stessa regressione di renderDeltaSection). Gli id
 * restano nudi, senza path: chi conta i path nella issue vede solo l'insieme
 * corrente. Pura.
 * @param {{opened: string[], closed: string[], regrouped: string[]}} delta
 * @param {{baseline: boolean, noun: string, maxAgeDays?: number}} ctx
 */
export function renderIdSetDeltaSection(delta, { baseline, noun, maxAgeDays = RECURRENCE_HEARTBEAT_DAYS }) {
  const ids = (items) => items.map((id) => `- \`${id}\``).join('\n');
  const blocks = [];
  if (baseline) {
    blocks.push(
      `Nessuno stato precedente leggibile: questa è la rilevazione di riferimento. I giri successivi commentano solo quando l'insieme cambia, oppure come battito dopo ${maxAgeDays} giorni.`,
    );
  } else {
    if (delta.opened.length > 0) blocks.push(`**${delta.opened.length} ${noun} entrati:**\n\n${ids(delta.opened)}`);
    if (delta.closed.length > 0) blocks.push(`**${delta.closed.length} ${noun} usciti:**\n\n${ids(delta.closed)}`);
    if (delta.opened.length === 0 && delta.closed.length === 0) {
      blocks.push(
        delta.regrouped.length > 0
          ? `**Stessi ${noun}, ripartizione cambiata** (${delta.regrouped.map((k) => `\`${k}\``).join(', ')}): vedi gli elenchi sopra.`
          : `**Insieme invariato.** Commento di battito: l'ultimo stato registrato ha almeno ${maxAgeDays} giorni.`,
      );
    } else if (delta.regrouped.length > 0) {
      blocks.push(`Ripartizione cambiata anche in: ${delta.regrouped.map((k) => `\`${k}\``).join(', ')}.`);
    }
  }
  return `### Delta\n\n${blocks.join('\n\n')}\n`;
}

/**
 * Stato del giro precedente, letto dalla issue APERTA con il titolo dato
 * (body + tutti i commenti), con la data del testo che lo conteneva. Una issue
 * chiusa vale «nessuno stato». null su QUALUNQUE incertezza, e senza
 * GITHUB_REPOSITORY (esecuzione locale) non chiama nemmeno `gh`.
 * @param {{title: string, marker: string, isValid: (state: unknown) => boolean}} input
 * @returns {{state: object, createdAt: string|null} | null}
 */
function readPreviousState({ title, marker, isValid }) {
  const repo = process.env.GITHUB_REPOSITORY;
  if (!repo) return null;
  try {
    const listed = execFileSync(
      'gh',
      ['issue', 'list', '--repo', repo, '--state', 'open', '--search', `in:title "${title}"`,
        '--json', 'number,title', '--limit', '20'],
      { encoding: 'utf8', maxBuffer: GH_EXEC_MAX_BUFFER, stdio: ['ignore', 'pipe', 'ignore'] },
    );
    const prefix = title.slice(0, 60);
    const match = JSON.parse(listed || '[]').find((i) => String(i.title || '').startsWith(prefix));
    if (!match) return null;
    const viewed = execFileSync(
      'gh',
      ['issue', 'view', String(match.number), '--repo', repo, '--json', 'body,createdAt,comments'],
      { encoding: 'utf8', maxBuffer: GH_EXEC_MAX_BUFFER, stdio: ['ignore', 'pipe', 'ignore'] },
    );
    return latestStateEntry(JSON.parse(viewed || '{}'), marker, isValid);
  } catch (e) {
    log('⚠️', `lettura stato precedente fallita → commento la baseline: ${String(e).slice(0, 120)}`);
    return null;
  }
}

/** Famiglia C: stesso lettore, stato senza data (la famiglia C non ha battito). */
function readPreviousGapState() {
  return (
    readPreviousState({
      title: GAP_ISSUE_TITLE,
      marker: GAP_STATE_MARKER,
      isValid: (s) => !!s && Array.isArray(s.nationalZero) && Array.isArray(s.pairs),
    })?.state ?? null
  );
}

function createIssue({ title, description, labels }) {
  if (DRY_RUN) {
    log('🔎', `[dry-run] aprirei/aggiornerei "${title}" (${labels.join(', ')})`);
    return;
  }
  const args = [
    path.join(REPO_ROOT, 'scripts/lib/github-issue-creator.mjs'),
    '--title', title,
    '--description', description,
    '--priority', '3',
    '--workflow', 'Post-deploy Publish (side-effects + mark good)',
  ];
  for (const label of labels) args.push('--label', label);
  execFileSync('node', args, { stdio: 'inherit' });
}

async function checkTiSectorHubs({ resolveJobCanton, jobs }) {
  const { SECTOR_HUB_KEYS, countSectorJobsByLocale } = await import(
    path.join(REPO_ROOT, 'build-plugins/jobSectorLanding.ts')
  );

  const tiJobs = selectLiveListingInventory(
    jobs.filter((job) => resolveJobCanton(job) === 'TI'),
  );
  const counts = countSectorJobsByLocale(tiJobs);
  const zeroSectors = SECTOR_HUB_KEYS.filter((sector) => (counts.it?.[sector] ?? 0) === 0);
  const { structuralZeroSectors, actionableZeroSectors } = classifyTiSectorZeros(zeroSectors);

  if (zeroSectors.length === 0) {
    log('✅', 'All TI sector-hub pages have >=1 real job match.');
    return;
  }

  if (structuralZeroSectors.length > 0) {
    const details = structuralZeroSectors
      .map((sector) => {
        const evidence = STRUCTURAL_TI_ZERO_EVIDENCE[sector];
        return `${sector} (${evidence.reason} ${evidence.reclassifyWhen})`;
      })
      .join('; ');
    log('ℹ️', `Known structural TI zero(s), observed but not routed to crawler onboarding: ${details}`);
  }

  if (actionableZeroSectors.length === 0) {
    log('✅', 'No unclassified TI sector coverage gaps require crawler onboarding.');
    return;
  }

  log('⚠️', `${actionableZeroSectors.length} unclassified TI sector(s) with 0 real job matches: ${actionableZeroSectors.join(', ')}`);

  // Gli strutturali non entrano nello stato: non sono azionabili.
  const state = buildIdSetState(actionableZeroSectors);
  const previous = readPreviousState({
    title: TI_SECTOR_ISSUE_TITLE,
    marker: TI_SECTOR_STATE_MARKER,
    isValid: isIdSetState,
  });
  if (shouldSuppressRecurrence({ previous, next: state, now: Date.now() })) {
    log('🔁', `Gap set TI settori invariato (${state.ids.length} settori) — nessun commento su "${TI_SECTOR_ISSUE_TITLE}".`);
    return;
  }
  const deltaSection = renderIdSetDeltaSection(diffIdSets(previous?.state ?? null, state), {
    baseline: !previous,
    noun: 'settori',
  });

  const description = `## Sector TI 0 match reali

Le seguenti pagine \`/cerca-lavoro-ticino/{settore}/\` non hanno **nessuna offerta reale** per il canton Ticino in questo deploy. La pagina resta live/indicizzata (decisione owner 2026-07-16: nessuna soglia minima per i settori TI), ma il gap non classificato va investigato:

${actionableZeroSectors.map((s) => `- \`${TI_SECTOR_HUB_PATH}${s}/\``).join('\n')}
${structuralZeroSectors.length > 0 ? `
**Zero osservati ma strutturalmente classificati** (restano monitorati e non vengono instradati a onboarding crawler finché non entra una vacancy TI verificata):

${structuralZeroSectors.map((s) => `- \`${TI_SECTOR_HUB_PATH}${s}/\` — ${STRUCTURAL_TI_ZERO_EVIDENCE[s].reason}`).join('\n')}
` : ''}

**Possibili cause da verificare:**
- Gap di copertura crawler per questo settore/vertical (ipotesi da verificare sui match e sulle fonti per cantone)
- Regex \`SECTOR_MATCHERS\` (\`build-plugins/jobSectorLanding.ts\`) troppo stretta rispetto ai titoli/categorie reali del settore
- Domanda di lavoro genuinamente scarsa in Ticino per questo settore (verificare vs. altri cantoni)

**Run:** ${runUrl()}
**Totale job TI (raw, canton==TI):** ${tiJobs.length}

${deltaSection}
${buildScheda({
  causa: [
    `(ipotesi, da confermare.) ${actionableZeroSectors.length} settore/i TI non ha/hanno nessun match`,
    'reale nel corpus pubblicato. Il conteggio non distingue un crawler mancante da una',
    'categoria che non attraversa i matcher: questa distinzione va verificata sui titoli reali.',
  ],
  fix: [
    'Dipende dalla causa confermata: onboarding di un crawler o correzione dei matcher del',
    'settore. | **REPO**: sito; non preassegnata qui.',
  ],
  metrica: `prima=${actionableZeroSectors.length} zero TI non classificati atteso=0 zero TI non classificati`,
  comando: 'node --import tsx/esm scripts/monitor-sector-coverage.mjs --dry-run',
  note: [
    'Il comando ripete il controllo sul corpus pubblicato senza scrivere l\'artefatto e senza',
    'coniare issue: la scheda si chiude quando nessun settore TI è più a 0 match reale.',
  ],
  osservatore: [
    '`.github/workflows/post-deploy-publish.yml`, che esegue questo monitor dopo ogni deploy e',
    'apre/aggiorna la issue quando il gap ricompare. Non esiste un closer automatico: il comando',
    'qui sopra è il criterio con cui chiuderla.',
  ],
  fallimento: '`TI sector coverage: settori a 0 match reali`',
})}

${serializeStateMarker(TI_SECTOR_STATE_MARKER, state)}`;

  createIssue({
    title: TI_SECTOR_ISSUE_TITLE,
    description,
    labels: ['bug', 'funnel-seo'],
  });
}

async function checkTiLegacyProfessions(stagingRoot) {
  const { aggregateProfessionJobs, aggregateProfessionJobsByCanton, aggregateRecentlyExpiredProfessionCounts } = await import(
    path.join(REPO_ROOT, 'build-plugins/professionJobsAggregate.ts')
  );
  const { PROFESSION_IDS } = await import(
    path.join(REPO_ROOT, 'build-plugins/professionLandingsData.ts')
  );
  const { meetsJobsFloor, PROFESSION_FLOOR_GRACE_DAYS } = await import(
    path.join(REPO_ROOT, 'build-plugins/shared/professionJobsFloor.ts')
  );

  const snapshots = aggregateProfessionJobs(stagingRoot);
  const byCanton = aggregateProfessionJobsByCanton(stagingRoot);
  const zeroIds = PROFESSION_IDS.filter((id) => (snapshots[id]?.liveCount ?? 0) === 0);

  if (zeroIds.length === 0) {
    log('✅', 'All TI legacy profession pages have >=1 real job match.');
    return;
  }

  // Same verdict the real emitter (professionLandingsPlugin.ts) uses: a
  // 0-live profession is only a live/indexed thin page if it ALSO fails the
  // grace window (recently-expired TI postings within PROFESSION_FLOOR_GRACE_DAYS).
  // Otherwise it's either riding the grace window (indexed, worth flagging)
  // or already bridged to noindex,follow (safe, no thin-content risk).
  const recentlyExpired = aggregateRecentlyExpiredProfessionCounts(
    stagingRoot,
    PROFESSION_FLOOR_GRACE_DAYS,
    Date.now(),
  );
  const indexedViaGrace = [];
  const bridgedNoindex = [];
  const crawlerGap = [];
  const matcherGap = [];
  const unknown = [];
  const classificationById = new Map();
  for (const id of zeroIds) {
    const verdict = meetsJobsFloor({
      liveCount: 0,
      recentlyExpiredCount: recentlyExpired ? recentlyExpired[id] : null,
    });
    (verdict.meetsFloor ? indexedViaGrace : bridgedNoindex).push(id);

    const matchingCantons = Object.entries(byCanton)
      .filter(([cantonKey, perProfession]) => cantonKey !== 'TI' && (perProfession[id]?.liveCount ?? 0) > 0)
      .map(([cantonKey, perProfession]) => ({ cantonKey, liveCount: perProfession[id].liveCount }))
      .sort((a, b) => a.cantonKey.localeCompare(b.cantonKey));
    const cause = classifyTiLegacyZeroCause({
      tiLiveCount: snapshots[id]?.liveCount,
      nonTiLiveCounts: matchingCantons.map(({ liveCount }) => liveCount),
      // No independent, validated inventory of relevant-but-unmatched TI
      // titles is available in this monitor. Preserve unknown rather than
      // inferring a matcher defect from adjacent metadata.
      verifiedUnmatchedTiTitleCount: null,
    });
    classificationById.set(id, { cause, matchingCantons });
    ({ 'crawler-gap': crawlerGap, 'matcher-gap': matcherGap, unknown })[cause].push(id);
  }

  crawlerGap.sort();
  matcherGap.sort();
  unknown.sort();

  log(
    '⚠️',
    `${zeroIds.length} TI legacy profession page(s) with 0 real job matches ` +
      `(${indexedViaGrace.length} indexed via grace, ${bridgedNoindex.length} bridged noindex): ${zeroIds.join(', ')}`,
  );

  const state = {
    ...buildIdSetState(zeroIds),
    indexedViaGrace: [...indexedViaGrace].sort(),
    bridgedNoindex: [...bridgedNoindex].sort(),
    crawlerGap,
    matcherGap,
    unknown,
  };
  const previous = readPreviousState({
    title: TI_LEGACY_ISSUE_TITLE,
    marker: TI_LEGACY_STATE_MARKER,
    isValid: isTiLegacyState,
  });
  if (shouldSuppressRecurrence({ previous, next: state, now: Date.now() })) {
    log('🔁', `Gap set TI legacy invariato (${state.ids.length} ruoli) — nessun commento su #5429.`);
    return;
  }
  const deltaSection = renderIdSetDeltaSection(diffIdSets(previous?.state ?? null, state), {
    baseline: !previous,
    noun: 'ruoli',
  });

  const zeroCauseLines = renderTiLegacyZeroCauseLines(zeroIds, classificationById);

  const description = `## Professioni TI (legacy) a 0 match reali

Le seguenti pagine \`/lavoro-ticino-{ruolo}/\` non hanno **nessuna offerta reale** in questo deploy. Dal fix #5322/#5323 questa famiglia condivide il floor MIN_JOBS + bridge noindex (con grace window di ${PROFESSION_FLOOR_GRACE_DAYS}gg su annunci scaduti) della famiglia per-cantone (\`professionJobsFloor.ts\`) — un 0-match non è più automaticamente una pagina indicizzata thin come i sector-hub (#4824).

${indexedViaGrace.length > 0 ? `**Restano indicizzate via grace window** (0 offerte live ma abbastanza annunci scaduti di recente da restare sopra soglia) — nessun rischio thin-content immediato, ma il gap di offerte live va investigato:

${indexedViaGrace.map((id) => `- \`/lavoro-ticino-${id}/\``).join('\n')}
` : ''}${bridgedNoindex.length > 0 ? `**Già bridged a noindex,follow** (sotto soglia anche con la grace window) — nessun rischio thin-content, ma il gap di dati sottostante resta da tracciare per priorità crawler-onboarding:

${bridgedNoindex.map((id) => `- \`/lavoro-ticino-${id}/\``).join('\n')}
` : ''}
**Causa evidence-based per ogni zero** (stesso matcher usato dalle pagine TI):

${zeroCauseLines}

Il monitor non dispone di un inventario indipendente di titoli TI pertinenti ma non riconosciuti; senza tale prova non dichiara \`matcher-gap\` e conserva \`unknown\`.

**Run:** ${runUrl()}

${deltaSection}
${buildScheda({
  causa: [
    `${crawlerGap.length} zero/i hanno match dello stesso matcher fuori TI; ${matcherGap.length} hanno`,
    `titoli TI pertinenti non riconosciuti con prova indipendente; ${unknown.length} restano unknown`,
    'perché il corpus non offre evidenza sufficiente per attribuire la causa.',
  ],
  fix: [
    'Per crawler-gap verificare la copertura locale; per matcher-gap serve una prova indipendente',
    'dei titoli TI pertinenti; unknown non autorizza modifiche a crawler o regex.',
    '| **REPO**: sito; non preassegnata qui.',
  ],
  metrica: `prima=0/${zeroIds.length} zeri TI legacy classificati atteso=${zeroIds.length}/${zeroIds.length} classificati`,
  comando: 'node --import tsx/esm scripts/monitor-sector-coverage.mjs --dry-run',
  note: [
    'Il comando rivaluta anche la grace window e stampa il verdetto senza scrivere l\'artefatto',
    'e senza coniare issue: la scheda si chiude quando non restano ruoli TI a 0 match.',
  ],
  osservatore: [
    '`.github/workflows/post-deploy-publish.yml`, che rivaluta il corpus dopo ogni deploy e',
    'apre/aggiorna la issue quando il gap ricompare. Non esiste un closer automatico: il comando',
    'qui sopra è il criterio con cui chiuderla.',
  ],
  fallimento: '`TI profession coverage (legacy): ruoli a 0 match reali`',
})}

${serializeStateMarker(TI_LEGACY_STATE_MARKER, state)}`;

  createIssue({
    title: TI_LEGACY_ISSUE_TITLE,
    description,
    labels: ['bug', 'funnel-seo'],
  });
}

async function checkAllCantonProfessions(stagingRoot) {
  const { aggregateProfessionJobs, aggregateProfessionJobsByCanton } = await import(
    path.join(REPO_ROOT, 'build-plugins/professionJobsAggregate.ts')
  );
  const { ALL_CANTON_PROFESSION_IDS } = await import(
    path.join(REPO_ROOT, 'build-plugins/professionLandingsData.ts')
  );
  const { PROFESSION_CANTON_KEYS } = await import(
    path.join(REPO_ROOT, 'build-plugins/professionCantonData.ts')
  );
  const { getCantonDisplayName } = await import(
    path.join(REPO_ROOT, 'build-plugins/shared/cantonDisplay.ts')
  );

  const byCanton = aggregateProfessionJobsByCanton(stagingRoot);
  // TI runs its own page family (checkTiLegacyProfessions above) with its
  // own floor rules, but still counts toward the *national* zero check
  // below — a profession genuinely absent everywhere must include TI too.
  const tiSnapshots = aggregateProfessionJobs(stagingRoot);

  const nationalZero = [];
  const belowFloorByProfession = new Map();

  for (const id of ALL_CANTON_PROFESSION_IDS) {
    // tiSnapshots only covers the 24 legacy PROFESSION_IDS — for the 5
    // CANTON_ONLY_PROFESSION_IDS (#3657) tiSnapshots[id] is always
    // undefined even when TI has real matches. byCanton['TI'][id] (from
    // aggregateProfessionJobsByCanton, which groups ALL cantons incl. TI)
    // always has the real count, so fall back to it rather than silently
    // dropping TI's contribution to the national total.
    let nationalTotal = tiSnapshots[id]?.liveCount ?? byCanton['TI']?.[id]?.liveCount ?? 0;
    const belowFloor = [];
    for (const cantonKey of PROFESSION_CANTON_KEYS) {
      const liveCount = byCanton[cantonKey]?.[id]?.liveCount ?? 0;
      nationalTotal += liveCount;
      if (liveCount < MIN_JOBS) belowFloor.push({ cantonKey, liveCount });
    }
    if (nationalTotal === 0) nationalZero.push(id);
    else if (belowFloor.length > 0) belowFloorByProfession.set(id, belowFloor);
  }

  if (nationalZero.length === 0 && belowFloorByProfession.size === 0) {
    log('✅', 'Every profession has >=1 real match nationally, at/above floor in every canton.');
    return;
  }

  log(
    '⚠️',
    `${nationalZero.length} profession(s) with 0 national matches; ${belowFloorByProfession.size} profession(s) below floor in >=1 canton.`,
  );

  const nonTiCantonCount = PROFESSION_CANTON_KEYS.length;

  // L'artefatto COMPLETO va scritto sempre, anche quando non commentiamo: e' la
  // sola forma non troncata del gap set (il commento ne mostra al massimo 15).
  writeGapArtifact(
    buildGapArtifact({
      nationalZero,
      belowFloorByProfession,
      minJobs: MIN_JOBS,
      cantonCount: nonTiCantonCount,
    }),
  );

  // Delta vs la rilevazione precedente: se nulla e' cambiato non commentiamo.
  const state = buildGapState({ nationalZero, belowFloorByProfession });
  const previous = readPreviousGapState();
  const delta = diffGapState(previous, state);
  if (previous && !delta.changed) {
    log('🔁', `Gap set invariato rispetto alla rilevazione precedente (${state.pairs.length} coppie, ${state.nationalZero.length} a zero nazionale) — nessun commento su #5323.`);
    return;
  }

  const pairLabel = (pair) => {
    const [id, cantonKey] = String(pair).split(':');
    return `\`${id}\` — ${getCantonDisplayName(cantonKey, 'it')}`;
  };

  const deltaSection = previous
    ? renderDeltaSection(delta, {
        minJobs: MIN_JOBS,
        totalPairs: state.pairs.length,
        totalZero: state.nationalZero.length,
        pairLabel,
      })
    : `### Rilevazione iniziale

${nationalZero.length} professioni a zero nazionale, ${state.pairs.length} coppie professione×cantone sotto soglia (${MIN_JOBS}). I giri successivi commenteranno **solo il delta**.
${nationalZero.length > 0 ? `
Nessun crawler copre affatto questi ruoli, in nessun cantone — priorità massima per onboarding:

${nationalZero.map((id) => `- \`${id}\``).join('\n')}
` : ''}`;

  const description = `## Copertura professioni per cantone: gap sistemici rilevati

Generalizzazione di #4824 a tutti i cantoni (non solo Ticino). Le pagine \`/lavoro-{cantone}-{ruolo}/\` restano sicure (soglia MIN_JOBS=${MIN_JOBS} + bridge noindex sotto soglia, \`professionCantonLandings.ts\`) — nessun rischio thin-content. Il tracker corrente è #5323; uno zero locale, da solo, non prova se la causa sia fonte, matching o domanda.

${deltaSection}
Elenco **completo** (non troncato) e ordinabile: artefatto \`data/profession-canton-coverage-gaps.json\` prodotto da questo stesso run.

**Run:** ${runUrl()}

${serializeGapState(state)}

${buildScheda({
  causa: [
    `(ipotesi, da confermare.) ${nationalZero.length} professione/i è/sono a zero nazionale o`,
    `${state.pairs.length} coppie professione×cantone sono sotto il floor ${MIN_JOBS}. Il gap set`,
    'mostra dove manca la copertura, non se la causa è un crawler oppure una normalizzazione.',
  ],
  fix: [
    'Dipende dalla professione e dal cantone confermati: onboarding crawler o correzione della',
    'normalizzazione dei titoli. | **REPO**: sito; non preassegnata qui.',
  ],
  metrica: `prima=${nationalZero.length} zero nazionali + ${state.pairs.length} coppie sotto floor atteso=nessun gap di copertura aperto`,
  comando: 'node --import tsx/esm scripts/monitor-sector-coverage.mjs --dry-run',
  note: [
    'Il comando ricalcola il gap set e stampa il delta senza scrivere l\'artefatto e senza',
    'coniare issue: la scheda si chiude quando non restano gap da tracciare.',
  ],
  osservatore: [
    '`.github/workflows/post-deploy-publish.yml`, che ricalcola il gap set dopo ogni deploy e',
    'aggiorna la issue canonica solo quando il delta cambia. Non esiste un closer automatico:',
    'il comando qui sopra è il criterio con cui chiuderla.',
  ],
  fallimento: '`Copertura professioni per cantone: gap sistemici rilevati`',
})}`;

  createIssue({
    title: 'Copertura professioni per cantone: gap sistemici rilevati',
    description,
    labels: ['bug', 'funnel-seo'],
  });
}

async function main() {
  if (!fs.existsSync(JOBS_PATH)) {
    log('⚠️', `${JOBS_PATH} not present — skipping sector coverage check`);
    return;
  }

  const cantonSlugFile = JSON.parse(
    fs.readFileSync(path.join(REPO_ROOT, 'data/canton-url-slugs.json'), 'utf8'),
  );
  const municipalitiesFile = JSON.parse(
    fs.readFileSync(path.join(REPO_ROOT, 'data/canton-municipalities.json'), 'utf8'),
  );
  const { createCantonResolvers } = await import(
    path.join(REPO_ROOT, 'build-plugins/shared/cantonResolvers.mjs')
  );
  const { resolveJobCanton } = createCantonResolvers({ cantonSlugFile, municipalitiesFile });

  const jobs = readJsonFile(JOBS_PATH);

  // Symlink (not copy) — instant, no 300MB+ duplicate read/write of the
  // jobs corpus just to satisfy the aggregators' hardcoded data/ path.
  const stagingRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sector-coverage-'));
  fs.mkdirSync(path.join(stagingRoot, 'data'), { recursive: true });
  fs.symlinkSync(JOBS_PATH, path.join(stagingRoot, 'data', 'jobs.json'));
  // aggregateRecentlyExpiredProfessionCounts (used by checkTiLegacyProfessions
  // to mirror the real emitter's grace window) reads <rootDir>/data/expired-jobs.json.
  // Missing entirely is a valid state (fails open, see professionJobsFloor.ts) —
  // only symlink when the published copy actually exists.
  if (fs.existsSync(EXPIRED_JOBS_PATH)) {
    fs.symlinkSync(EXPIRED_JOBS_PATH, path.join(stagingRoot, 'data', 'expired-jobs.json'));
  }

  await checkTiSectorHubs({ resolveJobCanton, jobs });
  await checkTiLegacyProfessions(stagingRoot);
  await checkAllCantonProfessions(stagingRoot);
}

// Esegui SOLO come entry point: il modulo esporta le funzioni pure di stato/delta
// (buildGapState, parseGapState, diffGapState, buildGapArtifact) e i test le
// importano — senza questa guardia l'import farebbe partire il check post-deploy.
// Stesso pattern di scripts/lib/classify-issue.mjs.
if (process.argv[1] && (() => { try { return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href; } catch { return false; } })()) {
  main().catch((err) => {
    console.error('[monitor-sector-coverage] unexpected error (non-blocking):', err);
  });
}
