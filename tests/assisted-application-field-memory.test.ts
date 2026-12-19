// scripts/assisted-application/lib/portal/field-memory.mjs: which way of filling kept a portal's value, the failing-field queue
// and the rule that nothing of the candidate is ever written.
import { describe, expect, it } from 'vitest';
import {
  cleanQuestionLabel, controlFingerprint, createFieldMemory, fieldMemoryMode, fieldMemoryStore, findSameField, orderedMethods,
} from '../scripts/assisted-application/lib/portal/field-memory.mjs';
import { DEFAULT_METHOD, methodFamily } from '../scripts/assisted-application/lib/portal/field-methods.mjs';
import { buildFieldMemoryView, handleFieldMemoryView } from '../functions/src/assistedApplicationFieldMemoryView.js';
import { createMemoryFirestore } from './helpers/memoryFirestore';

const URL_A = 'https://jobs.example-portal.test/apply/step-1';
// Invented facts: nothing here belongs to a real person.
const PHONE = '+41 79 555 01 23';
const EMAIL = 'luca.rossi@example.test';
const phoneField = { id: 'f1', kind: 'text', inputType: 'tel', label: `Telefono ${PHONE}`, name: 'phone', required: true, value: '' };
const cityField = { id: 'f2', kind: 'text', inputType: 'text', label: 'Città di residenza *', name: 'city', required: false, value: '' };

function fakeStore(initial: any = {}) {
  const records: any[] = [];
  return {
    records,
    load: async () => ({ methods: initial.methods || [], failures: [] }),
    record: async (host: string, delta: any) => { records.push({ host, delta }); },
  };
}

describe('the switch', () => {
  it('is off unless it says shadow or on', () => {
    expect(fieldMemoryMode({})).toBe('off');
    expect(fieldMemoryMode({ ASSISTED_APPLICATION_FIELD_MEMORY: 'ON' })).toBe('on');
    expect(fieldMemoryMode({ ASSISTED_APPLICATION_FIELD_MEMORY: 'shadow' })).toBe('shadow');
    expect(fieldMemoryMode({ ASSISTED_APPLICATION_FIELD_MEMORY: 'yes' })).toBe('off');
  });

  it('does nothing when off: no options, no notes', async () => {
    const store = fakeStore();
    const memory = createFieldMemory({ store, memoryMode: 'off', compareMode: 'off' });
    expect(await memory.applyOptions(URL_A)).toEqual({});
    memory.afterApply({ url: URL_A, fields: [cityField], actions: [{ fieldId: 'f2', action: 'fill', value: 'Lugano' }], results: [{ fieldId: 'f2', ok: true, method: 'fill' }], epoch: 1 });
    await memory.afterTransition({ snapshot: { fields: [] }, moved: true });
    expect(store.records).toEqual([]);
    expect(memory.wantedFor(1)).toEqual([]);
  });
  it('uses the default in shadow and records the proposed alternative after the note is saved', async () => {
    const evidence = { fieldMemoryChecks: [] };
    const store = fakeStore({ methods: [{ fp: 'text|text', method: 'keyboard', ok: 3, fail: 1 }] });
    const memory = createFieldMemory({ store, memoryMode: 'shadow', evidence });
    expect((await memory.applyOptions(URL_A)).methodFor?.(cityField)).toBe('fill');
    memory.afterApply({
      url: URL_A, fields: [cityField],
      actions: [{ fieldId: 'f2', action: 'fill', value: 'Lugano' }],
      results: [{ fieldId: 'f2', ok: true, method: 'fill' }],
    });
    await memory.afterTransition({ snapshot: { fields: [{ ...cityField, value: 'Lugano' }] }, moved: false });
    expect(store.records).toHaveLength(1);
    expect(evidence.fieldMemoryChecks).toMatchObject([{
      status: 'same', noteSaved: true,
      choice: { proposed: 'keyboard', defaultMethod: 'fill', priorFailures: 1 },
    }]);
  });
  it('reports the default filling method with only the comparison enabled', async () => {
    const memory = createFieldMemory({ compareMode: 'shadow' });
    const options = await memory.applyOptions(URL_A);
    expect(options.methodFor?.(cityField)).toBe('fill');
  });
});

