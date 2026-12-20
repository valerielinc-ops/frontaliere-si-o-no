// A fake portal whose text box forgets what `fill` put in it (it only trusts typed keys): the field memory
// retries that field with the keyboard after «Save», learns it, and starts from it the next time. Real Chromium, no network.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { launchChromium } from '../scripts/lib/ensure-chromium.mjs';
import { extractFields } from '../scripts/assisted-application/lib/portal/fields.mjs';
import { applyActions } from '../scripts/assisted-application/lib/portal/fill.mjs';
import { createFieldMemory } from '../scripts/assisted-application/lib/portal/field-memory.mjs';
import { comparePlannedValues } from '../scripts/assisted-application/lib/portal/presubmit-compare.mjs';

const URL_FORM = 'https://jobs.example-portal.test/apply/step-1';
// Invented facts only.
const CITY = 'Mendrisio';
const PHONE = '+41 79 555 01 23';

const PAGE = `<!doctype html><html><head><meta charset="utf-8"></head><body><form id="f" onsubmit="return false">
  <label for="city">Città di residenza</label><input id="city" name="city" type="text" required>
  <label for="phone">Telefono</label><input id="phone" name="phone" type="tel" required>
  <label for="privacy">Accetto la privacy</label><input id="privacy" name="privacy" type="checkbox">
  <button type="button" id="save">Avanti</button>
</form>
<script>
  // The portal keeps what it saw typed; the city box is the one that only believes keyboard events.
  const typed = { city: '', phone: '' };
  for (const id of ['city']) document.getElementById(id).addEventListener('keydown', () => { setTimeout(() => { typed[id] = document.getElementById(id).value; }); });
  document.getElementById('phone').addEventListener('input', (event) => { typed.phone = event.target.value; });
  document.getElementById('save').addEventListener('click', () => {
    document.getElementById('city').value = typed.city;
    document.getElementById('phone').value = typed.phone;
  });
</script></body></html>`;

let browser: any;
let page: any;

beforeAll(async () => {
  browser = await launchChromium({ headless: true });
  const context = await browser.newContext();
  page = await context.newPage();
  await page.route('https://jobs.example-portal.test/**', (route: any) => route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: PAGE }));
}, 120_000);

afterAll(async () => { await browser?.close(); });

function fakeStore() {
  const notes: any[] = [];
  const records: any[] = [];
  return {
    notes, records,
    load: async () => ({ methods: notes, failures: [] }),
    record: async (_host: string, delta: any) => {
      records.push(delta);
      for (const entry of delta.methods || []) {
        const known = notes.find((item) => item.fp === entry.fp && item.method === entry.method);
        if (known) { known.ok += entry.ok; known.fail += entry.fail; } else notes.push({ ...entry });
      }
    },
  };
}

async function round(memory: any, saved: boolean) {
  await page.goto(URL_FORM);
  const snapshot = await extractFields(page);
  const city = snapshot.fields.find((field: any) => field.name === 'city');
  const phone = snapshot.fields.find((field: any) => field.name === 'phone');
  const actions = [
    { fieldId: city.id, action: 'fill', value: CITY },
    { fieldId: phone.id, action: 'fill', value: PHONE },
  ];
  const options = await memory.applyOptions(page.url());
  const results = await applyActions(page, snapshot.fields, actions, {}, { pause: async () => {}, ...options });
  memory.afterApply({ url: page.url(), fields: snapshot.fields, actions, results, epoch: 1 });
  if (saved) {
    await page.click('#save');
    await memory.afterTransition({ snapshot: await extractFields(page), moved: false });
  }
  return { results, snapshot };
}

