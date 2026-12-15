#!/usr/bin/env node
import { pathToFileURL } from 'node:url';
import { lstatSync, realpathSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createConnection } from 'node:net';
/**
 * Preflight del token di generazione di un crawler-group, eseguito subito dopo
 * il checkout e prima di qualunque crawl.
 *
 * Il job riceve `CRAWLER_GENERATION_TOKEN` come
 * `inputs.generation_token || <run_id>-<run_attempt>`: senza input il token si
 * ricava dalle coordinate della run, con la stessa grammatica dell'orchestratore.
 * Un valore ESPLICITO fuori grammatica resta invece un errore (fail-closed, vedi
 * resolveCrawlerGenerationToken), perche' sostituirlo in silenzio scollegherebbe
 * la run dalla generazione che il chiamante voleva correlare.
 *
 * Prima di questo preflight l'errore emergeva solo al commit, dopo 30-60 minuti
 * di crawl: il 2026-09-27 cinque dispatch manuali con token
 * `backlog-100-20260927-group<NN>` hanno crawlato 27+14+29+27+27 membri e poi
 * marcato ciascuno exit 43 con `Missing CRAWLER_GENERATION_TOKEN`.
 * This module is a crawler-contract source input; changes trigger reattestation.
 *
 * Exit: 0 token valido (stampato), 1 token assente o malformato.
 */

import { isCrawlerGenerationToken, resolveCrawlerGenerationToken } from './lib/crawler-generation-token.mjs';

/**
 * @param {NodeJS.ProcessEnv} env
 * @returns {{ ok: true, token: string } | { ok: false, message: string }}
 */
export function checkCrawlerGenerationToken(env = process.env) {
  const token = resolveCrawlerGenerationToken(env);
  if (isCrawlerGenerationToken(token)) return { ok: true, token };
  const raw = env.CRAWLER_GENERATION_TOKEN;
  const shown = typeof raw === 'string' && raw.length > 0 ? JSON.stringify(raw) : '(vuoto)';
  return {
    ok: false,
    message: `CRAWLER_GENERATION_TOKEN ${shown} non rispetta la grammatica <run_id>-<run_attempt> `
      + '(es. 36326506734-1). Lascia vuoto `generation_token` in un dispatch manuale: il workflow '
      + 'ricava il token da github.run_id e github.run_attempt. Nessun crawler e\' stato avviato.',
  };
}

const STATION_DIRECTORY = '/run/frontaliere-crawler-station';
const STATION_SOCKET = STATION_DIRECTORY + '/admission.sock';
const STATION_REPOSITORY = 'labadmin/frontaliere-articles';
export const CRAWLER_STATION_REPOSITORY_ID = '13';
const sha = /^[0-9a-f]{40}$/;

/** The trusted broker corroborates each field against its approved slot and live provider row. */
export function stationCrawlerJobIdentity(env, group, siteCommit) {
  const generation = resolveCrawlerGenerationToken(env);
  const runId = env.GITHUB_RUN_ID;
  const ref = 'refs/heads/crawler-generation-shadow-' + generation;
  const workflow = `${STATION_REPOSITORY}/.forgejo/workflows/crawler-group-${group}.yml@${ref}`;
  if (!/^(?:0[1-9]|1[0-9]|2[0-5])$/.test(group) || !isCrawlerGenerationToken(generation)
    || env.GITHUB_REPOSITORY !== STATION_REPOSITORY || env.CRAWLER_STATION_REPOSITORY_ID !== CRAWLER_STATION_REPOSITORY_ID
    || !['workflow_dispatch', 'workflow_call'].includes(env.GITHUB_EVENT_NAME ?? '')
    || env.GITHUB_RUN_ATTEMPT !== '1' || typeof runId !== 'string' || !/^[1-9][0-9]{0,19}$/.test(runId)
    || env.GITHUB_REF !== ref || env.CRAWLER_STATION_WORKFLOW_REF !== workflow
    || !sha.test(siteCommit) || !sha.test(env.GITHUB_SHA ?? '')) {
    throw new Error('Unadmitted station crawler job identity');
  }
  return {
    version: 1, group, generation, repository: STATION_REPOSITORY, repositoryId: Number(CRAWLER_STATION_REPOSITORY_ID),
    runId, attempt: 1, event: env.GITHUB_EVENT_NAME, ref, workflow,
    siteCodeCommit: siteCommit, corpusCodeCommit: env.GITHUB_SHA,
  };
}

