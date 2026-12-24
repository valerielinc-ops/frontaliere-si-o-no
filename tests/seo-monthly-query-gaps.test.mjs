import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { promisify } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { chmod, copyFile, mkdir, lstat, mkdtemp, readFile, readdir, readlink, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { auditQueryRows, collectMonthlyQueryGaps, extractCentralText, groupQueryRows } from '../scripts/lib/seo-monthly-query-gaps.mjs';
import { formatMonthlyComment, nominalMonthlyDate, publishMonthlySummary, runMonthly } from '../scripts/seo-monthly-query-gaps.mjs';
import { GSC_QUERY_ROW_LIMIT } from '../scripts/lib/gsc-recovery-source.mjs';
import { gscCalendarDay, shiftGscDay } from '../scripts/lib/gsc-final-window.mjs';

const page = 'https://frontaliereticino.ch/en/guide/';
const other = 'https://frontaliereticino.ch/fr/guide/';
const row = (url, query, position = 4, impressions = 50) => ({ keys: [url, query], position, impressions });
const body = 'Salary and working days are explained here. This example provides a detailed explanation for cross-border commuters planning their working week and monthly pay.';
const html = (url, text = body) => `<!doctype html><head><link rel="canonical" href="${url}"></head><body>
<nav>unrelated phrase</nav><main><p>${text}</p><p hidden>hidden salary bonus</p><script>hidden term</script></main></body>`;
const htmlResponse = (url, text) => new Response(html(url, text), { headers: { 'content-type': 'text/html; charset=utf-8' } });

test('includes both thresholds and deduplicates normalized intent per page deterministically', () => {
  const rows = [row(page, 'échéance'), row(page, 'Echeance', 20, 60), row(other, 'term'),
    row(other, 'excluded', 3.99), row(other, 'excluded', 20.1), row(other, 'excluded', 10, 49)];
  const a = groupQueryRows(rows);
  assert.equal(a.thresholdRows, 3);
  assert.equal(a.ordered.length, 2);
  assert.deepEqual(a, groupQueryRows([...rows].reverse()));
  assert.deepEqual(a.ordered[0].queries, [{ query: 'Echeance', position: 20, impressions: 60 }]);
});

test('groups GETs, spaces starts, ignores noncentral text and distinguishes possible variants', async () => {
  let now = 0;
  const requests = [];
  const result = await auditQueryRows([
    row(page, 'salary and working days'), row(page, 'unrelated phrase'), row(page, 'monthly wage'),
    row(page, 'hidden term'), row(other, 'completely absent'),
  ], {
    now: () => now,
    pause: async ms => { now += ms; },
    fetchImpl: async (url, options) => {
      requests.push({ url, now });
      assert.equal(options.redirect, 'manual');
      assert.match(options.headers['User-Agent'], /SEO-M4/);
      assert.ok(options.signal instanceof AbortSignal);
      return htmlResponse(url);
    },
  });
  assert.deepEqual(requests.map(request => request.now), [0, 1000]);
  assert.equal(new Set(requests.map(request => request.url)).size, 2);
  const results = Object.fromEntries(result.pages.flatMap(page => page.queries.map(query => [query.query, query.status])));
  assert.deepEqual(results, {
    'hidden term': 'candidato_assente', 'monthly wage': 'inconcludente',
    'salary and working days': 'presente', 'unrelated phrase': 'candidato_assente', 'completely absent': 'candidato_assente',
  });
  assert.equal(result.pages[0].locale, 'en');
});

test('distinguishes page eligibility, redirect destinations, errors and exhausted budget', async () => {
  let now = 0;
  const hits = [];
  const cases = [
    [page, 'redirect_external_or_invalid', 200],
    [other, 'http_error', 190],
    ['https://frontaliereticino.ch/it/a/', 'redirect_internal', 180],
    ['https://frontaliereticino.ch/it/b/', 'crawl_budget_exhausted', 170],
    ['https://frontaliereticino.ch@invalid.test/it/a/', 'out_of_scope_url', 160],
    ['http://frontaliereticino.ch/it/a/', 'out_of_scope_url', 150],
    ['blob:https://frontaliereticino.ch/it/a/', 'out_of_scope_url', 145],
    ['https://frontaliereticino.ch/en/guide/?example=yes', 'non_canonical_input_url', 140],
  ];
  const result = await auditQueryRows(cases.map(([url, , impressions]) => row(url, 'term', 4, impressions)), {
    now: () => now, pause: async ms => { now += ms; }, budgetMs: 2_500,
    fetchImpl: async url => {
      hits.push(url);
      if (url === page) return new Response('', { status: 302, headers: { location: 'https://invalid.test/path/' } });
      if (url === other) return new Response('', { status: 503 });
      return new Response('', { status: 301, headers: { location: '/it/b/' } });
    },
  });
  assert.deepEqual(hits, cases.slice(0, 3).map(([url]) => url));
  assert.deepEqual(result.pages.map(page => page.queries[0].reason), cases.map(([, reason]) => reason));
  assert.equal(result.outcomes.inconcludente, cases.length);
});

test('refuses insufficient content, non-self canonical and unindexable pages', () => {
  assert.equal(extractCentralText(html('https://invalid.test/path/'), page).reason, 'canonical_external_or_invalid');
  assert.equal(extractCentralText(html(other), page).reason, 'canonical_different');
  assert.equal(extractCentralText(html(page, 'A short placeholder'), page).reason, 'central_text_insufficient');
  assert.equal(extractCentralText(html(page).replace('</head>', '<meta name="robots" content="noindex"></head>'), page).reason, 'noindex');
});

test('marks responses above the read limit inconclusive', async () => {
  const result = await auditQueryRows([row(page, 'term')], {
    fetchImpl: async () => htmlResponse(page, 'x'.repeat(4 * 1024 * 1024 + 1)),
  });
  assert.equal(result.pages[0].queries[0].reason, 'html_size_limit');
});

function gscFixture(createdAt, result) {
  const today = gscCalendarDay(new Date(createdAt));
  return async (_url, options) => {
    const request = JSON.parse(options.body);
    if (request.dimensions[0] === 'date') {
      return { ok: true, json: async () => ({ rows: Array.from({ length: 83 }, (_, i) => ({ keys: [shiftGscDay(today, -i)] })) }) };
    }
    assert.deepEqual(request.dimensions, ['page', 'query']);
    assert.equal(request.type, 'web');
    assert.equal(request.dataState, 'final');
    assert.deepEqual(request.dimensionFilterGroups, [{ filters: [{
      dimension: 'page', operator: 'excludingRegex', expression: '/[a-z0-9-]+-[0-9a-f]{8}/?$',
    }] }]);
    assert.equal(request.endDate, today);
    assert.equal(request.startDate, shiftGscDay(today, -27));
    return { ok: true, json: async () => ({ rows: result(request) }) };
  };
}

test('reads the anchored final window and detects pagination saturation before any crawl', async () => {
  const createdAt = new Date().toISOString();
  const outcomes = Array(GSC_QUERY_ROW_LIMIT).fill(row(page, 'term'));
  const seen = [];
  const gscFetch = gscFixture(createdAt, request => {
    seen.push(request.startRow);
    return outcomes;
  });
  const report = await collectMonthlyQueryGaps({ token: 'fixture', createdAt, gscFetch,
    siteOptions: { fetchImpl: assert.fail } });
  assert.equal(report.reason, 'gsc_pagination_saturated');
  assert.deepEqual(seen, Array.from({ length: 16 }, (_, i) => i * GSC_QUERY_ROW_LIMIT));
  assert.equal(formatMonthlyComment(report), null);
});

test('reads paginated rows without scope filters and uses a stable delivery marker', async () => {
  const createdAt = new Date().toISOString();
  const pageOne = Array(GSC_QUERY_ROW_LIMIT).fill(row(page, 'excluded', 21, 50));
  const seen = [];
  const gscFetch = gscFixture(createdAt, request => {
    seen.push(request.startRow);
    return request.startRow ? [row(page, 'salary and working days')] : pageOne;
  });
  const report = await collectMonthlyQueryGaps({ token: 'fixture', createdAt, gscFetch,
    siteOptions: { fetchImpl: url => htmlResponse(url) } });
  assert.deepEqual(seen, [0, GSC_QUERY_ROW_LIMIT]);
  assert.equal(report.status, 'ok');
  assert.equal(report.returnedRows, GSC_QUERY_ROW_LIMIT + 1);
  assert.equal(report.thresholdRows, 1);
  assert.equal(report.outcomes.presente, 1);
  const comment = formatMonthlyComment(report);
  assert.equal(comment.split('\n')[0], `<!-- seo-monthly-query-gaps:${createdAt.slice(0, 7)} -->`);
  assert.doesNotMatch(comment, /salary and working days/);
});

test('GitHub runs only synthetic checks and has no collector or issue permission', async () => {
  const workflow = await readFile(new URL('../.github/workflows/seo-monthly-query-gaps.yml', import.meta.url), 'utf8');
  assert.match(workflow, /pull_request:/);
  assert.match(workflow, /workflow_dispatch:/);
  assert.match(workflow, /run: node --test tests\/seo-monthly-query-gaps\.test\.mjs/);
  assert.doesNotMatch(workflow, /schedule:|upload-artifact|issue comment|issues: write|secrets\.|gh api|query-gaps\.json/);
});

test('keeps detailed canaries private, publishes aggregates only and retries after a lost receipt', async t => {
  const base = await mkdtemp(join(tmpdir(), 'seo-monthly-test-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const directory = join(base, 'private');
  const createdAt = new Date().toISOString();
  const month = createdAt.slice(0, 7);
  const day = createdAt.slice(0, 10);
  const sensitive = { url: 'https://example.invalid/PRIVATE-CANARY/', query: 'GSC PRIVATE CANARY',
    excerpt: 'PRIVATE EXCERPT', chat: 'PRIVATE CHAT' };
  const report = {
    month, runCreatedAt: createdAt, status: 'ok', window: { start: day, end: day }, returnedRows: 1,
    thresholdRows: 1, thresholdPages: 1, attemptedPages: 1,
    outcomes: { presente: 0, candidato_assente: 1, inconcludente: 0 }, pages: [sensitive],
  };
  let reads = 0;
  let posts = 0;
  const collect = async () => { reads += 1; return report; };
  const publish = report => publishMonthlySummary(report, '/fake/bin/gh-frontaliere', directory, async (_, args) => {
    assert.doesNotMatch(JSON.stringify(args), /CANARY|EXCERPT|PRIVATE CHAT/);
    if (args[1] === 'user') return { stdout: 'valerielinc-ops\n' };
    if (args[0] === 'api') {
      assert.ok(args.includes('--paginate'));
      assert.ok(args.at(-1).includes(`seo-monthly-query-gaps:${month}`));
      return { stdout: posts ? '123\n' : '' };
    }
    assert.ok(args.includes('--body-file'));
    const path = args.at(-1);
    assert.equal((await lstat(path)).mode & 0o777, 0o600);
    const comment = await readFile(path, 'utf8');
    assert.doesNotMatch(comment, /CANARY|EXCERPT|PRIVATE CHAT|example\.invalid/);
    assert.match(comment, /1 candidati da verificare/);
    posts += 1;
    throw new Error('Risposta persa dopo la scrittura');
  });

  const input = { directory, createdAt, collect, publish };
  assert.equal(await runMonthly(input), 'dry');
  assert.equal(posts, 0);
  assert.equal((await lstat(directory)).mode & 0o777, 0o700);
  assert.equal(await runMonthly({ ...input, scheduled: true }), 'receipt_pending');
  assert.equal(await runMonthly({ ...input, scheduled: true }), 'scheduled');
  assert.equal(await runMonthly({ ...input, scheduled: true, collect: assert.fail, publish: assert.fail }), 'scheduled');
  assert.equal(reads, 2);
  assert.equal(posts, 1);
  const files = await readdir(directory);
  assert.equal(files.length, 3);
  const receipt = JSON.parse(await readFile(join(directory, `${month}-ricevuta.json`), 'utf8'));
  assert.deepEqual(receipt, { month, timestamp: createdAt, commentId: '123' });
  for (const name of files) {
    const path = join(directory, name);
    assert.equal((await lstat(path)).mode & 0o777, 0o600);
    if (!name.endsWith('-ricevuta.json')) assert.deepEqual(JSON.parse(await readFile(path, 'utf8')).pages, [sensitive]);
  }

  const alias = join(base, 'alias');
  await symlink(directory, alias);
  await assert.rejects(runMonthly({ ...input, directory: alias }), /Directory privata/);
  await chmod(directory, 0o755);
  await assert.rejects(runMonthly(input), /Directory privata/);
});

test('an inconclusive scheduled report never occupies the monthly delivery slot', async t => {
  const base = await mkdtemp(join(tmpdir(), 'seo-monthly-incomplete-test-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const status = await runMonthly({
    directory: join(base, 'private'), scheduled: true,
    collect: async timestamp => {
      assert.match(timestamp, /^\d{4}-\d{2}-25T07:41:00\.000Z$/);
      return { status: 'inconcludente', month: timestamp.slice(0, 7) };
    },
    publish: assert.fail,
  });
  assert.equal(status, 'incomplete');
  const files = await readdir(join(base, 'private'));
  assert.equal(files.length, 1);
  assert.match(files[0], /-diagnosi-/);
});

test('automatic attempts use the nominal 25th and preserve the first final window after a query failure', async t => {
  const base = await mkdtemp(join(tmpdir(), 'seo-monthly-window-test-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const directory = join(base, 'private');
  const days = [25, 26, 27, 28].map(day => '2026-12-' + day);
  const nominal = nominalMonthlyDate(days[0]);
  assert.deepEqual(days.map(nominalMonthlyDate), Array(4).fill(nominal));
  assert.throws(() => nominalMonthlyDate('2026-12-29'));
  const plist = await readFile(new URL('../scripts/seo-monthly-query-gaps.launchd.plist', import.meta.url), 'utf8');
  assert.deepEqual([...plist.matchAll(/<key>Day<\/key><integer>(\d+)<\/integer>/g)].map(match => +match[1]), [25, 26, 27, 28]);
  let dateProbes = 0;
  let queryRequests = 0;
  const fixture = gscFixture(nominal, request => {
    queryRequests += 1;
    if (queryRequests === 1) throw new Error('Request failed');
    assert.equal(request.endDate, '2026-12-24');
    return [];
  });
  const collect = (createdAt, options) => collectMonthlyQueryGaps({
    token: 'fixture', createdAt, ...options,
    gscFetch: async (url, options) => {
      if (JSON.parse(options.body).dimensions[0] === 'date') dateProbes += 1;
      return fixture(url, options);
    },
    siteOptions: { fetchImpl: assert.fail },
  });
  const attempt = createdAt => runMonthly({
    directory, createdAt, collect, scheduled: true,
    publish: async report => { assert.equal(report.month, '2026-12'); return '42'; },
  });
  assert.equal(await attempt('2026-12-23T17:00:00.000Z'), 'incomplete');
  assert.ok(!(await readdir(directory)).includes('2026-12.json'));
  assert.equal(await attempt(nominalMonthlyDate(days[1])), 'scheduled');
  assert.equal(await attempt(nominalMonthlyDate(days[2])), 'scheduled');
  assert.equal(dateProbes, 2);
  assert.equal(queryRequests, 2);
});

test('a total transient crawl failure is retryable while mixed results and no eligible URLs can finish', async t => {
  const base = await mkdtemp(join(tmpdir(), 'seo-monthly-crawl-test-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const directory = join(base, 'private');
  const createdAt = new Date().toISOString();
  const rows = [row(page, 'salary'), row(other, 'monthly wage')];
  let attemptTime = 0;
  async function failedFetch(url) {
    if (url === page) throw new Error('Network unavailable');
    return new Response('', { status: 503 });
  }
  const siteOptions = { fetchImpl: failedFetch, now: () => attemptTime, pause: async ms => { attemptTime += ms; } };
  let report;
  const status = await runMonthly({
    directory, createdAt, scheduled: true, publish: assert.fail,
    collect: async (createdAt, options) => {
      report = await collectMonthlyQueryGaps({ token: 'fixture', createdAt, ...options,
        gscFetch: gscFixture(createdAt, () => rows), siteOptions });
      return report;
    },
  });
  assert.equal(status, 'incomplete');
  assert.equal(report.reason, 'site_reads_unavailable');
  assert.equal(report.failedReads, 2);
  assert.equal((await readdir(directory)).filter(name => /^\d{4}-\d{2}\.json$/.test(name)).length, 0);
  const partial = await collectMonthlyQueryGaps({ token: 'fixture', createdAt,
    gscFetch: gscFixture(createdAt, () => rows), siteOptions: { ...siteOptions,
      fetchImpl: url => url === page ? failedFetch(url) : htmlResponse(url) } });
  assert.equal(partial.status, 'ok');
  assert.equal(partial.failedReads, 1);
  assert.equal(partial.reasons.fetch_error, 1);

  for (const httpStatus of [401, 403, 408, 429]) {
    const unavailable = await collectMonthlyQueryGaps({ token: 'fixture', createdAt,
      gscFetch: gscFixture(createdAt, () => rows), siteOptions: { ...siteOptions,
        fetchImpl: async () => new Response('', { status: httpStatus }) } });
    assert.equal(unavailable.reason, 'site_reads_unavailable');
    assert.equal(unavailable.failedReads, 2);
    assert.equal(unavailable.reasons.http_error, 2);
  }

  for (const { statuses, failedReads } of [
    { statuses: [401, 200], failedReads: 1 },
    { statuses: [403, 404], failedReads: 1 },
    { statuses: [404, 404], failedReads: 0 },
  ]) {
    const mixed = await collectMonthlyQueryGaps({ token: 'fixture', createdAt,
      gscFetch: gscFixture(createdAt, () => rows), siteOptions: { ...siteOptions,
        fetchImpl: async url => {
          const status = url === page ? statuses[0] : statuses[1];
          return status === 200 ? htmlResponse(url) : new Response('', { status });
        } } });
    assert.equal(mixed.status, 'ok');
    assert.equal(mixed.failedReads, failedReads);
    assert.equal(mixed.reasons.http_error, statuses.filter(status => status !== 200).length);
  }

  const timeout = await collectMonthlyQueryGaps({ token: 'fixture', createdAt,
    gscFetch: gscFixture(createdAt, () => rows.slice(0, 1)),
    siteOptions: { budgetMs: 5, now: () => 0, fetchImpl: async (_, { signal }) => {
      await delay(30);
      assert.equal(signal.aborted, true);
      throw signal.reason;
    } },
  });
  assert.equal(timeout.reason, 'site_reads_unavailable');
  assert.equal(timeout.reasons.fetch_timeout, 1);

  const empty = await collectMonthlyQueryGaps({ token: 'fixture', createdAt,
    gscFetch: gscFixture(createdAt, () => []), siteOptions: { fetchImpl: assert.fail } });
  assert.equal(empty.status, 'ok');
  assert.equal(empty.attemptedPages, 0);
});

test('the local launcher skips network work for a complete month, sanitizes failures and honors the lock', async t => {
  const base = await mkdtemp(join(tmpdir(), 'seo-monthly-launcher-test-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const state = join(base, '.config', 'frontaliere', 'seo-monthly-query-gaps');
  const scripts = join(base, '.local', 'bin');
  await mkdir(state, { recursive: true, mode: 0o700 });
  await mkdir(scripts, { recursive: true });
  await writeFile(join(scripts, 'git'), "#!/bin/sh\necho 'PRIVATE CANARY' >&2\nexit 4\n", { mode: 0o700 });
  const shell = fileURLToPath(new URL('../scripts/seo-monthly-query-gaps-local.sh', import.meta.url));
  const run = (...options) => promisify(execFile)('/bin/bash', [shell, base,
    ...(options.length ? options : ['--automatic', '2026-12-26'])], { env: { ...process.env, HOME: base } });
  await assert.rejects(run(), error => error.code === 4 && !error.stdout && !error.stderr);
  assert.match(await readFile(join(state, 'status-scheduled.txt'), 'utf8'),
    /^retryable_runner \d{4}-\d{2}-\d{2}T[0-9:]+Z git_fetch_main_failed\n$/);

  const lock = spawn('python3', ['-u', '-c', "import fcntl,sys; f=open(sys.argv[1]); fcntl.flock(f,fcntl.LOCK_EX); print('locked'); sys.stdin.read()", join(state, '.lock')]);
  const closed = once(lock, 'close');
  try {
    const ready = await Promise.race([once(lock.stdout, 'data'), closed]);
    assert.match(String(ready[0]), /locked/);
    await assert.rejects(run(), error => error.code === 75 && !error.stdout && !error.stderr);
    assert.match(await readFile(join(state, 'lock-status.txt'), 'utf8'), /^lock_busy \d{4}-\d{2}-\d{2}T[0-9:]+Z\n$/);
  } finally {
    lock.stdin.end();
    await closed;
  }
  const month = '2026-12';
  const timestamp = nominalMonthlyDate(month + '-25');
  const statusPath = join(state, 'status-scheduled.txt');
  const complete = 'complete 2026-12-25T08:00:00Z\n';
  await writeFile(statusPath, complete);
  const reportPath = join(state, month + '.json');
  const report = { month, status: 'ok', runCreatedAt: timestamp };
  await writeFile(reportPath, JSON.stringify(report), { mode: 0o600 });
  const receiptPath = join(state, month + '-ricevuta.json');
  await writeFile(receiptPath, JSON.stringify({ month, timestamp, commentId: '42' }), { mode: 0o600 });
  await run();
  // Guards the `|| exit 1` only where /bin/bash is 3.2 (macOS): bash 5 in CI exits on the failed `[[ ]]` by itself.
  await assert.rejects(run('--scheduled', 'not-a-date'), { code: 1 });
  await run('--scheduled', '2026-12-29');
  assert.equal(await readFile(statusPath, 'utf8'), complete);
  await assert.rejects(run('--dry-run', '2026-12-26'), error => error.code === 4 && !error.stdout && !error.stderr);
  assert.equal(await readFile(statusPath, 'utf8'), complete);
  for (const invalid of ['NaN', 'Infinity', '-Infinity']) {
    await writeFile(reportPath, JSON.stringify({ ...report, pages: ['CONSTANT'] }).replace('"CONSTANT"', invalid));
    await assert.rejects(run(), error => error.code === 4 && !error.stdout && !error.stderr);
    assert.match(await readFile(statusPath, 'utf8'), /^retryable_runner /);
  }
  await writeFile(reportPath, JSON.stringify(report));
  for (const commentId of [42, true]) {
    await writeFile(receiptPath, JSON.stringify({ month, timestamp, commentId }));
    await assert.rejects(run(), error => error.code === 4 && !error.stdout && !error.stderr);
  }
  await writeFile(receiptPath, JSON.stringify({ month, timestamp, commentId: '42' }));
  await chmod(receiptPath, 0o644);
  await assert.rejects(run(), error => error.code === 4 && !error.stdout && !error.stderr);
});

const runtimeManifest = 'scripts/seo-monthly-query-gaps.files';

test('the runtime manifest holds every file the runner loads', async t => {
  const runtime = await mkdtemp(join(tmpdir(), 'seo-monthly-runtime-test-'));
  t.after(() => rm(runtime, { recursive: true, force: true }));
  const root = fileURLToPath(new URL('..', import.meta.url));
  const paths = (await readFile(join(root, runtimeManifest), 'utf8')).trim().split('\n');
  for (const path of paths) {
    await mkdir(join(runtime, dirname(path)), { recursive: true });
    if ((await lstat(join(root, path))).isSymbolicLink()) await symlink(await readlink(join(root, path)), join(runtime, path));
    else await copyFile(join(root, path), join(runtime, path));
  }
  // A pull request that only changes one of these files must still run this test.
  const workflow = await readFile(join(root, '.github/workflows/seo-monthly-query-gaps.yml'), 'utf8');
  assert.deepEqual(paths.filter(path => !workflow.includes(`'${path}'`) && !path.startsWith('scripts/seo-monthly-')), []);
  await symlink(join(root, 'node_modules'), join(runtime, 'node_modules'));
  // A static import or a module-level data read outside the list makes this import fail.
  await promisify(execFile)(process.execPath, ['--input-type=module', '-e',
    `await import(${JSON.stringify(pathToFileURL(join(runtime, 'scripts/seo-monthly-query-gaps.mjs')).href)})`]);
});

/** A real blob:none clone of a repository holding `files`, and the launcher that runs a dry run on it. */
async function partialClone(t, files, links = {}) {
  const base = await mkdtemp(join(tmpdir(), 'seo-monthly-partial-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  // A hook that runs this test exports GIT_DIR and friends, which would point these commands at the real repository.
  const env = { ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_'))),
    HOME: base, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', GIT_TRACE2_EVENT: join(base, 'trace') };
  const exec = (command, args) => promisify(execFile)(command, args, { env });
  const git = async (directory, ...args) => (await exec('git', ['-C', directory, ...args])).stdout.trim();

  const origin = join(base, 'origin');
  for (const [path, content] of Object.entries(files)) {
    await mkdir(join(origin, dirname(path)), { recursive: true });
    await writeFile(join(origin, path), content);
  }
  for (const [path, target] of Object.entries(links)) {
    await mkdir(join(origin, dirname(path)), { recursive: true });
    await symlink(target, join(origin, path));
  }
  await git(origin, 'init', '--quiet', '--initial-branch=main');
  await git(origin, 'config', 'uploadpack.allowFilter', 'true');
  await git(origin, 'config', 'uploadpack.allowAnySHA1InWant', 'true');
  await git(origin, 'add', '.');
  await git(origin, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--quiet', '-m', 'fixture');

  const repo = join(base, 'frontaliere-si-o-no');
  await exec('git', ['clone', '--quiet', '--no-checkout', '--filter=blob:none', 'file://' + origin, repo]);
  await mkdir(join(base, '.config', 'frontaliere'), { recursive: true });
  await mkdir(join(base, '.local', 'bin'), { recursive: true });
  await symlink(process.execPath, join(base, '.local', 'bin', 'node'));
  await mkdir(join(base, 'bin'));
  await writeFile(join(base, 'bin', 'rc-loader-closure.mjs'), '');
  await writeFile(join(base, 'bin', 'rc-env.sh'), ':\n');
  const launcher = fileURLToPath(new URL('../scripts/seo-monthly-query-gaps-local.sh', import.meta.url));
  const state = join(base, '.config', 'frontaliere', 'seo-monthly-query-gaps');
  return { base, origin, repo, state, git, run: () => exec('/bin/bash', [launcher, base, '--dry-run']) };
}

const runnerFixture = {
  'scripts/seo-monthly-query-gaps.mjs': `import { writeFileSync } from 'node:fs';
import { marker } from './lib/linked.mjs';
writeFileSync(process.env.HOME + '/ran.json', JSON.stringify({ marker }));
`,
  'shared/linked.mjs': "export { marker } from './sibling.mjs';\n",
  'shared/sibling.mjs': "export const marker = 'from main';\n",
  'data/unrelated.txt': 'blob che il launcher non deve scaricare',
};
const runnerLinks = { 'scripts/lib/linked.mjs': '../../shared/linked.mjs' };
const runnerList = ['scripts/seo-monthly-query-gaps.mjs', 'scripts/lib/linked.mjs', 'shared/linked.mjs', 'shared/sibling.mjs'];

test('launcher gets the listed files of origin/main in one fetch and leaves every other blob on the remote', async t => {
  const files = { ...runnerFixture, [runtimeManifest]: runnerList.join('\n') + '\n' };
  const { base, origin, repo, state, git, run } = await partialClone(t, files, runnerLinks);
  await run();
  assert.deepEqual(JSON.parse(await readFile(join(base, 'ran.json'))), { marker: 'from main' });
  assert.match(await readFile(join(state, 'status-dry.txt'), 'utf8'), /^complete \S+\n$/);
  assert.deepEqual((await readdir(state)).filter(name => name.startsWith('runtime.')), []);
  const missing = (await git(repo, 'rev-list', '--objects', '--missing=print', 'origin/main'))
    .split('\n').filter(line => line.startsWith('?')).map(line => line.slice(1));
  assert.deepEqual(missing, [await git(origin, 'rev-parse', 'main:data/unrelated.txt')]);
  // One upload-pack for the ref, one for the manifest and one for all the listed blobs: never one per file.
  const trace = await readFile(join(base, 'trace'), 'utf8');
  const fetches = trace.split('\n').filter(line => line.includes('"event":"child_start"') && line.includes('git-upload-pack'));
  assert.ok(fetches.length <= 4, `too many round trips: ${fetches.length}`);
});

test('launcher names the file it could not find, since its output goes to /dev/null', async t => {
  const absent = 'shared/sibling.mjs';
  const { [absent]: _, ...rest } = runnerFixture;
  const { base, state, git, origin, run } = await partialClone(t,
    { ...rest, [runtimeManifest]: runnerList.join('\n') + '\n' }, runnerLinks);
  await assert.rejects(run());
  const revision = await git(origin, 'rev-parse', 'main');
  assert.match(await readFile(join(state, 'status-dry.txt'), 'utf8'),
    new RegExp(`^retryable_runner \\S+ missing_file ${revision}:${absent}\n$`));
  await assert.rejects(readFile(join(base, 'ran.json')), { code: 'ENOENT' });
  assert.deepEqual((await readdir(state)).filter(name => name.startsWith('runtime.')), []);
});

test('launcher names the step that failed in the status file', async t => {
  const listed = { ...runnerFixture, [runtimeManifest]: runnerList.join('\n') + '\n' };
  // $HOME/.local/bin leads the launcher PATH: this git fails on `marker` and hands everything else to the real one.
  const failGit = (base, marker) => writeFile(join(base, '.local', 'bin', 'git'),
    `#!/bin/sh\ncase " $* " in *" ${marker} "*) exit 128 ;; esac\nPATH=\${PATH#*:}\nexec git "$@"\n`, { mode: 0o700 });
  const failCatFile = path => async ({ base, origin, git }) => failGit(base, `cat-file blob ${await git(origin, 'rev-parse', `main:${path}`)}`);
  const cases = [
    { name: 'manifest absent from main', files: runnerFixture,
      detail: revision => `git_show_failed ${revision}:${runtimeManifest}` },
    { name: 'path outside the runtime', files: { ...listed, [runtimeManifest]: 'scripts/seo-monthly-query-gaps.mjs\n../x\n' },
      detail: revision => `invalid_path ${revision} line 2` },
    { name: 'ls-tree fails', files: listed, arrange: ({ base }) => failGit(base, 'ls-tree'),
      detail: revision => `git_ls_tree_failed ${revision}` },
    { name: 'listed blob gone from the remote', files: listed,
      arrange: async ({ origin, git }) => {
        const blob = await git(origin, 'rev-parse', 'main:shared/sibling.mjs');
        await rm(join(origin, '.git', 'objects', blob.slice(0, 2), blob.slice(2)));
      },
      detail: revision => `git_fetch_blobs_failed ${revision}` },
    { name: 'cat-file fails on a file', files: listed, arrange: failCatFile('shared/sibling.mjs'),
      detail: revision => `git_cat_file_failed ${revision}:shared/sibling.mjs` },
    { name: 'cat-file fails on a symlink', files: listed, arrange: failCatFile('scripts/lib/linked.mjs'),
      detail: revision => `git_cat_file_failed ${revision}:scripts/lib/linked.mjs` },
  ];
  for (const { name, files, arrange, detail } of cases) {
    await t.test(name, async sub => {
      const clone = await partialClone(sub, files, runnerLinks);
      const revision = await clone.git(clone.origin, 'rev-parse', 'main');
      await arrange?.(clone);
      await assert.rejects(clone.run());
      const status = await readFile(join(clone.state, 'status-dry.txt'), 'utf8');
      assert.match(status, /^retryable_runner \S+ /);
      assert.equal(status.split(' ').slice(2).join(' '), `${detail(revision)}\n`);
      await assert.rejects(readFile(join(clone.base, 'ran.json')), { code: 'ENOENT' });
      assert.deepEqual((await readdir(clone.state)).filter(entry => entry.startsWith('runtime.')), []);
    });
  }
});