describe('control fingerprint and method order', () => {
  it('describes the control type, never an id or a label', () => {
    expect(controlFingerprint({ ...cityField, id: 'aa-77', label: 'Qualunque' })).toBe('text|text');
    expect(controlFingerprint({ kind: 'select', inputType: 'select', selectLike: true })).toBe('select|select||list');
  });

  it('gives alternative methods only to plain text boxes, native selects and checkboxes', () => {
    expect(methodFamily(cityField)).toBe('text');
    expect(methodFamily({ kind: 'select', inputType: 'select' })).toBe('select');
    expect(methodFamily({ kind: 'checkbox' })).toBe('choice');
    expect(methodFamily({ kind: 'text', inputType: 'date' })).toBe('');
    expect(methodFamily({ kind: 'text', inputType: 'text', widget: 'workday-date' })).toBe('');
    expect(methodFamily({ kind: 'text', inputType: 'text', search: true })).toBe('');
    expect(methodFamily({ kind: 'radio' })).toBe('');
  });

  it('puts the method that kept the value first and the one that only failed last', () => {
    expect(orderedMethods('text', {})).toEqual(['fill', 'keyboard', 'fill-change']);
    expect(orderedMethods('text', { fill: { ok: 0, fail: 3 }, keyboard: { ok: 4, fail: 0 } })).toEqual(['keyboard', 'fill-change', 'fill']);
    expect(orderedMethods('choice', { 'label-click': { ok: 1, fail: 0 }, 'change-event': { ok: 5, fail: 1 } })).toEqual(['change-event', 'label-click', 'native']);
  });
});

describe('the label of a failed question', () => {
  it('keeps no value of the candidate, no address, no link and no long number', () => {
    expect(cleanQuestionLabel(`Telefono ${PHONE} *`, [])).toBe('Telefono …');
    expect(cleanQuestionLabel(`Scrivi a ${EMAIL} o vai su https://example.test/x`, [])).toBe('Scrivi a … o vai su …');
    expect(cleanQuestionLabel('Come ti chiami, Luca Rossi?', ['Luca Rossi'])).toBe('Come ti chiami, …?');
  });
});