async function requestStationBroker(operation) {
  const directory = lstatSync(STATION_DIRECTORY);
  const endpoint = lstatSync(STATION_SOCKET);
  if (!directory.isDirectory() || directory.uid !== 0 || (directory.mode & 0o022)
      || !endpoint.isSocket() || endpoint.uid !== 0) throw new Error('Station admission broker identity changed');

  return new Promise((resolve, reject) => {
    const channel = createConnection(STATION_SOCKET);
    const timer = setTimeout(() => channel.destroy(new Error('Station broker deadline exceeded')), 5_000);
    const chunks = [];
    let size = 0;
    channel.once('connect', () => channel.end(JSON.stringify(operation) + '\n'));
    channel.on('data', (chunk) => {
      size += chunk.length;
      if (size > 2048) channel.destroy(new Error('Station admission response exceeds limit'));
      else chunks.push(chunk);
    });
    channel.once('error', reject);
    channel.once('close', (failed) => {
      clearTimeout(timer);
      if (failed) return;
      try {
        const response = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        const identity = operation.identity;
        if (!response?.identity || Object.keys(response.identity).length !== Object.keys(identity).length
          || !Object.entries(identity).every(([key, value]) => (
            Object.hasOwn(response.identity, key) && response.identity[key] === value
          ))) throw new Error('Station broker receipt identity changed');
        resolve(response);
      } catch {
        reject(new Error('Station admission was refused'));
      }
    });
  });
}

function readCheckedOutSiteCommit() {
  return execFileSync('git', ['rev-parse', '--verify', 'HEAD^{commit}'], {
    encoding: 'utf8', timeout: 5_000, maxBuffer: 256,
  }).trim();
}

async function requestStationJobAdmission(identity) {
  const response = await requestStationBroker({ operation: 'admit', identity });
  return response.admitted === true ? response.receiptId : null;
}

export async function requireStationCrawlerJobAdmission(env, group, {
  readSiteCommit = readCheckedOutSiteCommit,
  requestAdmission = requestStationJobAdmission,
} = {}) {
  const identity = stationCrawlerJobIdentity(env, group, readSiteCommit());
  const receipt = await requestAdmission(identity);
  if (typeof receipt !== 'string' || !/^sha256:[0-9a-f]{64}$/.test(receipt)) {
    throw new Error('Station admission receipt missing');
  }
  return receipt;
}

export async function sealStationCrawlerJobTerminal(env, group, {
  readSiteCommit = readCheckedOutSiteCommit,
  requestSeal = requestStationBroker,
  readTerminal,
} = {}) {
  const identity = stationCrawlerJobIdentity(env, group, readSiteCommit());
  const { readStationJobTerminal, stationTerminalSubmission } = await import('./lib/crawler-station-terminal-receipt.mjs');
  const terminal = (readTerminal ?? readStationJobTerminal)(env.RUNNER_TEMP, identity);
  const submission = stationTerminalSubmission(terminal, identity);
  const result = await requestSeal(submission);
  if (result?.stored !== true || result.bodySha256 !== submission.bodySha256) {
    throw new Error('Station terminal receipt was not durably stored');
  }
  return submission.bodySha256;
}

if ((() => { try { return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href; } catch { return false; } })()) {
  const result = checkCrawlerGenerationToken(process.env);
  const args = process.argv.slice(2);
  if (result.ok && args.length === 0) {
    console.log(`crawler generation token: ${result.token}`);
  } else if (result.ok && args.length === 2 && args[0] === '--station-group') {
    try {
      await requireStationCrawlerJobAdmission(process.env, args[1]);
      console.log(`crawler station generation admitted: ${result.token}`);
    } catch {
      console.error('::error title=Crawler station admission denied::The exact job did not obtain a durable admission.');
      process.exitCode = 1;
    }
  } else if (result.ok && args.length === 2 && args[0] === '--station-terminal') {
    try {
      await sealStationCrawlerJobTerminal(process.env, args[1]);
    } catch {
      console.error('::error title=Crawler station terminal custody failed::The exact manifest was not sealed.');
      process.exitCode = 1;
    }
  } else if (result.ok) {
    console.error('::error title=Invalid crawler preflight arguments::Expected no arguments or a station operation.');
    process.exitCode = 1;
  } else {
    console.log(`::error title=Invalid crawler generation token::${result.message}`);
    process.exitCode = 1;
  }
}
