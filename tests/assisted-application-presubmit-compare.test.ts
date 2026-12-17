// scripts/assisted-application/lib/portal/presubmit-compare.mjs: the value wanted against the value shown, before the final button.
import { describe, expect, it } from 'vitest';
import {
  compareEntry, compareWanted, comparePlannedValues, correctionMethod, dateKey, phoneDigits, presubmitCompareMode,
} from '../scripts/assisted-application/lib/portal/presubmit-compare.mjs';
import { createFieldMemory } from '../scripts/assisted-application/lib/portal/field-memory.mjs';

const URL_A = 'https://jobs.example-portal.test/apply/final';
// Invented facts only.
const entry = (over: any = {}) => ({
  epoch: 1, kind: 'text', label: 'campo', name: 'campo', inputType: 'text', rawLabel: 'Campo', required: false,
  action: 'fill', value: '', options: [], maxLength: 0, multiline: false, ...over,
});
const shown = (over: any = {}) => ({ id: 'f1', kind: 'text', label: 'Campo', name: 'campo', value: '', ...over });

describe('the switch', () => {
  it('is off unless it says shadow or on', () => {
    expect(presubmitCompareMode({})).toBe('off');
    expect(presubmitCompareMode({ ASSISTED_APPLICATION_PRESUBMIT_COMPARE: 'shadow' })).toBe('shadow');
    expect(presubmitCompareMode({ ASSISTED_APPLICATION_PRESUBMIT_COMPARE: 'on' })).toBe('on');
    expect(presubmitCompareMode({ ASSISTED_APPLICATION_PRESUBMIT_COMPARE: 'maybe' })).toBe('off');
  });
});

describe('dates', () => {
  it('reads the forms portals show', () => {
    expect(dateKey('12.05.1990')).toBe('1990-05-12');
    expect(dateKey('12/5/1990')).toBe('1990-05-12');
    expect(dateKey('1990-05-12')).toBe('1990-05-12');
    expect(dateKey('05/1990')).toBe('1990-05');
    expect(dateKey('mai')).toBe('');
  });

  it('is the same date in another format, different in another day, undecidable when it could be read both ways', () => {
    const e = entry({ inputType: 'date', rawLabel: 'Data di nascita', label: 'data di nascita', value: '12.05.1990', required: true });
    expect(compareEntry(e, shown({ value: '1990-05-12' })).status).toBe('same');
    expect(compareEntry(e, shown({ value: '13.05.1990' })).status).toBe('different');
    // 12 May shown as 05/12/1990: the portal may read it the US way; not blocking.
    expect(compareEntry(e, shown({ value: '05/12/1990' }))).toEqual({ status: 'unknown', reason: 'date_read_both_ways' });
    expect(compareEntry({ ...e, value: '25.05.1990' }, shown({ value: '05/25/1990' })).status).toBe('different');
  });
});

describe('phones', () => {
  it('drops the international marker and the national zero', () => {
    expect(phoneDigits('+41 79 555 01 23')).toBe('41795550123');
    expect(phoneDigits('0041 79 555 01 23')).toBe('41795550123');
    expect(phoneDigits('079 555 01 23')).toBe('795550123');
  });

  it('matches +41 and national forms and the number without its prefix, not another number', () => {
    const e = entry({ inputType: 'tel', rawLabel: 'Telefono', label: 'telefono', value: '+41 79 555 01 23', required: true });
    expect(compareEntry(e, shown({ value: '079 555 01 23' })).status).toBe('same');
    expect(compareEntry(e, shown({ value: '795550123' })).status).toBe('same');
    expect(compareEntry(e, shown({ value: '+41 79 555 01 24' })).status).toBe('different');
  });
});