describe('a run with the memory on', () => {
  it('starts from the method the notes say worked, and from the usual one when no notes exist', async () => {
    const store = fakeStore({ methods: [{ fp: 'text|text', method: 'keyboard', ok: 3, fail: 0 }] });
    const memory = createFieldMemory({ store, memoryMode: 'on' });
    const { methodFor } = await memory.applyOptions('https://jobs.example-portal.test/apply');
    expect(methodFor(cityField)).toBe('keyboard');
    expect(methodFor({ kind: 'radio' })).toBeNull();
    const fresh = createFieldMemory({ store: fakeStore(), memoryMode: 'on' });
    expect((await fresh.applyOptions(URL_A)).methodFor(cityField)).toBe(DEFAULT_METHOD.text);
  });

  it('in shadow it records and returns the usual method: behaviour does not change', async () => {
    const store = fakeStore({ methods: [{ fp: 'text|text', method: 'keyboard', ok: 9, fail: 0 }] });
    const memory = createFieldMemory({ store, memoryMode: 'shadow' });
    expect((await memory.applyOptions(URL_A)).methodFor(cityField)).toBe('fill');
  });

  it('a value the portal emptied after Next counts against its method, goes in the queue, and the next round uses another method, at most twice', async () => {
    const store = fakeStore();
    const memory = createFieldMemory({ store, memoryMode: 'on' });
    const field = { ...phoneField, id: 'f1' };
    const action = { fieldId: 'f1', action: 'fill', value: PHONE };
    const tried: string[] = [];
    for (let round = 0; round < 4; round += 1) {
      const { methodFor } = await memory.applyOptions(URL_A);
      const method = methodFor(field);
      tried.push(method);
      memory.afterApply({ url: URL_A, fields: [field], actions: [action], results: [{ fieldId: 'f1', ok: true, method }], epoch: 1 });
      await memory.afterTransition({ snapshot: { fields: [{ ...field, value: '' }] }, moved: false });
    }
    // The usual one, then the two others; after that the stop is today's one (the usual method again).
    expect(tried).toEqual(['fill', 'keyboard', 'fill-change', 'fill']);
    expect(store.records.length).toBe(4);
    const failures = store.records.flatMap((entry) => entry.delta.failures);
    expect(failures.every((entry: any) => entry.cause === 'value_lost' && entry.label === 'Telefono …')).toBe(true);
    // Nothing of the candidate reaches the store.
    expect(JSON.stringify(store.records)).not.toContain('555');
    expect(JSON.stringify(store.records)).not.toContain(EMAIL);
  });

  it('records a failed non-default method chosen in on', async () => {
    const store = fakeStore({ methods: [{ fp: 'text|text', method: 'keyboard', ok: 3, fail: 0 }] });
    const evidence = { fieldMemoryChecks: [] };
    const memory = createFieldMemory({ store, memoryMode: 'on', evidence });
    expect((await memory.applyOptions(URL_A)).methodFor?.(cityField)).toBe('keyboard');
    memory.afterApply({
      url: URL_A, fields: [cityField],
      actions: [{ fieldId: 'f2', action: 'fill', value: 'Lugano' }],
      results: [{ fieldId: 'f2', ok: false, method: 'keyboard' }],
    });
    expect(evidence.fieldMemoryChecks).toMatchObject([{
      applyFailed: true, method: 'keyboard',
      choice: { mode: 'on', proposed: 'keyboard', defaultMethod: 'fill' },
    }]);
  });

  it('only a matching reread verifies the method', async () => {
    const store = fakeStore();
    const evidence: any = {};
    const memory = createFieldMemory({ store, memoryMode: 'on', evidence });
    memory.afterApply({ url: URL_A, fields: [cityField], actions: [{ fieldId: 'f2', action: 'fill', value: 'Lugano' }], results: [{ fieldId: 'f2', ok: true, method: 'fill' }], epoch: 1 });
    await memory.afterTransition({ snapshot: { fields: [{ ...cityField, value: '  LUGANO  ' }] }, moved: false });
    memory.afterApply({ url: URL_A, fields: [cityField], actions: [{ fieldId: 'f2', action: 'fill', value: 'Lugano' }], results: [{ fieldId: 'f2', ok: true, method: 'fill' }], epoch: 2 });
    await memory.afterTransition({ snapshot: { fields: [] }, moved: true });
    memory.afterApply({ url: URL_A, fields: [cityField], actions: [{ fieldId: 'f2', action: 'fill', value: 'Lugano' }], results: [{ fieldId: 'f2', ok: true, method: 'fill' }], epoch: 3 });
    await memory.afterTransition({ snapshot: { fields: [{ ...cityField, value: 'Bellinzona' }] }, moved: false });
    expect(store.records.flatMap((entry) => entry.delta.methods)).toEqual([
      { fp: 'text|text', method: 'fill', ok: 1, fail: 0 }, { fp: 'text|text', method: 'fill', ok: 0, fail: 1 },
    ]);
    expect(evidence.fieldMemoryChecks).toEqual([
      { fieldId: 'f2', kind: 'text', status: 'same', method: 'fill', rereadAfterTransition: true },
      { fieldId: 'f2', kind: 'text', status: 'unknown', method: 'fill', rereadAfterTransition: false },
      { fieldId: 'f2', kind: 'text', status: 'different', method: 'fill', rereadAfterTransition: true },
    ]);
  });

  it('a checkbox the portal unticked and a value marked invalid both count as failures', async () => {
    const store = fakeStore();
    const memory = createFieldMemory({ store, memoryMode: 'on' });
    const box = { id: 'f3', kind: 'checkbox', inputType: 'checkbox', label: 'Accetto la privacy', name: 'privacy', checked: true };
    memory.afterApply({
      url: URL_A, fields: [box, cityField], epoch: 1,
      actions: [{ fieldId: 'f3', action: 'check', value: '' }, { fieldId: 'f2', action: 'fill', value: 'Lugano' }],
      results: [{ fieldId: 'f3', ok: true, method: 'native' }, { fieldId: 'f2', ok: true, method: 'fill' }],
    });
    await memory.afterTransition({ snapshot: { fields: [{ ...box, checked: false }, { ...cityField, value: 'Lugano', invalid: true }] }, moved: false });
    const causes = store.records.flatMap((entry) => entry.delta.failures).map((entry: any) => entry.cause).sort();
    expect(causes).toEqual(['value_lost', 'value_rejected']);
  });

  it('an application that failed outright is a note at once, with a code and never the page text', async () => {
    const store = fakeStore();
    const memory = createFieldMemory({ store, memoryMode: 'on' });
    memory.afterApply({ url: URL_A, fields: [cityField], actions: [{ fieldId: 'f2', action: 'fill', value: 'Lugano' }], results: [{ fieldId: 'f2', ok: false, error: 'locator.fill: Timeout 6000ms exceeded for "Lugano"', method: 'fill' }], epoch: 1 });
    await memory.flush();
    const [entry] = store.records.flatMap((item) => item.delta.failures);
    expect(entry.cause).toBe('apply_error');
  });

  it('a store that fails never stops the run', async () => {
    const memory = createFieldMemory({ store: { load: async () => { throw new Error('down'); }, record: async () => { throw new Error('down'); } } as any, memoryMode: 'on' });
    expect(typeof (await memory.applyOptions(URL_A)).methodFor).toBe('function');
    memory.afterApply({ url: URL_A, fields: [cityField], actions: [{ fieldId: 'f2', action: 'fill', value: 'x' }], results: [{ fieldId: 'f2', ok: true, method: 'fill' }], epoch: 1 });
    await expect(memory.afterTransition({ snapshot: { fields: [] }, moved: true })).resolves.toBeUndefined();
  });
});

