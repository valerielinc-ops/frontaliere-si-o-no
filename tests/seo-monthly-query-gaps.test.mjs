import assert from 'node:assert/strict';
import { chmod, lstat, mkdtemp, readFile, readdir, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { auditQueryRows, collectMonthlyQueryGaps, extractCentralText, groupQueryRows } from '../scripts/lib/seo-monthly-query-gaps.mjs';
import { formatMonthlyComment, publishMonthlySummary, runMonthly } from '../scripts/seo-monthly-query-gaps.mjs';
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
    month, status: 'ok', window: { start: day, end: day }, returnedRows: 1,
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
  await assert.rejects(runMonthly({ ...input, scheduled: true }), /Risposta persa/);
  assert.equal(await runMonthly({ ...input, scheduled: true }), 'scheduled');
  assert.equal(reads, 2);
  assert.equal(posts, 1);
  const files = await readdir(directory);
  assert.equal(files.length, 2);
  for (const name of files) {
    const path = join(directory, name);
    assert.equal((await lstat(path)).mode & 0o777, 0o600);
    assert.deepEqual(JSON.parse(await readFile(path, 'utf8')).pages, [sensitive]);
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
  const createdAt = new Date().toISOString();
  const month = createdAt.slice(0, 7);
  const status = await runMonthly({
    directory: join(base, 'private'), createdAt, scheduled: true,
    collect: async () => ({ status: 'inconcludente', month }),
    publish: assert.fail,
  });
  assert.equal(status, 'incomplete');
  const files = await readdir(join(base, 'private'));
  assert.equal(files.length, 1);
  assert.match(files[0], /-diagnosi-/);
});
