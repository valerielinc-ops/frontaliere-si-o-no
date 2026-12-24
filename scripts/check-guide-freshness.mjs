#!/usr/bin/env node
/**
 * Controllo giornaliero: una guida aggiornata deve essere servita aggiornata
 * entro un'ora (piano SEO 2026-12-23, voce 0.1).
 *
 * Per ogni guida scarica l'indirizzo pulito (la copia che riceve il lettore) e
 * lo stesso indirizzo con un parametro casuale (la cache della zona non si
 * applica alle richieste con query: risponde l'origine). La guida è in ritardo
 * quando la copia servita è di una pubblicazione precedente, il contenuto è
 * diverso e l'origine pubblica quello nuovo da più di un'ora.
 *
 * Limite: la cache Cloudflare è per datacenter, quindi un runner vede le copie
 * di un solo datacenter. Un esito pulito non prova che lo siano tutti; il
 * datacenter osservato è scritto nel rapporto.
 *
 *   node scripts/check-guide-freshness.mjs [--body-out=<file.md>]
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

const SITE = 'https://frontaliereticino.ch';
const USER_AGENT = 'Mozilla/5.0 (compatible; FrontaliereLinkCheck/1.0)';
export const MAX_DELAY_MS = 60 * 60 * 1000;
/**
 * La stessa pubblicazione ha `last-modified` diversi di qualche decina di
 * secondi secondo il server di origine che risponde: sotto questo scarto non è
 * una copia precedente.
 */
const SAME_PUBLICATION_MS = 5 * 60 * 1000;
/** Sotto questa soglia il controllo non ha misurato abbastanza e fallisce. */
export const MIN_MEASURED = 15;

export const GUIDE_PATHS = [
  '/tasse-e-pensione/',
  '/tasse-e-pensione/aliquote-imposta-alla-fonte-ticino-2026/',
  '/guida-frontaliere/imposta-alla-fonte-ticino-tabelle-a-b-c-h/',
  '/guida-frontaliere/nuovo-vs-vecchio-frontaliere-differenze-fiscali/',
  '/guida-frontaliere/tassa-salute-frontalieri/',
  '/guida-frontaliere/mappa-confine/',
  '/guida-frontaliere/mappa-live-valichi/',
  '/vita-in-ticino/vacanze-scolastiche-ticino-2026/',
  '/vita-in-ticino/vacanze-scolastiche-ticino-2027/',
  '/vita-in-ticino/outlet-svizzera-fox-town-mendrisio/',
  '/vivere-in-ticino/comuni-di-frontiera/',
  '/compara-servizi/confronta-operatori-mobili/',
  '/giorni-festivi-ticino/',
  '/aste-targhe-svizzera/',
  '/calcola-stipendio/',
  '/stipendi-ticino/',
  '/salario-minimo/',
  '/dialetto-ticinese/',
  '/lavoro-infermieri-svizzera/',
  '/concorsi-pubblici-lugano/',
];

export function classifyGuide({ served, origin, nowMs }) {
  if (served.status !== 200 || origin.status !== 200) {
    return { verdict: 'unmeasured', reason: `HTTP ${served.status} servita, ${origin.status} origine` };
  }
  if (!Number.isFinite(served.lastModified) || !Number.isFinite(origin.lastModified)) {
    return { verdict: 'unmeasured', reason: 'last-modified assente' };
  }
  const gapMs = origin.lastModified - served.lastModified;
  if (gapMs <= SAME_PUBLICATION_MS || served.hash === origin.hash) {
    return { verdict: 'fresh' };
  }
  if (nowMs - origin.lastModified <= MAX_DELAY_MS) return { verdict: 'fresh' };
  return { verdict: 'stale', behindHours: gapMs / 3_600_000 };
}

