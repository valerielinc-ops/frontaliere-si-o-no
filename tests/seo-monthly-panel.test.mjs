import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import test from 'node:test';
import { extractPanel, inspectExport, isOwnUrl, PANEL_PROMPTS, readGridObservations, summarizePanel } from '../scripts/chatgpt-fanout.mjs';
import { collectMonth, issueBody, monthPeriod, scheduledPeriod, syncIssue } from '../scripts/seo-monthly-panel.mjs';
import { shiftGscDay } from '../scripts/lib/gsc-final-window.mjs';

const period = monthPeriod('2026-12');
const now = new Date('2027-01-08T06:41:00Z');
const observed = { citations: [{ url: 'https://example.fr/' }], search_results: [{ url: 'https://cdn.frontaliereticino.ch/' }] };

test('the three triggers and retries share a single complete calendar month', () => {
  for (const day of ['08', '09', '10']) assert.deepEqual(scheduledPeriod('2027-01-' + day + 'T06:41:00Z'), period);
  assert.equal(monthPeriod('2028-02').end, '2028-02-29');
  assert.throws(() => monthPeriod('2026-13'));
  assert.throws(() => scheduledPeriod('2027-01-11T06:41:00Z'));
});

test('only exact hosts and real subdomains count, and citations differ from retrieval', () => {
  assert.equal(isOwnUrl('https://frontaliereticino.ch/'), true);
  assert.equal(isOwnUrl('https://www.frontaliereticino.ch/'), true);
  assert.equal(isOwnUrl('https://fakefrontaliereticino.ch/'), false);
  assert.equal(isOwnUrl('https://frontaliereticino.ch.attacker.example/'), false);
  assert.equal(inspectExport(JSON.stringify(observed)).status, 'recuperato');
  assert.equal(inspectExport(JSON.stringify({ citations: [], short_videos: [] })).status, 'osservato_senza_riscontro');
  assert.equal(inspectExport(JSON.stringify({ citations: null })).status, 'non_osservabile');
  assert.equal(inspectExport(JSON.stringify([{ file: '01.json', citations: observed.citations }])).status, 'non_osservabile');
});

test('citations ignore assets and preserve supported retrieval destinations', () => {
  const own = 'https://frontaliereticino.ch/';
  const thirdParty = 'https://example.ch/article/';
  const response = {
    annotations: { citations: [{ url: thirdParty, favicon: own, thumbnail: { url: own },
      description: own, items: [{ type: 'image', url: own }] }] },
    search_result_groups: [{ entries: [{ source_url: own }, { image: { url: own } }], results: [{ uri: thirdParty }] }],
    sources: ['https://cdn.frontaliereticino.ch/source/'],
  };
  const inspected = inspectExport(JSON.stringify(response));
  assert.equal(inspected.status, 'recuperato');
  assert.deepEqual(inspected.cited, [thirdParty]);
  assert.deepEqual(inspected.retrieved, [own, thirdParty, 'https://cdn.frontaliereticino.ch/source/']);
  assert.equal(inspectExport(JSON.stringify({ citations: [{ link: own }] })).status, 'citato');
});

test('asset nodes in the content tree cannot contribute citations or retrieved links', () => {
  const ours = 'https://frontaliereticino.ch/';
  const external = 'https://example.ch/article/';
  const assets = [
    { content_type: 'image_asset_pointer', metadata: { citations: [{ url: ours }] } },
    { type: 'thumbnail', metadata: { search_results: [{ url: ours }] } },
  ];
  const inspect = parts => inspectExport(JSON.stringify({ message: { author: { role: 'assistant' },
    content: { content_type: 'multimodal_text', parts } } }));
  const unavailable = inspect(assets);
  assert.equal(unavailable.status, 'non_osservabile');
  assert.deepEqual(unavailable.cited, []);
  assert.deepEqual(unavailable.retrieved, []);
  const valid = inspect([...assets, { type: 'text', metadata: {
    sources: [{ url: external }], short_videos: [{ type: 'thumbnail' }],
  } }]);
  assert.equal(valid.status, 'osservato_senza_riscontro');
  assert.deepEqual(valid.retrieved, [external]);
  assert.deepEqual(valid.cited, []);
  assert.equal(valid.shortVideos, true);
});