describe('a portal that drops a value filled the usual way', () => {
  it('retries that field with the next method, learns it and starts from it next time', async () => {
    const store = fakeStore();
    const first = createFieldMemory({ store, memoryMode: 'on', compareMode: 'off' });
    const one = await round(first, true);
    expect(one.results.map((item: any) => [item.ok, item.method])).toEqual([[true, 'fill'], [true, 'fill']]);
    // After «Avanti» the city is gone and the phone is still there.
    expect(await page.inputValue('#city')).toBe('');
    expect((await page.inputValue('#phone')).replace(/\D/g, '')).toContain('795550123');

    // The same run, next round: only the city changes method.
    const two = await round(first, true);
    expect(two.results.map((item: any) => item.method)).toEqual(['keyboard', 'fill']);
    expect(await page.inputValue('#city')).toBe(CITY);

    // A later run starts from what worked, and does not need the retry.
    const later = createFieldMemory({ store, memoryMode: 'on', compareMode: 'off' });
    const three = await round(later, true);
    expect(three.results.map((item: any) => item.method)).toEqual(['keyboard', 'fill']);
    expect(await page.inputValue('#city')).toBe(CITY);

    // The queue holds the control type and the question, with no value of the candidate anywhere in the notes.
    const failures = store.records.flatMap((delta) => delta.failures);
    expect(failures).toEqual([{ fp: 'text|text', label: 'Città di residenza', cause: 'value_lost', count: 1 }]);
    const written = JSON.stringify(store.records);
    expect(written).not.toContain(CITY);
    expect(written).not.toContain('555');
  }, 120_000);

  it('in shadow it records the same and changes nothing', async () => {
    const store = fakeStore();
    const memory = createFieldMemory({ store, memoryMode: 'shadow', compareMode: 'off' });
    await round(memory, true);
    const again = await round(memory, true);
    expect(again.results.map((item: any) => item.method)).toEqual(['fill', 'fill']);
    expect(await page.inputValue('#city')).toBe('');
    expect(store.records.flatMap((delta) => delta.failures).length).toBeGreaterThan(0);
  }, 120_000);

  it('learns a verified fill before leaving the form without changing default actions', async () => {
    const store = fakeStore();
    const baseline = await round(createFieldMemory(), true);
    const baselineCity = await page.inputValue('#city');
    store.notes.push({ fp: 'text|text', method: 'keyboard', ok: 3, fail: 0 });
    const evidence: any = {};
    const memory = createFieldMemory({ store, memoryMode: 'shadow', evidence });
    const observed = await round(memory, false);
    await memory.afterTransition({ snapshot: await extractFields(page), moved: false, verifiedTransition: false });
    await page.click('#save');
    expect(observed.results.map((item: any) => item.ok)).toEqual(baseline.results.map((item: any) => item.ok));
    expect(await page.inputValue('#city')).toBe(baselineCity);
    expect(evidence.fieldMemoryChecks).toContainEqual(expect.objectContaining({
      method: 'fill', noteSaved: true, rereadAfterTransition: false,
      choice: expect.objectContaining({ proposed: 'keyboard', defaultMethod: 'fill', mode: 'shadow' }),
    }));
  }, 120_000);

  it('compares a navigation agent fill at a handoff without correcting it', async () => {
    await page.goto(URL_FORM);
    const snapshot = await extractFields(page);
    const field = snapshot.fields.find((item: any) => item.name === 'city');
    const evidence: any = {};
    const memory = createFieldMemory({ compareMode: 'shadow' });
    memory.observeAgentFill({ field, action: 'fill', value: CITY, epoch: 1 });
    await page.fill('#city', 'Lugano');
    const result = await comparePlannedValues({
      mode: 'shadow', epoch: 1, url: page.url(), memory, evidence, extract: () => extractFields(page),
    });
    expect(result).toMatchObject({ blocked: false, checked: 1 });
    expect(evidence.presubmitShadowObservations).toEqual([{ rows: 1, differences: { value_differs: 1 } }]);
    expect(await page.inputValue('#city')).toBe('Lugano');
  }, 120_000);

  it('without the memory the results carry no method, as before', async () => {
    const memory = createFieldMemory({ store: fakeStore(), memoryMode: 'off', compareMode: 'off' });
    const { results } = await round(memory, false);
    expect(results.every((item: any) => !('method' in item))).toBe(true);
  }, 120_000);

  it('the comparison before the final button corrects the city with the keyboard, or stops the send', async () => {
    const memory = createFieldMemory({ store: null, memoryMode: 'off', compareMode: 'on' });
    await round(memory, true);
    expect(await page.inputValue('#city')).toBe('');
    const evidence: any = {};
    const result = await comparePlannedValues({
      mode: 'on', epoch: 1, url: page.url(), memory, evidence,
      extract: () => extractFields(page),
      apply: (fields: any[], actions: any[], methodFor: any) => applyActions(page, fields, actions, {}, { pause: async () => {}, methodFor }),
    });
    // The city is required and the keyboard (second method) puts it back; the page still shows it.
    expect(result.blocked).toBe(false);
    expect(await page.inputValue('#city')).toBe(CITY);
    expect(evidence.presubmitCompare.corrected).toBe(1);
  }, 120_000);
});
