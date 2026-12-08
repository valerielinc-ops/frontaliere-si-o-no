import { createHash } from 'node:crypto';

export const CRAWLER_GENERATION_RELAY_GRANT_COLLECTION = 'crawlerGenerationRelayGrants';
export const CRAWLER_GENERATION_RELAY_GRANT_TTL_MS = 6 * 60 * 60 * 1_000;
export const CRAWLER_GENERATION_RELAY_GRANT_SCHEMA_VERSION = 1;

const CORPUS_REPOSITORY = 'consolatoliechtenstein-art/frontaliere-articles';
const SITE_REPOSITORY = 'valerielinc-ops/frontaliere-si-o-no';
const SHADOW_REF_RE = /^refs\/heads\/crawler-generation-shadow-([1-9][0-9]*)-([1-9][0-9]*)$/u;
const WORKFLOW_FILE_RE = /^crawler-group-(0[1-9]|1[0-9]|2[0-5])\.yml$/u;
const COMMIT_RE = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u;

function positiveIdentifier(value) {
  if (typeof value !== 'string' || !/^[1-9][0-9]{0,23}$/u.test(value)) return null;
  return value;
}

function positiveAttempt(value) {
  const text = typeof value === 'number' && Number.isSafeInteger(value)
    ? String(value)
    : typeof value === 'string' ? value : '';
  if (!/^[1-9][0-9]{0,5}$/u.test(text)) return null;
  const attempt = Number(text);
  return Number.isSafeInteger(attempt) ? attempt : null;
}

function timestampMs(value) {
  if (value instanceof Date) return value.getTime();
  if (typeof value?.toMillis === 'function') return value.toMillis();
  if (typeof value === 'number') return value;
  return NaN;
}

export function crawlerGenerationRelayGrantId({ repository, runId, runAttempt }) {
  if (typeof repository !== 'string' || !repository
      || positiveIdentifier(String(runId)) === null
      || positiveAttempt(runAttempt) === null) {
    throw new TypeError('Invalid crawler generation relay grant identity');
  }
  return createHash('sha256')
    .update(`${repository}\0${runId}\0${runAttempt}`)
    .digest('hex');
}

/** Return the exact, signed GitHub Actions identity that a shadow grant may admit. */
export function parseCrawlerGenerationRelayClaims(claims) {
  const repository = claims?.repository;
  const ref = claims?.ref;
  const sha = claims?.sha;
  const event = claims?.event_name;
  const runId = positiveIdentifier(typeof claims?.run_id === 'number' ? String(claims.run_id) : claims?.run_id);
  const runAttempt = positiveAttempt(claims?.run_attempt);
  const shadowMatch = typeof ref === 'string' ? SHADOW_REF_RE.exec(ref) : null;
  const workflowRef = typeof claims?.workflow_ref === 'string' ? claims.workflow_ref : null;
  const workflow = typeof claims?.workflow === 'string' ? claims.workflow : null;

  if (repository !== CORPUS_REPOSITORY || event !== 'workflow_dispatch'
      || !shadowMatch || !COMMIT_RE.test(sha ?? '') || !runId || !runAttempt) return null;

  const groupMatch = workflowRef?.match(
    /^consolatoliechtenstein-art\/frontaliere-articles\/(\.github\/workflows\/crawler-group-(0[1-9]|1[0-9]|2[0-5])\.yml)@(.+)$/u,
  );
  if (!groupMatch || groupMatch[3] !== ref) return null;
  const [, workflowPath, group] = groupMatch;
  const workflowFile = workflowPath.slice('.github/workflows/'.length);
  if (!WORKFLOW_FILE_RE.test(workflowFile)
      || workflow !== `Crawler Group ${group} (sparse cross-repo execution)`) return null;

  return {
    schemaVersion: CRAWLER_GENERATION_RELAY_GRANT_SCHEMA_VERSION,
    repository,
    workflow,
    workflowFile,
    workflowRef,
    event,
    ref,
    sha,
    runId,
    runAttempt,
    group,
    siteRepository: SITE_REPOSITORY,
  };
}

/** Build the immutable record from a workflow run already verified by GitHub's API. */
export function createCrawlerGenerationRelayGrant({
  repository = CORPUS_REPOSITORY,
  workflow,
  workflowFile,
  event = 'workflow_dispatch',
  ref,
  sha,
  runId,
  runAttempt,
  group,
  now = Date.now(),
} = {}) {
  const shadowMatch = typeof ref === 'string' ? SHADOW_REF_RE.exec(ref) : null;
  const normalizedRunId = positiveIdentifier(String(runId ?? ''));
  const normalizedAttempt = positiveAttempt(runAttempt);
  const normalizedFile = typeof workflowFile === 'string' ? workflowFile : '';
  const expectedWorkflow = `Crawler Group ${group} (sparse cross-repo execution)`;
  if (repository !== CORPUS_REPOSITORY || event !== 'workflow_dispatch'
      || !shadowMatch || !COMMIT_RE.test(sha ?? '')
      || !normalizedRunId || !normalizedAttempt
      || !WORKFLOW_FILE_RE.test(normalizedFile)
      || normalizedFile !== `crawler-group-${group}.yml`
      || workflow !== expectedWorkflow
      || !Number.isFinite(now)) {
    throw new TypeError('Invalid verified crawler generation relay grant');
  }

  const workflowRef = `${repository}/.github/workflows/${normalizedFile}@${ref}`;
  return {
    schemaVersion: CRAWLER_GENERATION_RELAY_GRANT_SCHEMA_VERSION,
    repository,
    workflow,
    workflowFile: normalizedFile,
    workflowRef,
    event,
    ref,
    sha,
    runId: normalizedRunId,
    runAttempt: normalizedAttempt,
    group,
    generationToken: `${shadowMatch[1]}-${shadowMatch[2]}`,
    siteRepository: SITE_REPOSITORY,
    createdAt: new Date(now),
    expiresAt: new Date(now + CRAWLER_GENERATION_RELAY_GRANT_TTL_MS),
  };
}

/** Match every OIDC field to an immutable grant and enforce its bounded lifetime. */
export function isCrawlerGenerationRelayGrantValid(claims, grant, { now = Date.now() } = {}) {
  const candidate = parseCrawlerGenerationRelayClaims(claims);
  if (!candidate || !grant || !Number.isFinite(now)) return false;

  const createdAtMs = timestampMs(grant.createdAt);
  const expiresAtMs = timestampMs(grant.expiresAt);
  return grant.schemaVersion === CRAWLER_GENERATION_RELAY_GRANT_SCHEMA_VERSION
    && grant.repository === candidate.repository
    && grant.workflow === candidate.workflow
    && grant.workflowFile === candidate.workflowFile
    && grant.workflowRef === candidate.workflowRef
    && grant.event === candidate.event
    && grant.ref === candidate.ref
    && grant.sha === candidate.sha
    && grant.runId === candidate.runId
    && grant.runAttempt === candidate.runAttempt
    && grant.group === candidate.group
    && grant.siteRepository === candidate.siteRepository
    && Number.isFinite(createdAtMs)
    && createdAtMs <= now + 60_000
    && Number.isFinite(expiresAtMs)
    && expiresAtMs > now
    && expiresAtMs <= createdAtMs + CRAWLER_GENERATION_RELAY_GRANT_TTL_MS + 60_000;
}