test('MIME asset types are excluded while textual responses retain their destinations', () => {
  const ours = 'https://frontaliereticino.ch/guide/';
  const cited = 'https://example.ch/textual-citation/';
  const retrieved = 'https://example.ch/textual-retrieval/';
  const report = inspectExport(JSON.stringify({ content: { content_type: 'text/plain', parts: [
    { content_type: 'video/mp4', metadata: { sources: [{ url: ours }] } },
    { type: 'Audio/MPEG', metadata: { citations: [{ url: ours }] } },
    { content_type: 'text/html', metadata: {
      citations: [{ type: 'image/png', url: ours }, { type: 'text/html', url: cited }],
      sources: [{ type: 'text/plain', url: retrieved }],
    } },
  ] } }));
  assert.equal(report.status, 'osservato_senza_riscontro');
  assert.deepEqual(report.cited, [cited]);
  assert.deepEqual(report.retrieved, [retrieved, cited]);
});

test('short video visibility is independent of the citation observation', () => {
  const fanout = [
    { id: '01', ...inspectExport(JSON.stringify({ short_videos: [{ url: 'https://example.ch/video/' }] })) },
    { id: '02', ...inspectExport(JSON.stringify({ short_videos: [] })) },
    { id: '03', ...inspectExport(JSON.stringify({})) },
  ];
  assert.deepEqual(fanout.map(row => row.shortVideos), [true, false, null]);
  assert.ok(fanout.every(row => row.status === 'non_osservabile'));
  assert.deepEqual(summarizePanel(fanout).chatgpt, {
    attesi: 20, osservati: 0, citati: 0, videoBreviOsservabili: 2, videoBreviPresenti: 1,
  });
  const manual = [
    { id: '01', engine: 'chatgpt', shortVideos: false },
    { id: '03', engine: 'chatgpt', cited: true, shortVideos: true },
  ];
  assert.deepEqual(summarizePanel(fanout, manual).chatgpt, {
    attesi: 20, osservati: 1, citati: 1, videoBreviOsservabili: 3, videoBreviPresenti: 1,
  });
});

test('the active conversation branch and its latest visible response determine the observation', () => {
  const node = (parent, role, metadata) => ({ parent, message: { author: { role }, metadata } });
  const own = 'https://frontaliereticino.ch/';
  const conversation = { mapping: {
    start: node(null, 'user'),
    initial: node('start', 'assistant', { citations: [{ url: own }] }),
    retry: node('start', 'assistant', { citations: [{ url: own }] }),
    secondPrompt: node('initial', 'user'),
    browse: node('secondPrompt', 'tool', { citations: [{ url: own }] }),
    selected: node('browse', 'assistant', { citations: [{ url: 'https://example.ch/article/' }] }),
    inactive: node('browse', 'assistant', { citations: [{ url: own }] }),
    hidden: node('selected', 'assistant', { citations: [{ url: own }], is_visually_hidden_from_conversation: true }),
  }, current_node: 'hidden' };
  const result = inspectExport(JSON.stringify(conversation));
  assert.equal(result.status, 'recuperato');
  assert.deepEqual(result.cited, ['https://example.ch/article/']);
  assert.equal(inspectExport(JSON.stringify({ ...conversation, current_node: 'unknown' })).status, 'non_osservabile');
  assert.equal(inspectExport(JSON.stringify({ mapping: conversation.mapping })).status, 'non_osservabile');
  assert.equal(inspectExport(JSON.stringify({ ...conversation, current_node: 'secondPrompt' })).status, 'non_osservabile');
});

test('SSE and mapping recover the same tool URLs from the selected assistant turn', () => {
  const ours = 'https://frontaliereticino.ch/guida/';
  const external = 'https://example.ch/article/';
  const messages = [
    { author: { role: 'user' } },
    { author: { role: 'tool' }, metadata: { sources: [{ url: 'https://example.ch/previous/' }] } },
    { author: { role: 'assistant' }, metadata: { citations: [] } },
    { author: { role: 'user' } },
    { author: { role: 'tool' }, metadata: { sources: [{ url: ours }] } },
    { author: { role: 'assistant' }, metadata: { citations: [{ url: external }] } },
  ];
  const mapping = Object.fromEntries(messages.map((message, index) =>
    [String(index), { parent: index ? String(index - 1) : null, message }]));
  mapping.inactive = { parent: '4', message: {
    author: { role: 'assistant' }, metadata: { citations: [{ url: ours }] },
  } };
  const conversation = inspectExport(JSON.stringify({ mapping, current_node: '5' }));
  const sse = inspectExport(messages.map(message => 'data: ' + JSON.stringify({ message })).join('\n') + '\ndata: [DONE]');
  assert.deepEqual(sse, conversation);
  assert.equal(sse.status, 'recuperato');
  assert.deepEqual(sse.cited, [external]);
  assert.deepEqual(sse.retrieved, [ours, external]);
});