describe('a store that fails once', () => {
  it('gets the lost notes again at the next write, once, and a second failure drops them', async () => {
    const written: any[] = [];
    let failures = 1;
    const store = {
      load: async () => ({ methods: [] }),
      record: async (_host: string, delta: any) => { if (failures > 0) { failures -= 1; throw new Error('down'); } written.push(delta); },
    };
    const memory = createFieldMemory({ store: store as any, memoryMode: 'on' });
    const note = (round: number) => {
      memory.afterApply({ url: URL_A, fields: [cityField], actions: [{ fieldId: 'f2', action: 'fill', value: 'Lugano' }], results: [{ fieldId: 'f2', ok: true, method: 'fill' }], epoch: round });
      return memory.afterTransition({ snapshot: { fields: [{ ...cityField, value: 'Lugano' }] }, moved: false });
    };
    await note(1); // fails, kept
    await note(2); // carries the first note and writes
    expect(written).toHaveLength(1);
    expect(written[0].methods.reduce((sum: number, entry: any) => sum + entry.ok, 0)).toBe(2);

    // Down for good: the notes of the first failed write are carried once, then dropped, never piling up.
    failures = 99;
    await note(3);
    await note(4);
    failures = 0;
    await note(5);
    expect(written).toHaveLength(2);
    expect(written[1].methods.reduce((sum: number, entry: any) => sum + entry.ok, 0)).toBe(1);
  });
});

describe('findSameField', () => {
  it('finds the control again by kind, label and name, and refuses a doubtful match', () => {
    const target = { kind: 'text', label: 'città di residenza', name: 'city' };
    expect(findSameField([cityField], target)).toBe(cityField);
    expect(findSameField([{ ...cityField, name: 'a' }, { ...cityField, name: 'b' }], target)).toBeNull();
  });
});

describe('the store and the panel view', () => {
  it('merges counters per host in one document and lists the most frequent failure first', async () => {
    const { db } = createMemoryFirestore();
    const store = fieldMemoryStore({ db } as any);
    const host = 'jobs.example-portal.test';
    await store.record(host, { methods: [{ fp: 'text|text', method: 'fill', ok: 0, fail: 1 }], failures: [{ fp: 'text|tel', label: 'Telefono …', cause: 'value_lost', count: 1 }] }, 1000);
    await store.record(host, { methods: [{ fp: 'text|text', method: 'fill', ok: 2, fail: 0 }], failures: [{ fp: 'text|tel', label: 'Telefono …', cause: 'value_lost', count: 1 }, { fp: 'select|select', label: 'Paese', cause: 'value_rejected', count: 1 }] }, 2000);
    const loaded = await store.load(host);
    expect(loaded.methods).toEqual([{ fp: 'text|text', method: 'fill', ok: 2, fail: 1, last: 2000 }]);
    const view = buildFieldMemoryView([{ id: host, data: () => ({ host, ...loaded }) }]);
    expect(view.failures.map((row) => [row.label, row.count])).toEqual([['Telefono …', 2], ['Paese', 1]]);
    expect(view.notes).toEqual([{ host, control: 'text|text', method: 'fill', ok: 2, fail: 1 }]);
  });

  it('is read through the admin endpoint view', async () => {
    const { db } = createMemoryFirestore({ 'assisted_application_field_memory/p.test': { host: 'p.test', failures: [{ fp: 'text|text', label: 'Q', cause: 'value_lost', count: 3, last: 5 }], methods: [] } });
    const result = await handleFieldMemoryView(db as any);
    expect(result.status).toBe(200);
    expect(result.body.failures[0]).toMatchObject({ host: 'p.test', label: 'Q', count: 3 });
  });
});
