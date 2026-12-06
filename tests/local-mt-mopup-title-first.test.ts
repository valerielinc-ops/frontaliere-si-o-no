import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { countListItems } from '../scripts/lib/translation-quality.mjs';
import { buildMopupRequest, classifyMopupStructure, orderMopupRequestsTitleFirst } from '../scripts/local-mt-mopup.mjs';

/**
 * The Argos mop-up batch puts every title before every description.
 *
 * The worker (scripts/local-mt-translate.py) translates units in the order it
 * reads them and a timeout kill keeps only the requests already complete. With
 * the batch built job by job, a title (one unit) and its description (~9 units
 * on average) alternated, so on a saturated run the titles of most selected
 * jobs never started: translate-pending 36779310211 (2026-10-01) killed the
 * worker at 150 minutes with 4,749 of 16,990 requests done.
 *
 * The second block runs the REAL worker with a fake Argos engine (the package
 * is not installed here, as in tests/python/local_mt_translate_sentinel_test.py)
 * to pin the premise both ways: request order is translation order, so the
 * title-first batch reaches every title before any description unit, and the
 * job-by-job batch does not.
 */

type Field = 'title' | 'description';
interface Slot { job: string; locale: string; field: Field; text: string }

const SLOTS: Slot[] = [
  { job: 'a', locale: 'it', field: 'title', text: 'Lagermitarbeiter 100%' },
  { job: 'a', locale: 'it', field: 'description', text: 'Ihre Aufgaben\n- Kommissionieren\n- Verpacken\n- Inventur' },
  { job: 'b', locale: 'it', field: 'title', text: 'Pflegefachmann HF' },
  { job: 'b', locale: 'it', field: 'description', text: 'Wir bieten\n- Weiterbildung\n- Teamarbeit' },
  { job: 'c', locale: 'en', field: 'description', text: 'Ihr Profil\n- Erfahrung\n- Deutsch' },
  { job: 'c', locale: 'en', field: 'title', text: 'Elektroinstallateur EFZ' },
];

function buildBatch(slots: Slot[]) {
  const fields = new Map<string, Field>();
  const requests = slots.map((slot, index) => {
    const id = `r${index}`;
    fields.set(id, slot.field);
    return buildMopupRequest({ id, text: slot.text, from: 'de', to: slot.locale, field: slot.field }).request;
  });
  return { requests, fieldOf: (r: { id: string }) => fields.get(r.id) };
}

describe('orderMopupRequestsTitleFirst()', () => {
  it('puts every title before every description and keeps the traffic order inside each group', () => {
    const { requests, fieldOf } = buildBatch(SLOTS);
    const ordered = orderMopupRequestsTitleFirst(requests, fieldOf);

    expect(ordered.map((r: { id: string }) => r.id)).toEqual(['r0', 'r2', 'r5', 'r1', 'r3', 'r4']);
  });

  it('puts source-copy descriptions before titles so the free repair lane reaches them first', () => {
    const { requests, fieldOf } = buildBatch(SLOTS);
    const ordered = orderMopupRequestsTitleFirst(
      requests,
      fieldOf,
      undefined,
      (r: { id: string }) => r.id === 'r1',
    );

    expect(ordered.map((r: { id: string }) => r.id)).toEqual(['r1', 'r0', 'r2', 'r5', 'r3', 'r4']);
  });

  it('neither drops nor duplicates a request and returns the same objects', () => {
    const { requests, fieldOf } = buildBatch(SLOTS);
    const ordered = orderMopupRequestsTitleFirst(requests, fieldOf);

    expect(ordered).toHaveLength(requests.length);
    expect(new Set(ordered)).toEqual(new Set(requests));
  });

  it('keeps a request with an unknown field behind the titles instead of dropping it', () => {
    const requests = [{ id: 'x' }, { id: 't' }];
    const ordered = orderMopupRequestsTitleFirst(requests, (r: { id: string }) => (r.id === 't' ? 'title' : undefined));

    expect(ordered.map((r: { id: string }) => r.id)).toEqual(['t', 'x']);
  });

  it('leaves an empty batch empty', () => {
    expect(orderMopupRequestsTitleFirst([], () => 'title')).toEqual([]);
  });

  it('is the order main() hands to the worker', () => {
    // main() reads fixed repo paths, so it cannot run on fixtures here; the
    // same source-level check the CLI-flag guard in
    // tests/translation-protected-tokens.test.ts uses.
    const source = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'local-mt-mopup.mjs'), 'utf8');
    expect(source).toMatch(/const orderedRequests = orderMopupRequestsTitleFirst\(\s*requests,\s*\(r\) => targets\.get\(r\.id\)\?\.field,\s*\(r\) => targets\.get\(r\.id\)\?\.overwrite === true,\s*\(r\) => targets\.get\(r\.id\)\?\.sourceCopyDescription === true,\s*\);/);
    expect(source).toMatch(/const jsonl = orderedRequests\.map\(\(r\) => JSON\.stringify\(r\)\)/);
  });
});