test('a renamed report cannot enter the export rows even if it contains link-bearing nested data', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'e5-aggregate-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const content = JSON.stringify({ schema: 'e5-local-report',
    fanout: [{ citations: [{ url: 'https://frontaliereticino.ch/' }] }] });
  await writeFile(join(directory, '01.json'), content);
  assert.equal(inspectExport(content).status, 'non_osservabile');
  const [first] = await extractPanel(directory);
  assert.deepEqual(first, { id: '01', status: 'non_osservabile', reason: 'export_non_riconosciuto' });
});

test('twenty named exports and sixty human observations produce all 80 cells', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'e5-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await writeFile(join(directory, 'aggregato.json'), '[{"cited":["https://frontaliereticino.ch/"]}]');
  for (const [id] of PANEL_PROMPTS) {
    const response = JSON.stringify({ citations: [{ url: 'https://frontaliereticino.ch/' + id + '/' }],
      short_videos: id === '20' ? ['example'] : [] });
    const file = id === '20' ? [id + '.sse', 'data: ' + response + '\n\ndata: [DONE]\n'] : [id + '.json', response];
    await writeFile(join(directory, file[0]), file[1]);
  }
  const fanout = await extractPanel(directory);
  assert.equal(fanout.length, 20);
  const cells = PANEL_PROMPTS.flatMap(([id, language, prompt]) => ['chatgpt', 'gemini_ai_mode', 'perplexity', 'google_forum_tab'].map(engine =>
    [id, language, '"' + prompt.replaceAll('"', '""') + '"', engine, engine === 'chatgpt' ? '' : 'n', id === '20' ? 's' : 'n'].join(',')));
  const griglia = ['n,lingua,prompt,motore,ci_cita(s/n),video_brevi(s/n)', ...cells].join('\n');
  const totals = summarizePanel(fanout, await readGridObservations(griglia));
  assert.equal(Object.values(totals).reduce((sum, m) => sum + m.osservati, 0), 80);
  assert.equal(totals.chatgpt.citati, 20);
  assert.equal(totals.chatgpt.videoBreviPresenti, 1);
  await writeFile(join(directory, '02.json'), JSON.stringify(JSON.parse(await readFile(join(directory, '01.json'), 'utf8')), null, 2));
  await writeFile(join(directory, '19.sse'), 'data: {}');
  await rm(join(directory, '03.json'));
  const partial = await extractPanel(directory);
  assert.equal(partial[1].reason, 'export_duplicato');
  assert.equal(partial[2].status, 'input_assente');
  assert.equal(partial[18].reason, 'due_export_per_id');
  assert.equal(summarizePanel(partial).chatgpt.osservati, 17);
});

const rows = [];
for (let day = period.start; day <= period.end; day = shiftGscDay(day, 1)) rows.push({ keys: [day] });
const search = async (token, body) => {
  assert.equal(token, 'fixture-token');
  assert.equal(body.startDate, period.start);
  return { complete: true, rows: body.dimensions.length ? rows :
    [{ clicks: 2, impressions: 30, position: 11, raw: 'PRIVATE_GSC' }] };
};
const gaFetch = async (url, options) => {
  assert.match(url, /properties\/524485296:batchRunReports$/);
  const { requests } = JSON.parse(options.body);
  assert.ok(requests.length <= 5);
  for (const req of requests) assert.deepEqual(req.dateRanges, [{ startDate: period.start, endDate: period.end }]);
  return { ok: true, json: async () => ({ reports: requests.map(req => ({
    metricHeaders: [{ name: 'sessions' }], rowCount: 1, rows: [{ metricValues: [{ value: req.dimensionFilter ? '2' : '88' }], raw: 'PRIVATE_GA4' }],
  })) }) };
};
const auth = async () => 'fixture-token';

