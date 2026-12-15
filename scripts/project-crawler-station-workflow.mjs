#!/usr/bin/env node
import { readFileSync, realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import YAML from 'yaml';
import { CRAWLER_STATION_REPOSITORY_ID } from './check-crawler-generation-token.mjs';

const stationGate = 'crawler_station_admission';
const custodyId = 'crawler_station_terminal_custody';
const preflight = 'node scripts/check-crawler-generation-token.mjs';
const gatePassed = "steps.crawler_station_admission.outcome == 'success'";
const groupPattern = /^(?:0[1-9]|1[0-9]|2[0-5])$/;

function afterAdmission(condition) {
  if (condition === undefined) return `success() && ${gatePassed}`;
  if (typeof condition !== 'string' || !condition.trim()) throw new Error('Invalid crawler workflow condition');
  const expression = condition.trim();
  const body = expression.startsWith('${{') && expression.endsWith('}}')
    ? expression.slice(3, -2).trim()
    : expression;
  if (!body || body.includes('${{')) throw new Error('Invalid crawler workflow expression');
  return `(${body}) && ${gatePassed}`;
}

/** Project one already admitted source workflow without changing its legacy source. */
export function projectCrawlerStationWorkflow(source, group) {
  if (!groupPattern.test(group)) throw new Error('Invalid station crawler group');
  const workflow = YAML.parse(source);
  const entries = Object.entries(workflow?.jobs ?? {});
  const [jobId, job] = entries[0] ?? [];
  if (entries.length !== 1 || jobId !== `crawler_group_${group}` || !Array.isArray(job.steps)) {
    throw new Error('Station crawler job does not match the admitted group');
  }
  const guards = job.steps.filter((step) => step.run === preflight);
  const guard = guards[0];
  const position = job.steps.indexOf(guard);
  const setup = job.steps.findIndex((step) => step.id === 'crawler_group_setup');
  const firstCrawler = job.steps.findIndex((step) => /^crawler-launch-/.test(step.id ?? ''));
  if (guards.length !== 1 || guard.id || guard.if || guard['continue-on-error']
    || position >= setup || firstCrawler <= setup || job.steps.some((step) => [stationGate, custodyId].includes(step.id))) {
    throw new Error('Station crawler workflow cannot be guarded at the expected entrypoint');
  }
  const terminals = job.steps.filter((step) => step.id === 'crawler-generation-finalizer');
  const terminal = job.steps.indexOf(terminals[0]);
  const ledgers = job.steps.filter((step) => step.name === 'Persist crawler generation ledger');
  const artifactName = `crawler-group-${group}-terminal-\${{ github.run_id }}`;
  const uploads = job.steps.filter((step) => step.with?.name === artifactName);
  if (terminals.length !== 1 || ledgers.length !== 1 || terminal <= firstCrawler
    || job.steps.indexOf(ledgers[0]) <= terminal || uploads.length !== 1 || job.steps.indexOf(uploads[0]) <= terminal
    || !/^actions\/upload-artifact@/.test(uploads[0].uses ?? '') || uploads[0].with.overwrite !== true) {
    throw new Error('Station terminal artifact shape does not match the source contract');
  }

  const bootstrap = [];
  const deferred = [];
  // Before a trustworthy checkout, report errors only in the native job log.
  // The stock checkout-failure step writes GitHub issues with github.token.
  for (const step of job.steps.slice(0, position)) {
    if (step.name === 'Report exhausted site checkout') continue;
    if (step.name === 'Cleanup stale crawler generation state' && group === '23') {
      deferred.push(step);
      continue;
    }
    const checkout = /^actions\/checkout@/.test(step.uses ?? '')
      && step.with?.repository === 'valerielinc-ops/frontaliere-si-o-no'
      && step.with?.['persist-credentials'] === false;
    const local = ['Configure shared Workday egress state', 'Backoff 30s before checkout retry'].includes(step.name)
      || ['site_checkout_retry_prepare', 'checkout', 'checkout_abort'].includes(step.id);
    if (!checkout && !local) throw new Error('Unexpected crawler step before station admission');
    bootstrap.push(step);
  }
  job.steps = [...bootstrap, guard, ...deferred, ...job.steps.slice(position + 1)];

  guard.id = stationGate;
  guard.run = `${preflight} --station-group ${group}`;
  guard.env = {
    ...guard.env,
    // Forgejo omits github.repository_id. The broker must verify this scope against its native run row.
    CRAWLER_STATION_REPOSITORY_ID,
    CRAWLER_STATION_WORKFLOW_REF: '${{ github.workflow_ref }}',
  };
  // Keep the source conditions. In particular an admitted group can finish,
  // record and publish its failure diagnostics, while a denied job cannot.
  for (const step of job.steps.slice(bootstrap.length + 1)) step.if = afterAdmission(step.if);
  const finalizer = job.steps.find((step) => step.id === 'crawler-generation-finalizer');
  job.steps.splice(job.steps.indexOf(finalizer) + 1, 0, {
    name: 'Seal first crawler attempt terminal manifest in the station broker',
    id: custodyId,
    if: afterAdmission("always() && steps.crawler-generation-finalizer.outcome == 'success'"),
    env: guard.env,
    run: `${preflight} --station-terminal ${group}`,
  });
  for (const step of [uploads[0], ledgers[0]]) step.if += ` && steps.${custodyId}.outcome == 'success'`;
  uploads[0].with.name = artifactName + '-attempt-${{ github.run_attempt }}';
  uploads[0].with.overwrite = false;
  return YAML.stringify(workflow, { lineWidth: 0 });
}

if ((() => { try { return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href; } catch { return false; } })()) {
  const [group, file, ...extra] = process.argv.slice(2);
  if (!file || extra.length) throw new Error('Usage: project-crawler-station-workflow.mjs GROUP SOURCE.yml');
  process.stdout.write(projectCrawlerStationWorkflow(readFileSync(file, 'utf8'), group));
}
