/**
 * Delivery verdict for crawler generations: "green run" is not "published".
 *
 * A crawler group run is green when every member crawler exited 0, but the
 * data only reaches the site when the group commit lands on `main` and the
 * finalizer verifies a fresh receipt bound to the generation token against
 * that tip. The commit path deliberately exits 0 on push contention (42) and
 * a busy global lease (44), so a green run can publish nothing
 * (valerielinc-ops/frontaliere-si-o-no#9689, corpus #1579/#1566). The ledger
 * already records the terminal manifest verdict per group; this module turns
 * it into one deterministic state per group and a fleet-level verdict that a
 * gate can fail on.
 *
 * States:
 * - `published`: terminal manifest valid (token-bound receipt, commit on
 *   main, slice blobs persisted).
 * - `green_undelivered`: every crawler succeeded (no `wait_failed`) but the
 *   manifest is invalid — the silent loss this module exists to expose.
 * - `published_partial`: the only reason is `wait_failed`. The finalizer
 *   withholds `receipt_missing` solely for members whose own crawl exit proves
 *   the crawl failed, and only while they are a strict minority and a sibling
 *   delivered: every member that crawled delivered, nothing was lost on the
 *   way to `main`. The generation is still incomplete (it is not `published`).
 *   A manifest from the finalizer before member grain whose only reason is
 *   `wait_failed` (every receipt accepted, every slice persisted, wait red)
 *   also reads as `published_partial`: no data was lost; the ledger on main
 *   held 0 such rows when member grain was introduced.
 * - `crawler_failed`: `wait_failed` together with any other reason, e.g. a
 *   crawl that succeeded and left no receipt (a delivery loss), half or more
 *   of the members failed, no sibling delivered, a crawl outcome that is
 *   unknown or systemic, or a remote/slice fault; the reasons say which.
 * - `token_missing`: the run carried no generation token.
 * - `not_persisted`: no ledger record for the group in this generation (the
 *   group never finalized, or its ledger commit was lost).
 *
 * Delegated groups (`scripts/ci/crawler-group-delegation.json`): a group whose
 * wave task is excluded (`CRAWLER_RUNNER_SKIP_GROUPS`) and which runs on another
 * Cloud Run Job (group 01 / `coop` on `crawler-wave-large`, 4 vCPU / 16 GiB) has
 * no record under the wave's token by construction. It is neither failed nor
 * missing there: it leaves `expectedGroups` and is judged by its newest ledger
 * record under ANY token (the delegate run's own), reported under `delegated`.
 * A delegated group whose newest record is a delivery fault, or that has none,
 * still counts as a delivery fault.
 */

export const CRAWLER_DELIVERY_STATES = Object.freeze([
  'published',
  'published_partial',
  'green_undelivered',
  'crawler_failed',
  'token_missing',
  'not_persisted',
]);

/** States that are a delivery fault; `published` and `published_partial` are not. */
export const CRAWLER_DELIVERY_FAULT_STATES = Object.freeze([
  'green_undelivered',
  'crawler_failed',
  'token_missing',
  'not_persisted',
]);

export const DEFAULT_DELIVERY_SETTLE_MS = 2 * 60 * 60 * 1_000;

