/**
 * Dependency-free contract shared by the Cloud Function dispatcher and the
 * workflow-side observer. Keeping the table free of firebase-admin imports
 * lets the observer validate the same entries on a GitHub runner.
 */

const entries = [
  { id: 'site-triage-pending', repo: 'site', workflow: 'issue-triage.yml', everyMinutes: 10, condition: 'untriaged-issues' },
  { id: 'site-triage-sweep', repo: 'site', workflow: 'issue-triage.yml', everyMinutes: 240 },
  { id: 'site-closer', repo: 'site', workflow: 'close-recovered-failure-issues.yml', everyMinutes: 60 },
  { id: 'site-retry-automerge', repo: 'site', workflow: 'retry-native-automerge.yml', everyMinutes: 20 },
  {
    id: 'site-followup-drainer',
    repo: 'site',
    workflow: 'followup-drainer.yml',
    everyMinutes: 20,
    introducedAt: '2026-11-26T18:00:00Z',
  },
  // The stable id puts the last top-up before the Pacific quota reset
  // at 06:45 UTC in both seasons.
  {
    id: 'site-jobs-indexing-api-topup',
    repo: 'site',
    workflow: 'monitor-gsc-seo.yml',
    everyMinutes: 240,
    introducedAt: '2026-12-20T12:39:00Z',
    inputs: { mode: 'post-publish' },
  },
  { id: 'site-production-canary', repo: 'site', workflow: 'production-canary.yml', everyMinutes: 15 },
  // This entry joined an already-running clock. The observer uses the
  // introduction time for its first warm-up window; the dispatcher ignores
  // this observer-only field.
  {
    id: 'site-revenue-signal-monitor',
    repo: 'site',
    workflow: 'revenue-signal-monitor.yml',
    everyMinutes: 60,
    introducedAt: '2026-10-07T16:50:03Z',
  },
  // AdSense has no hourly dimension: each run stores the day's running total,
  // so the snapshots are only hourly if the run is. The native cron of an
  // hourly workflow fired every 4.5-5 hours in October 2026.
  {
    id: 'site-adsense-hourly-monitor',
    repo: 'site',
    workflow: 'adsense-hourly-monitor.yml',
    everyMinutes: 60,
    introducedAt: '2026-10-31T12:00:00Z',
  },
  // GitHub created about 3 of the 48 slots a day of this workflow's native
  // cron (39 scheduled runs in 12.3 days), so PR runs found no snapshot younger
  // than their 60-minute limit. One seed an hour, from the external clock; the
  // workflow keeps one native tick as a safety net and skips a duplicate.
  {
    id: 'site-test-assemble-snapshot',
    repo: 'site',
    workflow: 'hourly-test-assemble-snapshot.yml',
    everyMinutes: 60,
    introducedAt: '2026-11-28T00:00:00Z',
  },
  { id: 'site-event-description-rewrite', repo: 'site', workflow: 'event-description-rewrite.yml', everyMinutes: 60 },
  // Verify the published candidate projection, not just the source JSON. A
  // stale source is re-mined; a healthy source with a missing/stale CDN feed
  // is rebuilt and republished. A fresh empty feed remains valid.
  { id: 'site-candidate-feed-health', repo: 'site', workflow: 'topic-candidate-feed-health.yml', everyMinutes: 360 },
  // GitHub's native cron has left this daily workflow dormant despite a green
  // scheduled run. Keep it on the external clock, with the native schedule as
  // an independent safety net; the explicit input preserves autonomous apply.
  {
    id: 'site-instagram-insights-autonomy',
    repo: 'site',
    workflow: 'instagram-insights-snapshot.yml',
    everyMinutes: 1440,
    inputs: { apply: 'true' },
  },
  // The explainer got no native tick after its Dec 17 merge, and the slide
  // cron ran 7–19 hours late. This id fixes the daily slot at 08:25 UTC.
  // Monday's plan without `only` already includes border and article.
  // The native crons remain a safety net and skip content already queued.
  {
    id: 'site-social-video-cadence',
    repo: 'site',
    workflow: 'social-explainer-video.yml',
    everyMinutes: 1440,
    introducedAt: '2026-12-19T08:25:00Z',
    inputs: { dry_run: 'false' },
  },
  // A content the 08:25 UTC slot could not build is retried at 09:30 UTC, so
  // it is queued before the robot's 11:30 Zurich window (10:30 UTC + up to
  // 20 min of jitter). Built only at 12:40, two contents meet one window: the
  // robot posts one per window, and the next day's video of the same kind
  // replaces the other in the queue (upsertPending) — on 19-12 the job video
  // was saved only by a hand-started robot run. The id fixes the slot (hash):
  // 'site-social-video-before-window' → 09:30 UTC. Already queued = skipped,
  // and the article's Codex budget is reserved once per report day.
  {
    id: 'site-social-video-before-window',
    repo: 'site',
    workflow: 'social-explainer-video.yml',
    everyMinutes: 1440,
    introducedAt: '2026-12-20T09:30:00Z',
    inputs: { dry_run: 'false' },
  },
  // The same idempotent command retries again at 12:40 UTC, before the
  // robot's 18:30 Zurich window. Content already queued or published is skipped.
  {
    id: 'site-social-video-recover',
    repo: 'site',
    workflow: 'social-explainer-video.yml',
    everyMinutes: 1440,
    introducedAt: '2026-12-19T12:40:00Z',
    inputs: { dry_run: 'false' },
  },
  // `mode: failures`: a bare dispatch defaults to `both`, and the dormant pass
  // (one Actions call per scheduled workflow) is budgeted once a day on the
  // native cron of that workflow, not once an hour.
  { id: 'site-unreported-failures', repo: 'site', workflow: 'unreported-failure-issues.yml', everyMinutes: 60, inputs: { mode: 'failures' } },
  // The native `5,30,55` cron of this workflow delivered 30 scheduled runs in
  // 12 days (median gap 487 minutes, max 722). Same cadence as the site drainer;
  // the workflow keeps its native cron as a safety net. `introducedAt` is set
  // ahead of the deploy so the observer does not call it stale before the first slot.
  {
    id: 'corpus-followup-drainer',
    repo: 'corpus',
    workflow: 'followup-drainer.yml',
    everyMinutes: 20,
    introducedAt: '2026-11-28T21:00:00Z',
  },
  { id: 'corpus-triage-pending', repo: 'corpus', workflow: 'issue-triage-sweep.yml', everyMinutes: 10, condition: 'untriaged-issues' },
  { id: 'corpus-triage-sweep', repo: 'corpus', workflow: 'issue-triage-sweep.yml', everyMinutes: 240 },
  { id: 'corpus-closer', repo: 'corpus', workflow: 'close-recovered-failure-issues.yml', everyMinutes: 60 },
  {
    id: 'corpus-section-page-reconcile',
    repo: 'corpus',
    workflow: 'reconcile-section-pages.yml',
    everyMinutes: 120,
    introducedAt: '2026-11-21T12:05:00Z',
    inputs: { dry_run: 'false', retry_pending: 'true' },
  },
  {
    id: 'corpus-article-shard-reconcile',
    repo: 'corpus',
    workflow: 'reconcile-article-shards.yml',
    everyMinutes: 120,
    introducedAt: '2026-11-21T12:05:00Z',
    inputs: { dry_run: 'false' },
  },
  {
    id: 'corpus-section-nightly-restage',
    repo: 'corpus',
    workflow: 'fast-publish-section-nightly.yml',
    everyMinutes: 60,
    introducedAt: '2026-12-06T00:00:00Z',
    inputs: { dry_run: 'false' },
  },
  { id: 'site-loop-clock-observer', repo: 'site', workflow: 'orchestrator-heartbeat.yml', everyMinutes: 30 },
  // Walks every CDN script and stylesheet the live pages reference. Its native
  // `*/15` cron delivers a handful of runs a day and its deploy triggers are
  // skipped whenever a deploy is superseded: on 2026-10-07 it did not run once
  // in the five hours in which every re-rendered article page loaded a 404
  // (#12270). `introducedAt` is set ahead of the merge: the entry starts when
  // this function is deployed, and the observer must not call it stale before.
  {
    id: 'site-runtime-reliability-watch',
    repo: 'site',
    workflow: 'runtime-reliability-watch.yml',
    everyMinutes: 30,
    introducedAt: '2026-10-08T06:00:00Z',
  },
];