/**
 * Runs translate_stream() of the real worker with LOCAL_MT_WORKERS=1 and a fake
 * `argostranslate.translate` that flattens inline delimiters and records
 * every text it is asked for, excluding warm-up calls ("test").
 */
function runArgosWorker(requests: Array<{ id: string }>): {
  calls: string[];
  responses: Array<{ id: string; text?: string }>;
} {
  const worker = path.join(__dirname, '..', 'scripts', 'local-mt-translate.py');
  const program = `
import importlib.util, io, json, sys, types
seen = []
def fake(text, frm, to):
    seen.append(text)
    return "[" + to + "] " + text.replace(" - ", ", ").replace(" 1) ", ": ").replace(" 2) ", ", ")
mod_t = types.ModuleType("argostranslate.translate")
mod_t.translate = fake
sys.modules["argostranslate"] = types.ModuleType("argostranslate")
sys.modules["argostranslate.translate"] = mod_t
spec = importlib.util.spec_from_file_location("local_mt_translate", sys.argv[1])
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
real_stdout = sys.stdout
output = io.StringIO()
sys.stdout = output
mod.translate_stream()
sys.stdout = real_stdout
print(json.dumps({
    "calls": [s for s in seen if s != "test"],
    "responses": [json.loads(row) for row in output.getvalue().splitlines()],
}))
`;
  const proc = spawnSync('python3', ['-c', program, worker], {
    input: requests.map((r) => JSON.stringify(r)).join('\n') + '\n',
    encoding: 'utf-8',
    env: { ...process.env, LOCAL_MT_WORKERS: '1' },
  });
  if (proc.error) throw new Error(`failed to spawn python3: ${proc.error.message}`);
  expect(proc.status, `stderr:\n${proc.stderr}`).toBe(0);
  return JSON.parse(proc.stdout.trim().split('\n').pop() || '[]');
}

describe('local-mt-translate.py translates in request order', () => {
  const titleTexts = SLOTS.filter((s) => s.field === 'title').map((s) => s.text);
  const isTitleUnit = (text: string) => titleTexts.some((t) => text.startsWith(t.split(' ')[0]));

  it('reaches every title before any description unit when the batch is title-first', () => {
    const { requests, fieldOf } = buildBatch(SLOTS);
    const { calls } = runArgosWorker(orderMopupRequestsTitleFirst(requests, fieldOf));

    expect(calls.length).toBeGreaterThan(titleTexts.length);
    const firstDescription = calls.findIndex((text) => !isTitleUnit(text));
    expect(calls.slice(0, firstDescription).filter(isTitleUnit)).toHaveLength(titleTexts.length);
    expect(calls.slice(firstDescription).some(isTitleUnit)).toBe(false);
  });

  it('interleaves titles behind description units when the batch is built job by job', () => {
    const { requests } = buildBatch(SLOTS);
    const { calls } = runArgosWorker(requests);

    const lastTitle = calls.map(isTitleUnit).lastIndexOf(true);
    const firstDescription = calls.findIndex((text) => !isTitleUnit(text));
    expect(firstDescription).toBeLessThan(lastTitle);
  });
});

