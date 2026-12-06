#!/usr/bin/env node
import { realpathSync } from 'node:fs';
/**
 * Sweep open GitHub secret-scanning alerts for every repository owned by one
 * GitHub account. The script prints repository/alert metadata only — never the
 * detected value or a location that could contain it.
 *
 * Usage:
 *   SECRET_SCAN_OWNER=valerielinc-ops SECRET_SCAN_TOKEN=... \
 *     node scripts/ci/monitor-secret-alerts.mjs
 *
 * With SECRET_SCAN_DIAG_FILE set, the findings that make the sweep fail are
 * also appended to that file, so the failure issue names the alert (repository,
 * number, type) instead of only the step that turned red.
 */

import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

const DEFAULT_API_URL = 'https://api.github.com';
const API_VERSION = '2022-11-28';

export function parseRepositoryAllowlist(value = '') {
  return new Set(
    String(value)
      .split(',')
      .map((repository) => repository.trim())
      .filter(Boolean),
  );
}

function createClient({ token, apiUrl = DEFAULT_API_URL, fetchImpl = fetch }) {
  if (!token) throw new Error('SECRET_SCAN_TOKEN/GH_TOKEN mancante');

  return {
    async get(path) {
      const response = await fetchImpl(new URL(path, apiUrl), {
        headers: {
          Accept: 'application/vnd.github+json',
          Authorization: `Bearer ${token}`,
          'X-GitHub-Api-Version': API_VERSION,
        },
      });
      if (!response.ok) {
        const error = new Error(`GitHub API ${response.status} su ${path}`);
        error.status = response.status;
        // GitHub's own message ("Secret scanning is disabled on this repository.")
        // is what tells a repo setting apart from a token that cannot see the repo.
        try {
          const body = await response.json();
          if (typeof body?.message === 'string') error.apiMessage = body.message.slice(0, 200);
        } catch {
          // no JSON body: the status alone has to do
        }
        throw error;
      }
      return response.json();
    },
  };
}

/** GitHub answers 404 "Secret scanning is disabled on this repository." when the repo setting is off. */
export function isSecretScanningDisabledMessage(message) {
  return /secret scanning is disabled/iu.test(String(message || ''));
}

/**
 * The one command that fixes a disabled repo. Only an admin of the repository
 * (its owner) can run it; the sweep token of a collaborator cannot.
 */
export function enableSecretScanningCommand(repository) {
  return `gh api -X PATCH repos/${repository}`
    + " -f 'security_and_analysis[secret_scanning][status]=enabled'"
    + " -f 'security_and_analysis[secret_scanning_push_protection][status]=enabled'";
}

export async function listOwnerRepos(client, owner) {
  const repos = [];
  for (let page = 1; page <= 100; page += 1) {
    const result = await client.get(
      `/user/repos?affiliation=owner&visibility=all&per_page=100&page=${page}&sort=full_name`,
    );
    if (!Array.isArray(result)) throw new Error(`GitHub API: elenco repo non valido per ${owner}`);
    for (const repo of result) {
      const repositoryOwner = repo?.owner?.login || String(repo?.full_name || '').split('/')[0];
      if (repositoryOwner === owner) repos.push(repo);
    }
    if (result.length < 100) return repos;
  }
  throw new Error(`GitHub API: oltre 100 pagine repo per ${owner}`);
}

async function listOpenAlerts(client, fullName) {
  const alerts = [];
  for (let page = 1; page <= 100; page += 1) {
    const result = await client.get(
      `/repos/${fullName}/secret-scanning/alerts?state=open&per_page=100&page=${page}`,
    );
    if (!Array.isArray(result)) throw new Error(`GitHub API: alert non valido per ${fullName}`);
    alerts.push(...result);
    if (result.length < 100) return alerts;
  }
  throw new Error(`GitHub API: oltre 100 pagine alert per ${fullName}`);
}

export async function sweepOwner({ owner, token, apiUrl, fetchImpl = fetch }) {
  if (!owner) throw new Error('SECRET_SCAN_OWNER mancante');
  const client = createClient({ token, apiUrl, fetchImpl });
  const identity = await client.get('/user');
  if (identity?.login !== owner) {
    throw new Error(`Token GitHub autenticato come ${identity?.login || 'sconosciuto'}, non come ${owner}`);
  }
  const repos = await listOwnerRepos(client, owner);
  const openAlerts = [];
  const unavailable = [];
  const disabled = [];

  for (const repo of repos) {
    const fullName = repo.full_name || `${owner}/${repo.name}`;
    try {
      const alerts = await listOpenAlerts(client, fullName);
      for (const alert of alerts) {
        openAlerts.push({
          repository: fullName,
          number: alert.number,
          type: alert.secret_type_display_name || alert.secret_type || 'unknown',
          createdAt: alert.created_at || null,
        });
      }
    } catch (error) {
      // 404 means secret scanning is disabled or unavailable for this repo. It
      // is reported explicitly so the sweep cannot silently claim full cover.
      if (error.status === 404) {
        unavailable.push(fullName);
        if (isSecretScanningDisabledMessage(error.apiMessage)) disabled.push(fullName);
        continue;
      }
      throw error;
    }
  }

  return { owner, repositories: repos.length, openAlerts, unavailable, disabled };
}

