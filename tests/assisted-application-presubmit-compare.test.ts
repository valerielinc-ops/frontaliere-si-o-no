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
    expect(compareEntry(entry({ value: long, maxLength: 14, kind: 'textarea', multiline: true }), shown({ value: 'Prima frase.' })).status).toBe('same');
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
    expect(compareEntry(entry({ value: long, maxLength: 14, kind: 'textarea', multiline: true }), shown({ value: 'Prima frase.' })).status).toBe('same');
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

describe('a part or an extension of the wanted value is never the same', () => {
  const options = [{ label: 'Svizzera', value: 'CH' }, { label: 'Italia', value: 'IT' }];

  it('an option the page shows only in part is none of the options; its decoration in whole words is only reported', () => {
    const e = entry({ kind: 'select', value: 'Svizzera', options, required: true });
    expect(compareEntry(e, shown({ kind: 'select', value: 'Svizz' }))).toEqual({ status: 'different', reason: 'option_differs' });
    expect(compareEntry(e, shown({ kind: 'select', value: 'Svizzera (CH)' }))).toEqual({ status: 'unknown', reason: 'shown_not_in_options' });
    // A list whose options carry no code cannot say that the page shows none of them.
    const bare = entry({ kind: 'select', value: 'Svizzera', options: [{ label: 'Svizzera', value: '' }, { label: 'Italia', value: '' }] });
    expect(compareEntry(bare, shown({ kind: 'select', value: 'Svizz' })).status).toBe('unknown');
  });

  it('a text cut shorter than its limit is not the cut at the limit', () => {
    const e = entry({ value: 'Via Roma 10', maxLength: 5 });
    // The two cuts the runner and a portal make: sharp at the limit, or at a word end as fitToLength (fill.mjs) does. On a short
    // answer (an address, a name, a number) it is a loss of what it said: different, so a person looks when it is required.
    expect(compareEntry(e, shown({ value: 'Via R' }))).toEqual({ status: 'different', reason: 'cut_at_limit' });
    expect(compareEntry(e, shown({ value: 'Via' }))).toEqual({ status: 'different', reason: 'cut_at_limit' });
    const required = entry({ label: 'via', rawLabel: 'Via', name: 'street', value: 'Via Roma 10', maxLength: 5, required: true });
    expect(compareWanted([required], [shown({ label: 'Via', name: 'street', value: 'Via' })]).blocking).toHaveLength(1);
    // A long free text cut at its limit is normal, required or not: no block and no warning.
    const motivation = Array.from({ length: 80 }, (_, index) => `parola${index}`).join(' ') + '.';
    const free = entry({ label: 'motivazione', rawLabel: 'Motivazione', name: 'why', kind: 'textarea', multiline: true, value: motivation, maxLength: 500, required: true });
    const cutShown = shown({ label: 'Motivazione', name: 'why', kind: 'textarea', value: motivation.slice(0, 500) });
    expect(compareEntry(free, cutShown).status).toBe('same');
    const outcome = compareWanted([free], [cutShown]);
    expect(outcome.blocking).toHaveLength(0);
    expect(outcome.warnings).toHaveLength(0);
    // The same cut on a sensitive kind of text is a loss again.
    expect(compareEntry({ ...free, inputType: 'email', kind: 'text' }, shown({ value: motivation.slice(0, 500) })).status).toBe('different');
    // Anything else is not the cut: longer than the limit, or shorter than either cut.
    expect(compareEntry(e, shown({ value: 'Via Ro' })).status).toBe('different');
    expect(compareEntry(e, shown({ value: 'Vi' })).status).toBe('different');
    // Without a declared limit «Via» is only the start of the value.
    expect(compareEntry(entry({ value: 'Via Roma 10' }), shown({ value: 'Via' })).status).toBe('different');
  });

  it('a phone number is the same with an international prefix in front, not with any other digits', () => {
    const e = entry({ inputType: 'tel', value: '795550123', required: true });
    expect(compareEntry(e, shown({ value: '+41 79 555 01 23' })).status).toBe('same');
    expect(compareEntry(e, shown({ value: '+41 (0)79 555 01 23' })).status).toBe('same');
    expect(compareEntry(e, shown({ value: '+55 79 555 01 23' })).status).toBe('different');
    expect(compareEntry(e, shown({ value: '123 79 555 01 23' })).status).toBe('different');
  });

  // [type, how the field is made, wanted, other value of the same field, parts and extensions of the wanted one]
  const table: Array<[string, any, string, string, string[]]> = [
    ['text', { kind: 'text' }, 'Via Roma 1', 'Piazza Dante', ['Via Roma', 'Via', 'Via Roma 10', 'Via Roma 1, 6900 Lugano', 'ia Roma 1']],
    ['textarea', { kind: 'textarea' }, 'Disponibile da subito per un colloquio', 'Non disponibile', ['Disponibile da subito', 'isponibile da subito per un colloquio', 'Disponibile da subito per un colloquio online']],
    ['select', { kind: 'select', options }, 'Svizzera', 'Italia', ['Svizz', 'zera', 'Svizzera Italiana']],
    ['radio', { kind: 'radio', options }, 'Svizzera', 'Italia', ['Svizz', 'zera', 'Svizzera Italiana']],
    ['combobox', { kind: 'combobox', options }, 'Svizzera', 'Italia', ['Svizz', 'zera', 'Svizzera Italiana']],
    ['email', { kind: 'text', inputType: 'email' }, 'mario.rossi@example.test', 'luca@example.test', ['ario.rossi@example.test', 'mario.rossi@example.t', 'xmario.rossi@example.test']],
    ['tel', { kind: 'text', inputType: 'tel' }, '+41 79 555 01 23', '+41 79 555 99 99', ['+41 79 555 01 2', '+39 79 555 01 23', '+41 79 555 01 234', '555 01 23']],
    ['number', { kind: 'text', inputType: 'number' }, '5500', '4000', ['550', '55000', '500']],
    ['date', { kind: 'text', inputType: 'date' }, '12.05.1990', '13.05.1990', ['1990-05', '12.05.19', '12.05.19900']],
  ];

  it.each(table)('%s: no part and no extension of the wanted value is `same`, and a really different required value blocks', (_type, make, wantedValue, other, partials) => {
    const wantedEntry = entry({ label: 'campo', rawLabel: 'Campo', name: 'campo', required: true, value: wantedValue, ...make });
    const field = (value: string) => shown({ label: 'Campo', name: 'campo', kind: make.kind, inputType: make.inputType, options: make.options, value });
    for (const partial of partials) {
      expect(compareEntry(wantedEntry, field(partial)).status, `${_type}: «${partial}»`).not.toBe('same');
    }
    expect(compareEntry(wantedEntry, field(wantedValue)).status).toBe('same');
    const result = compareWanted([wantedEntry], [field(other)]);
    expect(result.blocking, `${_type}: «${other}»`).toHaveLength(1);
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
    results: entries.map((_, index) => ({ fieldId: `f${index}`, ok: true, method: 'fill' })),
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
    expect(evidence.presubmitCompare.fields).toEqual([{ fieldId: 'f0', kind: 'text', status: 'different', method: 'fill', rereadAfterTransition: false, required: true }]);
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
        return [{ fieldId: fields[0].id, ok: true, method: 'keyboard' }];
      },
    });
    expect(result.blocked).toBe(false);
    expect(methodsUsed).toEqual(['keyboard']);
    expect(evidence.presubmitCompare).toMatchObject({ mode: 'on', corrected: 1, blocking: [], fields: [{ fieldId: 'f0', kind: 'text', status: 'same', method: 'keyboard', rereadAfterTransition: false }] });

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