describe('Argos description structure', () => {
  it('passes the source list through request preparation, the Python worker and the write guard', () => {
    const source = [
      '• Aufgaben im Service für unseren Auftraggeber',
      'Tätigkeiten - Störungsanalyse an Maschinen - Wartungen von Anlagen - Individuelle Trainings für Kunden',
      '',
      'Wir bieten dir ein kollegiales Team, moderne Arbeitsplätze und ein vielseitiges Aufgabengebiet.',
    ].join('\n');
    const { request, protectedTokens } = buildMopupRequest({ id: 'list', text: source, from: 'de', to: 'it', field: 'description' });
    const { calls, responses } = runArgosWorker([request, { ...request, id: 'old', text: source }]);
    const job = { sourceLang: 'de', description: source, descriptionByLocale: { de: source, it: source } };
    const classify = (id: string) => classifyMopupStructure({
      job, locale: 'it', field: 'description', rawText: responses.find((row) => row.id === id)?.text, protectedTokens,
    });

    expect(countListItems(source)).toBe(4);
    expect(calls).toContain('Störungsanalyse an Maschinen');
    expect(classify('old').decision).toBe('skip:structure-flattened');
    const result = classify('list');
    expect(result.decision).toBe('write');
    expect(countListItems(result.incoming)).toBe(4);
    expect(result.sourceText).toBe(source);
  });

  it('retains numbered entries and leaves HTML and ordinary hyphens intact', () => {
    const prose = 'Bouchère - Boucher / Charcutière - Charcutier avec expérience en magasin.';
    const html = '<p>Programme : 1) Analyser 2) Réparer</p><ul><li>Contrôler</li></ul>';
    const prepare = (text: string) => buildMopupRequest({ id: 'list', text, from: 'de', to: 'it', field: 'description' }).request;
    expect(prepare(prose).text).toBe(prose);
    expect(prepare(html).text).toBe(html);
    for (const delimiter of [')', '.']) {
      const prepared = prepare('Ablauf: 1' + delimiter + ' Anlagen testen 2' + delimiter + ' Berichte schreiben');
      expect(prepared.text).toBe('Ablauf:\n1' + delimiter + ' Anlagen testen\n2' + delimiter + ' Berichte schreiben');
      const { responses } = runArgosWorker([prepared]);
      expect(countListItems(responses[0].text)).toBe(2);
    }
  });

  it.each([
    ['1. Alpha 2. Beta', '1. Alpha\n2. Beta'],
    ['3) Anlagen testen 4) Berichte schreiben', '3) Anlagen testen\n4) Berichte schreiben'],
    ['Requisiti: 3. Alpha 4. Beta', 'Requisiti:\n3. Alpha\n4. Beta'],
  ])('expands exactly two numbered entries in %s', (source, expected) => {
    const { request } = buildMopupRequest({ id: 'list', text: source, from: 'de', to: 'it', field: 'description' });
    expect(request.text).toBe(expected);
    expect(countListItems(source)).toBe(2);
    expect(countListItems(runArgosWorker([request]).responses[0].text)).toBe(2);
  });

  it('passes a numbered list with a month-based compound to Argos as separate entries', () => {
    const source = 'Plan: 1. Vorbereitung 2. März-Launch 3. Abschluss';
    const { request } = buildMopupRequest({ id: 'list', text: source, from: 'de', to: 'it', field: 'description' });
    expect(request.text).toBe('Plan:\n1. Vorbereitung\n2. März-Launch\n3. Abschluss');
    expect(countListItems(source)).toBe(3);
    const { calls, responses } = runArgosWorker([request]);
    expect(calls).toEqual(['Plan:', 'Vorbereitung', 'März-Launch', 'Abschluss']);
    expect(countListItems(responses[0].text)).toBe(3);
  });

  it.each([
    'Termine: 1. bis einschließlich 2. Dezember',
    '1. Dezember bis 2. Januar',
    'Termine: 3. Dezember bis 4. Januar',
  ])('keeps the ordinal date range %s inline', (source) => {
    const { request } = buildMopupRequest({ id: 'list', text: source, from: 'de', to: 'it', field: 'description' });
    expect(request.text).toBe(source);
  });

  it.each([
    'Termine: 1. Januar (Frist Ende) und 2. Februar (Beginn)',
    'Termine: 3. Dezember im Betrieb und 4. Januar im Büro',
    'Termine: 1. Januar, Frist Ende, und 2. Februar, Beginn',
  ])('passes annotated dates to Argos as one translation unit: %s', (source) => {
    const { request } = buildMopupRequest({ id: 'dates', text: source, from: 'de', to: 'it', field: 'description' });
    expect(request.text).toBe(source);
    const { calls, responses } = runArgosWorker([request]);
    expect(calls).toEqual([source]);
    expect(countListItems(source)).toBe(0);
    expect(countListItems(responses[0].text)).toBe(0);
  });

  it.each(['24. & 31.', '1. & 2.', '1. und 2.'])('keeps the dates %s in the same prose line', (dates) => {
    const text = '• Einsatz am ' + dates + ' Dezember im Betrieb';
    const { request } = buildMopupRequest({ id: 'list', text, from: 'de', to: 'it', field: 'description' });
    expect(request.text).toBe(text);
  });

  it.each(['und', '&'])('keeps a date introduced by a colon and joined by %s on one line', (joiner) => {
    const text = '• Termine: 1. ' + joiner + ' 2. Dezember';
    const { request } = buildMopupRequest({ id: 'list', text, from: 'de', to: 'it', field: 'description' });
    expect(request.text).toBe(text);
  });
});