/**
 * The lines a failure issue needs to be actionable without opening the log.
 * Built from the already-normalized alert metadata only: the raw API alert
 * (which carries the detected value) never reaches this function.
 */
export function diagnosisLines({ owner, openAlerts, unexpectedUnavailable, disabled = [] }) {
  const lines = [];
  for (const alert of openAlerts) {
    lines.push(
      `[secret-alert-sweep] ${owner}: alert aperto ${alert.repository}#${alert.number} — ${alert.type}`
      + `${alert.createdAt ? ` (creato ${alert.createdAt})` : ''}`
      + ` — https://github.com/${alert.repository}/security/secret-scanning/${alert.number}`,
    );
  }
  for (const repository of unexpectedUnavailable) {
    if (disabled.includes(repository)) {
      lines.push(
        `[secret-alert-sweep] ${owner}: secret scanning DISATTIVATO su ${repository} (impostazione del repo, `
        + `solo l'admin/proprietario puo' abilitarla): ${enableSecretScanningCommand(repository)}`,
      );
    } else {
      lines.push(`[secret-alert-sweep] ${owner}: secret scanning non monitorabile su ${repository}`);
    }
  }
  return lines;
}

export async function runSweep({
  owner,
  token,
  apiUrl,
  fetchImpl = fetch,
  allowedUnavailable = process.env.SECRET_SCAN_ALLOWED_UNAVAILABLE,
  failOnUnavailable = process.env.SECRET_SCAN_FAIL_ON_UNAVAILABLE === 'true',
  diagFile = process.env.SECRET_SCAN_DIAG_FILE,
} = {}) {
  const result = await sweepOwner({
    owner: owner || process.env.SECRET_SCAN_OWNER,
    token: token || process.env.SECRET_SCAN_TOKEN || process.env.GH_TOKEN,
    apiUrl: apiUrl || process.env.GITHUB_API_URL || DEFAULT_API_URL,
    fetchImpl,
  });

  const observed = result.repositories - result.unavailable.length;
  const allowlist = parseRepositoryAllowlist(allowedUnavailable);
  const unexpectedUnavailable = result.unavailable.filter(
    (repository) => !allowlist.has(repository),
  );
  process.stdout.write(
    `[secret-alert-sweep] ${result.owner}: ${result.repositories} repo, `
    + `${observed} osservati, ${result.unavailable.length} non monitorabili, `
    + `${result.openAlerts.length} alert aperti.\n`,
  );
  for (const repository of result.unavailable) {
    const suffix = allowlist.has(repository) ? ' (gap noto e dichiarato)' : '';
    process.stderr.write(`[secret-alert-sweep] secret scanning non disponibile: ${repository}${suffix}\n`);
  }
  const disabledUnexpected = unexpectedUnavailable.filter((repository) => result.disabled.includes(repository));
  if (disabledUnexpected.length && failOnUnavailable) {
    // One annotation instead of N cryptic lines: names the setting, the repos and who can change it.
    process.stderr.write(
      `::error title=Secret scanning disattivato::${disabledUnexpected.length} repo di ${result.owner} hanno `
      + 'il secret scanning DISATTIVATO (404 "Secret scanning is disabled on this repository"). '
      + "E' un'impostazione del repo: la abilita solo l'admin/proprietario, non il token della sweep. "
      + `Per ciascuno: ${enableSecretScanningCommand('<owner>/<repo>')} - repo: ${disabledUnexpected.join(', ')}\n`,
    );
  }
  for (const alert of result.openAlerts) {
    process.stderr.write(
      `[secret-alert-sweep] ALERT ${alert.repository}#${alert.number} — ${alert.type}`
      + `${alert.createdAt ? ` (creato ${alert.createdAt})` : ''}\n`,
    );
  }

  if (diagFile) {
    const lines = diagnosisLines({
      owner: result.owner,
      openAlerts: result.openAlerts,
      unexpectedUnavailable: failOnUnavailable ? unexpectedUnavailable : [],
      disabled: result.disabled,
    });
    // Appended: the workflow sweeps one owner per step into the same file.
    if (lines.length) fs.appendFileSync(diagFile, `${lines.join('\n')}\n`);
  }

  if (result.openAlerts.length) {
    const error = new Error(`${result.openAlerts.length} alert secret-scanning aperti`);
    error.code = 'OPEN_SECRET_ALERTS';
    throw error;
  }
  if (unexpectedUnavailable.length && failOnUnavailable) {
    const error = new Error(
      `${unexpectedUnavailable.length} repo senza secret scanning monitorabile`
      + (disabledUnexpected.length ? ` (${disabledUnexpected.length} con secret scanning disattivato: azione del proprietario)` : ''),
    );
    error.code = 'UNMONITORED_REPOSITORIES';
    throw error;
  }
  return result;
}

if (process.argv[1] && (() => { try { return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href; } catch { return false; } })()) {
  runSweep().catch((error) => {
    process.stderr.write(`[secret-alert-sweep] fallimento: ${error.message}\n`);
    process.exitCode = error.code === 'OPEN_SECRET_ALERTS' || error.code === 'UNMONITORED_REPOSITORIES' ? 1 : 2;
  });
}