test('collection exposes only validated aggregate metrics and scopes the calendar and property', async () => {
  const report = await collectMonth(period, { now, auth, search, gaFetch });
  assert.equal(report.gsc.status, 'ok');
  assert.equal(report.ga4.status, 'ok');
  assert.equal(report.gsc.value.property.clicks, 2);
  assert.equal(report.ga4.value.total, 88);
  assert.doesNotMatch(JSON.stringify(report), /PRIVATE|fixture-token/);
  assert.equal(report.ga4.timezone, 'Europe/Zurich');
  assert.equal(report.gsc.timezone, 'America/Los_Angeles');
});

const november = monthPeriod('2026-11');
const gaMetadata = { timeZone: 'Europe/Zurich' };
const gaHeaders = [{ name: 'sessions', type: 'TYPE_INTEGER' }];
const gaRows = number => ({ metadata: gaMetadata, metricHeaders: gaHeaders, rowCount: 1,
  rows: [{ metricValues: [{ value: String(number) }] }] });

async function measureNovemberGa4(makeReports) {
  const batchSizes = [];
  const result = await collectMonth(november, {
    now: new Date('2026-12-08T06:41:00Z'), auth,
    search: async () => ({ complete: false, rows: [] }),
    gaFetch: async (url, options) => {
      assert.match(url, /properties\/524485296:batchRunReports$/);
      const { requests } = JSON.parse(options.body);
      const offset = requests.length === 5 ? 0 : 5;
      for (const request of requests) {
        assert.deepEqual(request.dateRanges, [{ startDate: november.start, endDate: november.end }]);
      }
      batchSizes.push(requests.length);
      const reports = makeReports().slice(offset, offset + requests.length);
      return { ok: true, json: async () => ({ reports }) };
    },
  });
  assert.deepEqual(batchSizes, [5, 2]);
  return result.ga4;
}

test('GA4 November wire responses preserve seven metrics including empty forum and YouTube', async () => {
  const valid = () => [gaRows(100), gaRows(20), gaRows(3), { metadata: gaMetadata },
    gaRows(4), gaRows(5), { metadata: gaMetadata }];
  const expected = { total: 100, chatgpt: 20, chatgptGuideFisco: 3, forum: 0, reddit: 4, linkedin: 5, youtube: 0 };
  const actual = await measureNovemberGa4(valid);
  assert.deepEqual(actual, { status: 'ok', timezone: 'Europe/Zurich', value: expected });
  const explicit = await measureNovemberGa4(() => {
    const reports = valid();
    reports[6] = { metadata: gaMetadata, rows: [], rowCount: 0, metricHeaders: gaHeaders,
      totals: [], minimums: [], maximums: [], dimensionHeaders: [] };
    return reports;
  });
  assert.deepEqual(explicit.value, expected);
});

test('GA4 empty reports fail closed on bad shapes, foreign headers, quality flags or missing totals', async () => {
  const cases = [
    [3, {}], [3, null], [3, { metadata: {} }],
    [3, { metadata: { timeZone: 'UTC' } }],
    [3, { metadata: gaMetadata, rows: {} }],
    [3, { metadata: gaMetadata, rows: null }],
    [3, { metadata: gaMetadata, rows: [], rowCount: 1 }],
    [3, { metadata: gaMetadata, rows: [{ metricValues: [{ value: '0' }] }], rowCount: 0 }],
    [3, { metadata: gaMetadata, metricHeaders: [{ name: 'totalUsers' }] }],
    [3, { metadata: gaMetadata, metricHeaders: [{ name: 'sessions', type: 'TYPE_FLOAT' }] }],
    [3, { metadata: { ...gaMetadata, subjectToThresholding: true } }],
    [3, { metadata: { ...gaMetadata, dataLossFromOtherRow: true } }],
    [3, { metadata: { ...gaMetadata, samplingMetadatas: [{ samplesReadCount: '100', samplingSpaceSize: '1000' }] } }],
    [0, { metadata: gaMetadata, metricHeaders: gaHeaders }],
    [4, { ...gaRows(3), rows: [{ metricValues: [{ value: '3' }, { value: '4' }] }] }],
    ...Object.entries({
      totals: [{ metricValues: [{ value: '9' }] }],
      minimums: [{ metricValues: [{ value: '2' }] }],
      maximums: [{ metricValues: [{ value: '11' }] }],
      dimensionHeaders: [{ name: 'country' }],
    }).flatMap(([key, populated]) => [null, {}, populated].map(value =>
      [3, { metadata: gaMetadata, rowCount: 0, [key]: value }])),
  ];
  for (const [index, invalid] of cases) {
    const outcome = await measureNovemberGa4(() => {
      const reports = Array.from({ length: 7 }, (_, i) => gaRows(i ? 4 : 100));
      reports[index] = invalid;
      return reports;
    });
    assert.deepEqual(outcome, { status: 'unavailable', timezone: 'Europe/Zurich' }, JSON.stringify({ index, invalid }));
  }
});