describe('menus, boxes and text', () => {
  const options = [{ label: 'Svizzera', value: 'CH' }, { label: 'Italia', value: 'IT' }];

  it('compares an option by label or by code', () => {
    const e = entry({ kind: 'select', label: 'paese', rawLabel: 'Paese', value: 'Svizzera', options, required: true });
    expect(compareEntry(e, shown({ kind: 'select', value: 'CH' })).status).toBe('same');
    expect(compareEntry(e, shown({ kind: 'select', value: 'Svizzera' })).status).toBe('same');
    expect(compareEntry(e, shown({ kind: 'select', value: 'IT' }))).toEqual({ status: 'different', reason: 'option_differs' });
    expect(compareEntry(e, shown({ kind: 'select', value: '' }))).toEqual({ status: 'different', reason: 'value_missing' });
  });

  it('does not decide on an option it cannot find in the list', () => {
    const e = entry({ kind: 'select', value: 'Confederazione', options });
    expect(compareEntry(e, shown({ kind: 'select', value: 'CH' })).status).toBe('unknown');
  });

  it('compares a checkbox with the action', () => {
    const e = entry({ kind: 'checkbox', action: 'check', value: '' });
    expect(compareEntry(e, shown({ kind: 'checkbox', checked: true })).status).toBe('same');
    expect(compareEntry(e, shown({ kind: 'checkbox', checked: false })).status).toBe('different');
    expect(compareEntry({ ...e, action: 'uncheck' }, shown({ kind: 'checkbox', checked: false })).status).toBe('same');
  });

  it('ignores spaces, case, accents and punctuation, and a text the portal cut at its limit', () => {
    expect(compareEntry(entry({ value: 'Via  Esempio, 1' }), shown({ value: 'via esempio 1' })).status).toBe('same');
    expect(compareEntry(entry({ value: 'Zürich' }), shown({ value: 'Zurich' })).status).toBe('same');
    const long = 'Prima frase. Seconda frase molto lunga che il portale taglia.';
    expect(compareEntry(entry({ value: long, maxLength: 14 }), shown({ value: 'Prima frase.' })).status).toBe('same');
    expect(compareEntry(entry({ value: 'Lugano' }), shown({ value: 'Bellinzona' })).status).toBe('different');
  });

  it('a portal that shows more than was wanted is the same value; one that shows less is not', () => {
    // More, the wanted words all there: reported, not blocking.
    expect(compareEntry(entry({ value: 'Via Esempio 1' }), shown({ value: 'Via Esempio 1, 6900 Lugano' }))).toEqual({ status: 'unknown', reason: 'shown_longer' });
    expect(compareEntry(entry({ value: 'Via Roma 1' }), shown({ value: 'Via Roma 1 A' }))).toEqual({ status: 'unknown', reason: 'shown_longer' });
    // More, but another number or letter inside the same characters: different.
    expect(compareEntry(entry({ value: 'Via Roma 1' }), shown({ value: 'Via Roma 10' }))).toEqual({ status: 'different', reason: 'value_differs' });
    expect(compareEntry(entry({ value: 'Via Roma 1' }), shown({ value: 'Via Roma 1A' }))).toEqual({ status: 'different', reason: 'value_differs' });
    // The same words apart from spacing and punctuation stay the same.
    expect(compareEntry(entry({ value: 'Via Roma 1 A' }), shown({ value: 'via roma, 1a' })).status).toBe('same');
    // Less, a piece gone at the start or in the middle: different.
    expect(compareEntry(entry({ value: 'mario.rossi@example.test' }), shown({ value: 'ario.rossi@example.test' }))).toEqual({ status: 'different', reason: 'value_shorter' });
    expect(compareEntry(entry({ value: 'Via Esempio 1' }), shown({ value: 'Via 1' }))).toEqual({ status: 'different', reason: 'value_shorter' });
    // Less than half left: different even when it is the start.
    expect(compareEntry(entry({ value: 'Via Esempio 1, 6900 Lugano' }), shown({ value: 'Via' }))).toEqual({ status: 'different', reason: 'value_shorter' });
    // Whole leading words, at least half left: only reported.
    expect(compareEntry(entry({ value: 'Via Esempio 1, 6900 Lugano' }), shown({ value: 'Via Esempio 1' }))).toEqual({ status: 'unknown', reason: 'shown_shorter' });
    // A limit of the portal's own is still the same.
    const long = 'Prima frase. Seconda frase molto lunga che il portale taglia.';
    expect(compareEntry(entry({ value: long, maxLength: 14 }), shown({ value: 'Prima frase.' })).status).toBe('same');
  });

  it('compares numbers by value', () => {
    expect(compareEntry(entry({ inputType: 'number', value: '5500' }), shown({ value: '5500.00' })).status).toBe('same');
    expect(compareEntry(entry({ inputType: 'number', value: '5500' }), shown({ value: '5000' })).status).toBe('different');
  });
});

describe('what blocks and what is only reported', () => {
  const wanted = [
    entry({ label: 'città', rawLabel: 'Città', name: 'city', value: 'Lugano' }),
    entry({ label: 'e-mail', rawLabel: 'E-mail', name: 'mail', inputType: 'email', value: 'luca@example.test' }),
    entry({ label: 'note', rawLabel: 'Note', name: 'note', value: 'Disponibile da subito' }),
  ];
  const fields = [
    shown({ label: 'Città', name: 'city', value: 'Bellinzona' }),
    shown({ id: 'f2', label: 'E-mail', name: 'mail', inputType: 'email', value: 'luca@example.test' }),
    shown({ id: 'f3', label: 'Note', name: 'note', value: 'Altro testo' }),
  ];

  it('a difference on an optional field is reported, on a sensitive one it blocks', () => {
    const result = compareWanted(wanted, fields);
    expect(result.checked).toBe(3);
    expect(result.blocking).toHaveLength(0);
    expect(result.warnings.map((item: any) => item.entry.label)).toEqual(['città', 'note']);
    const required = compareWanted([{ ...wanted[0], required: true }], fields);
    expect(required.blocking.map((item: any) => item.entry.label)).toEqual(['città']);
  });

  it('«Via Roma 1» shown as «Via Roma 10» on a required field blocks; with the city added it is only reported', () => {
    const street = entry({ label: 'via', rawLabel: 'Via', name: 'street', value: 'Via Roma 1', required: true });
    const blocked = compareWanted([street], [shown({ label: 'Via', name: 'street', value: 'Via Roma 10' })]);
    expect(blocked.blocking).toHaveLength(1);
    const added = compareWanted([street], [shown({ label: 'Via', name: 'street', value: 'Via Roma 1, 6900 Lugano' })]);
    expect(added.blocking).toHaveLength(0);
    expect(added.warnings).toHaveLength(1);
  });

  it('a field that is no longer on the page is not compared', () => {
    expect(compareWanted(wanted, []).checked).toBe(0);
  });
});