function compareCodePoint(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

/** Classify one terminal manifest or ledger entry (both carry the same fields). */
export function classifyCrawlerDelivery(record) {
  if (!record || typeof record !== 'object') return 'not_persisted';
  const reasons = Array.isArray(record.reasons) ? record.reasons : [];
  if (record.generationToken === null || record.generationToken === undefined
      || reasons.includes('generation_token_missing')) return 'token_missing';
  if (record.valid === true && reasons.length === 0) return 'published';
  if (record.valid === false && reasons.length === 1 && reasons[0] === 'wait_failed') return 'published_partial';
  if (reasons.includes('wait_failed')) return 'crawler_failed';
  return 'green_undelivered';
}

function entryTime(entry) {
  const time = Date.parse(entry?.checkedAt ?? '');
  return Number.isNaN(time) ? -Infinity : time;
}

function isTokenless(entry) {
  return entry?.generationToken === null || entry?.generationToken === undefined;
}

/** First ledger write of `token`; -Infinity when the token has no record (every tokenless row then counts). */
export function generationFirstWriteAt(entries, token) {
  let firstAt = Infinity;
  for (const entry of entries) {
    if (token !== null && entry?.generationToken === token) firstAt = Math.min(firstAt, entryTime(entry));
  }
  return Number.isFinite(firstAt) ? firstAt : -Infinity;
}

/**
 * Pick the newest generation that is complete enough to judge: at least
 * `minGroups` distinct groups recorded and no ledger write for `settleMs`
 * (a wave still finalizing would otherwise read as `not_persisted`).
 *
 * Tokenless records take part in the selection: they cannot be judged as a
 * generation of their own, so they are never selected, but every tokenless
 * record written at or after the judged generation's first write (or any, when
 * nothing is judged) is surfaced in `skipped` as `token_missing` and bounded by
 * `tokenlessSince`, which the evaluation uses to count them against their
 * group. A newest wave that recorded no token can therefore never fall back to
 * an older, fully published generation and read as `delivered`.
 */
export function selectSettledGenerationToken(entries, { now, settleMs = DEFAULT_DELIVERY_SETTLE_MS, minGroups }) {
  const byToken = new Map();
  const tokenless = [];
  for (const entry of entries) {
    if (isTokenless(entry)) {
      tokenless.push(entry);
      continue;
    }
    if (typeof entry?.generationToken !== 'string') continue;
    const bucket = byToken.get(entry.generationToken) ?? { groups: new Set(), firstAt: Infinity, lastAt: -Infinity };
    bucket.groups.add(entry.group);
    bucket.firstAt = Math.min(bucket.firstAt, entryTime(entry));
    bucket.lastAt = Math.max(bucket.lastAt, entryTime(entry));
    byToken.set(entry.generationToken, bucket);
  }
  const candidates = [...byToken.entries()]
    .map(([token, bucket]) => ({ token, groups: bucket.groups.size, firstAt: bucket.firstAt, lastAt: bucket.lastAt }))
    .sort((left, right) => right.lastAt - left.lastAt || compareCodePoint(right.token, left.token));
  const skipped = [];
  const finish = (token, firstAt) => {
    const tokenlessSince = token === null ? -Infinity : firstAt;
    const pending = new Set(tokenless.filter((entry) => entryTime(entry) >= tokenlessSince).map((entry) => entry.group));
    if (pending.size > 0) skipped.unshift({ token: null, groups: pending.size, reason: 'token_missing' });
    return { token, firstAt, tokenlessSince, skipped };
  };
  for (const candidate of candidates) {
    if (candidate.groups < minGroups) {
      skipped.push({ token: candidate.token, groups: candidate.groups, reason: 'partial' });
    } else if (now - candidate.lastAt < settleMs) {
      skipped.push({ token: candidate.token, groups: candidate.groups, reason: 'unsettled' });
    } else {
      return finish(candidate.token, candidate.firstAt);
    }
  }
  return finish(null, null);
}

/**
 * Fleet verdict for one generation token; `delivered` is true only at N/N published.
 *
 * A tokenless record carries no generation to group by, so it would otherwise
 * be invisible and let an older, fully published generation pass. Every
 * tokenless record written at or after `tokenlessSince` (the first write of
 * the judged generation) counts against its group as `token_missing` unless
 * a newer token-bound record supersedes it.
 */
export function evaluateCrawlerGenerationDelivery({ entries, generationToken, expectedGroupIds, tokenlessSince = null, delegatedGroups = {} }) {
  const delegatedIds = new Set(Object.keys(delegatedGroups ?? {}));
  const expected = [...expectedGroupIds].filter((group) => !delegatedIds.has(group)).sort(compareCodePoint);
  const latestByGroup = new Map();
  const keepNewest = (map, entry) => {
    const previous = map.get(entry.group);
    // Reruns append a new record; the newest verdict wins, file order breaks ties.
    if (!previous || entryTime(entry) >= entryTime(previous.entry)) map.set(entry.group, { entry });
  };
  const tokenlessByGroup = new Map();
  for (const entry of entries) {
    if (generationToken !== null && entry?.generationToken === generationToken) keepNewest(latestByGroup, entry);
    else if (isTokenless(entry) && tokenlessSince !== null && entryTime(entry) >= tokenlessSince) {
      keepNewest(tokenlessByGroup, entry);
    }
  }
  for (const [group, tokenless] of tokenlessByGroup) {
    const bound = latestByGroup.get(group);
    if (!bound || entryTime(tokenless.entry) >= entryTime(bound.entry)) latestByGroup.set(group, tokenless);
  }
  const counts = Object.fromEntries(CRAWLER_DELIVERY_STATES.map((state) => [state, 0]));
  const groups = {};
  for (const group of expected) {
    const entry = latestByGroup.get(group)?.entry ?? null;
    const state = entry === null ? 'not_persisted' : classifyCrawlerDelivery(entry);
    counts[state] += 1;
    groups[group] = {
      state,
      reasons: entry ? [...entry.reasons] : [],
      callerRepository: entry?.callerRepository ?? null,
      callerRunId: entry?.callerRunId ?? null,
      checkedAt: entry?.checkedAt ?? null,
    };
  }
  // Delegated groups: newest record under any token (the delegate run has its own generation token).
  const delegated = {};
  for (const group of [...delegatedIds].filter((id) => expectedGroupIds.includes(id)).sort(compareCodePoint)) {
    let newest = null;
    for (const candidate of entries) {
      if (candidate?.group === group && (newest === null || entryTime(candidate) >= entryTime(newest))) newest = candidate;
    }
    const state = newest === null ? 'not_persisted' : classifyCrawlerDelivery(newest);
    delegated[group] = {
      job: delegatedGroups[group]?.job ?? delegatedGroups[group] ?? null,
      state,
      reasons: newest ? [...newest.reasons] : [],
      callerRunId: newest?.callerRunId ?? null,
      checkedAt: newest?.checkedAt ?? null,
      generationToken: newest?.generationToken ?? null,
    };
  }
  const delegatedFaults = Object.values(delegated).filter((detail) => CRAWLER_DELIVERY_FAULT_STATES.includes(detail.state)).length;
  const delegatedAllPublished = Object.values(delegated).every((detail) => detail.state === 'published');
  const unexpectedGroups = [...latestByGroup.keys()].filter((group) => !expected.includes(group) && !delegatedIds.has(group)).sort(compareCodePoint);
  return {
    generationToken,
    expectedGroups: expected.length,
    counts,
    unexpectedGroups,
    delegated,
    // Additive: `delivered` keeps its meaning (N/N published). A gate may pass
    // on `deliveryFaults === 0` while the generation is still incomplete.
    deliveryFaults: CRAWLER_DELIVERY_FAULT_STATES.reduce((total, state) => total + counts[state], 0)
      + unexpectedGroups.length + delegatedFaults,
    delivered: expected.length > 0 && counts.published === expected.length && unexpectedGroups.length === 0
      && delegatedAllPublished,
    groups,
  };
}

export function formatCrawlerDeliveryMarker(report) {
  const { counts } = report;
  return `CRAWLER_GENERATION_DELIVERY: token=${report.generationToken ?? 'none'} `
    + `published=${counts.published}/${report.expectedGroups} `
    + `green_undelivered=${counts.green_undelivered} crawler_failed=${counts.crawler_failed} `
    + `token_missing=${counts.token_missing} not_persisted=${counts.not_persisted} `
    + `verdict=${report.delivered ? 'delivered' : 'undelivered'} `
    // Appended, never inserted: readers match the leading fields positionally.
    + `published_partial=${counts.published_partial} delivery_faults=${report.deliveryFaults} `
    + `delivered=${report.delivered}`
    + (Object.keys(report.delegated ?? {}).length > 0
      ? ` delegated=${Object.entries(report.delegated).map(([group, detail]) => `${group}:${detail.job ?? 'unknown'}:${detail.state}`).join(',')}`
      : '');
}

export function formatCrawlerDeliveryMarkdown(report) {
  const lines = [
    `### Crawler generation delivery — token \`${report.generationToken ?? 'none'}\``,
    '',
    `**${report.counts.published}/${report.expectedGroups}** groups published. `
      + `Green but undelivered: **${report.counts.green_undelivered}**, crawler failed: ${report.counts.crawler_failed}, `
      + `token missing: ${report.counts.token_missing}, not persisted: ${report.counts.not_persisted}.`,
    '',
    `\`published=${report.counts.published}/${report.expectedGroups} published_partial=${report.counts.published_partial} `
      + `delivery_faults=${report.deliveryFaults} delivered=${report.delivered}\``,
    '',
    '| Group | State | Reasons | Caller run |',
    '| --- | --- | --- | --- |',
  ];
  // Two-digit group ids are not integer-like keys, so object order is not numeric order.
  for (const group of Object.keys(report.groups).sort(compareCodePoint)) {
    const detail = report.groups[group];
    if (detail.state === 'published') continue;
    const cell = (value) => String(value).replace(/[|\r\n]/g, ' ');
    lines.push(`| ${group} | ${detail.state} | ${cell(detail.reasons.join(', ') || '—')} | ${cell(detail.callerRunId ?? '—')} |`);
  }
  const delegatedIds = Object.keys(report.delegated ?? {}).sort(compareCodePoint);
  if (delegatedIds.length > 0) {
    lines.push('', 'Delegated groups (run on another job, judged by their own newest ledger record):', '',
      '| Group | Job | State | Reasons | Checked at |', '| --- | --- | --- | --- | --- |');
    const cell = (value) => String(value).replace(/[|\r\n]/g, ' ');
    for (const group of delegatedIds) {
      const detail = report.delegated[group];
      lines.push(`| ${group} | ${cell(detail.job ?? '—')} | ${detail.state} | ${cell(detail.reasons.join(', ') || '—')} | ${cell(detail.checkedAt ?? '—')} |`);
    }
  }
  if (report.unexpectedGroups.length > 0) lines.push('', `Unexpected groups in ledger: ${report.unexpectedGroups.join(', ')}`);
  return `${lines.join('\n')}\n`;
}