export const LOOP_CLOCK_ENTRIES = Object.freeze(
  entries.map((entry) => Object.freeze(
    entry.inputs ? { ...entry, inputs: Object.freeze({ ...entry.inputs }) } : entry,
  )),
);

/**
 * Repository the `corpus` entries dispatch to and the observer reads. Mirrors `fullName` of
 * scripts/lib/corpus-identity.json (`functions/` cannot import from `scripts/`;
 * tests/corpus-identity.test.ts pins the two).
 */
export const LOOP_CLOCK_CORPUS_REPOSITORY = 'consolatoliechtenstein-art/frontaliere-articles';

/**
 * Every workflow in the table derives its run-name from this dispatch input:
 * `<workflow name> [loop-clock <entry id>@<slot>]`. The marker is the only
 * thing that tells a clock dispatch from a manual, event-driven or native-cron
 * run of the same workflow, and one entry from another that shares it. Same
 * idiom as the crawler wave (`[cloud-scheduler <slot>]`, orchestrate-crawlers.yml).
 */
export const LOOP_CLOCK_INPUT = 'loop_clock';
export const LOOP_CLOCK_RUN_MARKER_PREFIX = '[loop-clock ';

function entryId(entry) {
  const id = entry?.id;
  if (typeof id !== 'string' || !/^[a-z0-9][a-z0-9-]*$/.test(id)) {
    throw new TypeError('loop clock entry id must be a lowercase slug');
  }
  return id;
}

/** Value of the dispatch input: `<entry id>@<slot, UTC minute>`. */
export function loopClockInputValue(entry, slot) {
  const date = slot instanceof Date ? slot : new Date(slot);
  if (!Number.isFinite(date.getTime())) throw new TypeError('loop clock slot must be a valid date');
  return `${entryId(entry)}@${date.toISOString().slice(0, 16)}Z`;
}

/** What the run-name of a dispatch of this entry contains, whatever the slot. */
export function loopClockRunMarker(entry) {
  return `${LOOP_CLOCK_RUN_MARKER_PREFIX}${entryId(entry)}@`;
}