describe('correction methods', () => {
  it('walks the other methods, never the usual one', () => {
    expect(correctionMethod({ kind: 'text', inputType: 'text' }, 1)).toBe('keyboard');
    expect(correctionMethod({ kind: 'text', inputType: 'text' }, 2)).toBe('fill-change');
    expect(correctionMethod({ kind: 'text', inputType: 'date' }, 1)).toBeNull();
  });
});

function memoryWith(epoch: number, compareMode: string, entries: any[]) {
  const memory = createFieldMemory({ store: null, memoryMode: 'off', compareMode });
  memory.afterApply({
    url: URL_A, epoch,
    fields: entries.map((item, index) => ({ id: `f${index}`, kind: item.kind || 'text', inputType: item.inputType || 'text', label: item.rawLabel, name: item.name, required: item.required, options: item.options })),
    actions: entries.map((item, index) => ({ fieldId: `f${index}`, action: item.action || 'fill', value: item.value })),
    results: entries.map((_, index) => ({ fieldId: `f${index}`, ok: true })),
  });
  return memory;
}

describe('the comparison before the final button', () => {
  const entries = [{ rawLabel: 'Telefono', name: 'phone', inputType: 'tel', required: true, value: '+41 79 555 01 23' }];

  it('does nothing when off', async () => {
    const memory = memoryWith(1, 'off', entries);
    const result = await comparePlannedValues({ mode: 'off', epoch: 1, url: URL_A, memory, extract: async () => { throw new Error('no read'); }, apply: async () => [] });
    expect(result).toEqual({ blocked: false });
  });

  it('in shadow it records the difference in the evidence and blocks nothing', async () => {
    const memory = memoryWith(1, 'shadow', entries);
    const evidence: any = {};
    let applied = 0;
    const result = await comparePlannedValues({
      mode: 'shadow', epoch: 1, url: URL_A, memory, evidence,
      extract: async () => ({ fields: [shown({ id: 'g0', label: 'Telefono', name: 'phone', inputType: 'tel', value: '' })] }),
      apply: async () => { applied += 1; return []; },
    });
    expect(result.blocked).toBe(false);
    expect(applied).toBe(0);
    expect(evidence.presubmitCompare.blocking).toEqual([{ label: 'Telefono', reason: 'value_missing', required: true }]);
    // The evidence names the question and the reason, never the value.
    expect(JSON.stringify(evidence)).not.toContain('555');
  });

  it('in "on" it corrects with another method and compares again; if the portal keeps refusing, it blocks', async () => {
    const memory = memoryWith(1, 'on', entries);
    const methodsUsed: Array<string | null> = [];
    let phone = '';
    const evidence: any = {};
    const result = await comparePlannedValues({
      mode: 'on', epoch: 1, url: URL_A, memory, evidence,
      extract: async () => ({ fields: [shown({ id: 'g0', label: 'Telefono', name: 'phone', inputType: 'tel', value: phone })] }),
      apply: async (fields: any[], actions: any[], methodFor: any) => {
        methodsUsed.push(methodFor(fields[0]));
        // Only the keyboard keeps the number on this portal.
        if (methodFor(fields[0]) === 'keyboard') phone = actions[0].value;
        return [];
      },
    });
    expect(result.blocked).toBe(false);
    expect(methodsUsed).toEqual(['keyboard']);
    expect(evidence.presubmitCompare).toMatchObject({ mode: 'on', corrected: 1, blocking: [] });

    const stubborn = memoryWith(1, 'on', entries);
    const stuck = await comparePlannedValues({
      mode: 'on', epoch: 1, url: URL_A, memory: stubborn, evidence: {},
      extract: async () => ({ fields: [shown({ id: 'g0', label: 'Telefono', name: 'phone', inputType: 'tel', value: '' })] }),
      apply: async () => [],
    });
    expect(stuck.blocked).toBe(true);
  });

  it('only the page it was filled on is compared', async () => {
    const memory = memoryWith(1, 'on', entries);
    const result = await comparePlannedValues({ mode: 'on', epoch: 2, url: URL_A, memory, extract: async () => { throw new Error('no read'); }, apply: async () => [] });
    expect(result).toEqual({ blocked: false });
  });
});