/** Toglie ciò che Cloudflare inietta di diverso a ogni risposta (ray id, email offuscate). */
export function stableBody(html) {
  return html
    .replace(/<script>(?:(?!<\/script>)[\s\S])*?__CF\$cv\$params[\s\S]*?<\/script>/g, '')
    .replace(/(data-cfemail="|\/cdn-cgi\/l\/email-protection#)[0-9a-f]+/g, '$1');
}

async function fetchPage(url, fetchImpl) {
  try {
    const res = await fetchImpl(url, {
      headers: { 'user-agent': USER_AGENT },
      signal: AbortSignal.timeout(12_000),
    });
    const body = await res.text();
    return {
      status: res.status,
      lastModified: Date.parse(res.headers.get('last-modified') ?? ''),
      hash: createHash('sha256').update(stableBody(body)).digest('hex'),
      cacheStatus: res.headers.get('cf-cache-status') ?? '-',
      age: res.headers.get('age') ?? '-',
      colo: res.headers.get('cf-ray')?.split('-')[1] ?? '-',
    };
  } catch (error) {
    return { status: `errore (${error.name})`, lastModified: NaN, hash: '', cacheStatus: '-', age: '-', colo: '-' };
  }
}

export async function checkGuides({
  paths = GUIDE_PATHS,
  fetchImpl = fetch,
  now = Date.now,
  pauseMs = 600,
} = {}) {
  const pause = () => new Promise((resolve) => setTimeout(resolve, pauseMs));
  const results = [];
  for (const path of paths) {
    const served = await fetchPage(`${SITE}${path}`, fetchImpl);
    await pause();
    const origin = await fetchPage(`${SITE}${path}?v=${now()}`, fetchImpl);
    await pause();
    results.push({ path, served, origin, ...classifyGuide({ served, origin, nowMs: now() }) });
  }
  return results;
}

const iso = (ms) => (Number.isFinite(ms) ? new Date(ms).toISOString().slice(0, 16) : '-');

export function formatReport(results) {
  const stale = results.filter((r) => r.verdict === 'stale');
  const lines = [
    `Guide servite con oltre un'ora di ritardo: ${stale.length} su ${results.length}.`,
    '',
    '| Guida | Ritardo (ore) | Copia servita (UTC) | Origine (UTC) | cf-cache-status | age | colo |',
    '|---|--:|---|---|---|--:|---|',
    ...stale.map(
      (r) =>
        `| ${r.path} | ${r.behindHours.toFixed(1)} | ${iso(r.served.lastModified)} | ${iso(r.origin.lastModified)} | ${r.served.cacheStatus} | ${r.served.age} | ${r.served.colo} |`,
    ),
  ];
  const unmeasured = results.filter((r) => r.verdict === 'unmeasured');
  if (unmeasured.length) {
    lines.push('', 'Non misurate:', ...unmeasured.map((r) => `- ${r.path}: ${r.reason}`));
  }
  lines.push(
    '',
    'Dove guardare: le regole `it-apex-html-*` in `scripts/cf-locale-failover-setup.mjs` (finestra `stale-while-revalidate`) e la copia di riserva in `infra/cloudflare-worker/locale-router.js`.',
    'Riproduci: `node scripts/check-guide-freshness.mjs`.',
  );
  return lines.join('\n');
}

async function main() {
  const bodyOut = process.argv.find((a) => a.startsWith('--body-out='))?.slice('--body-out='.length);
  const results = await checkGuides();
  for (const r of results) {
    console.log(`${r.verdict.padEnd(10)} ${r.served.cacheStatus.padEnd(8)} age=${r.served.age} ${r.path}`);
  }
  const report = formatReport(results);
  console.log(`\n${report}`);
  if (bodyOut) fs.writeFileSync(bodyOut, `${report}\n`);

  const stale = results.some((r) => r.verdict === 'stale');
  if (process.env.GITHUB_OUTPUT) {
    fs.appendFileSync(process.env.GITHUB_OUTPUT, `status=${stale ? 'alarm' : 'ok'}\n`);
  }
  const measured = results.filter((r) => r.verdict !== 'unmeasured').length;
  // Un ritardo trovato va segnalato anche se il resto non è misurabile.
  if (!stale && measured < MIN_MEASURED) {
    console.error(`Solo ${measured} guide misurabili su ${results.length} (minimo ${MIN_MEASURED}).`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