test('missing GSC days and failed GA4 are unavailable, not zero', async () => {
  const report = await collectMonth(period, { now, auth,
    search: async () => ({ complete: true, rows: rows.slice(1) }),
    gaFetch: async () => ({ ok: false }), });
  assert.equal(report.gsc.status, 'unavailable');
  assert.equal(report.ga4.status, 'unavailable');
  assert.doesNotMatch(JSON.stringify(report), /"value"/);
  assert.equal(summarizePanel([]).chatgpt.osservati, 0);
});

test('malformed GSC final metadata leaves the complete month retryable', async () => {
  for (const firstIncompleteDate of ['zzz', '2027-02-31', 123]) {
    const report = await collectMonth(period, { now, auth, gaFetch, search: async (_token, request) => {
      assert.ok(request.dimensions.length, 'only the two coverage probes are allowed');
      return { complete: true, rows, metadata: request.dataState === 'all' ? { firstIncompleteDate } : null };
    } });
    assert.equal(report.gsc.status, 'unavailable');
    assert.equal(report.ga4.status, 'ok');
  }
});

test('a single dedicated issue survives missing sources, complementary retries and replays', async () => {
  const issues = [];
  const gh = {
    list: async () => issues,
    create: async (title, body) => issues.push({ number: 10, title, body, user: { login: 'github-actions[bot]' } }),
    update: async (number, body) => { assert.equal(number, 10); issues[0].body = body; },
  };
  assert.equal(await syncIssue(period, null, gh), 'created');
  assert.equal(await syncIssue(period, null, gh), 'unchanged');
  assert.equal(issues[0].body.split('\n').filter(line => /^- \d{2} \(/.test(line)).length, 20);
  assert.match(issues[0].body, /scripts\/chatgpt-fanout\.mjs --dir/);
  assert.match(issues[0].body, /Se manca, aggiungi .*video_brevi\(s\/n\)/);
  const report = await collectMonth(period, { now, auth, search, gaFetch });
  const onlyGsc = { ...report, ga4: { status: 'unavailable', timezone: report.ga4.timezone } };
  const onlyGa4 = { ...report, gsc: { status: 'unavailable', timezone: report.gsc.timezone } };
  assert.equal(await syncIssue(period, onlyGsc, gh), 'updated');
  assert.match(issues[0].body, /GA4 non disponibile/);
  assert.equal(await syncIssue(period, onlyGa4, gh), 'updated');
  assert.match(issues[0].body, /seo-e5:complete/);
  assert.equal(await syncIssue(period, onlyGsc, gh), 'complete');
  assert.equal(issues.length, 1);
  assert.throws(() => issueBody(period, { ...report, month: '2026-11' }));
  assert.doesNotMatch(issues[0].body, /PRIVATE|fixture-token/);
});

test('manual dry can run without credentials and cannot enter scheduled write mode', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'e5-dry-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const out = join(directory, 'report.json');
  const env = { PATH: directory, GITHUB_EVENT_NAME: 'workflow_dispatch',
    GITHUB_REPOSITORY: 'valerielinc-ops/frontaliere-si-o-no' };
  const run = (...args) => execFileSync(process.execPath, ['scripts/seo-monthly-panel.mjs', ...args], { env, stdio: 'pipe' });
  run('--dry-run', '--month', period.month, '--out', out);
  const report = JSON.parse(await readFile(out, 'utf8'));
  assert.equal(report.gsc.status, 'unavailable');
  assert.equal(report.ga4.status, 'unavailable');
  assert.throws(() => run('--dry-run', '--month', period.month, '--remind'));
  assert.throws(() => run('--created-at', now.toISOString(), '--deliver', '--report', out));
});
