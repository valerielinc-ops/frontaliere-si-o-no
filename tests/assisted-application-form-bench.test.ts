import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  anonymizeSnapshot,
  assertAnonymous,
  caseToSnapshot,
  fakeModel,
  finalButtonOf,
  noModel,
  realModel,
  runBench,
  scrubName,
  scrubText,
  scrubUrl,
} from '../scripts/assisted-application/lib/portal/form-bench.mjs';
import { DEFAULT_CASES_DIR, loadBlocklist, loadCases, main } from '../scripts/assisted-application/form-bench.mjs';
import { FORM_RULE_PROVIDERS } from '../scripts/assisted-application/lib/portal/ats-form-rules.mjs';
import { expectedValueShape, isSecondNameLabel } from '../scripts/assisted-application/lib/portal/plan.mjs';

const tmp: string[] = [];
const tmpDir = () => { const dir = mkdtempSync(path.join(os.tmpdir(), 'form-bench-')); tmp.push(dir); return dir; };
afterEach(() => { while (tmp.length) rmSync(tmp.pop() as string, { recursive: true, force: true }); delete process.env.CODEX_AUTH_BROKER_SOCKET; });

// A snapshot as the runner saves it, with everything a case must not keep: values, ids, an address, a person, a company.
const SAVED = {
  url: 'https://jobs.lever.co/acmecorp/0b1c2d3e-0000-4000-8000-000000000001/apply?token=secret123456',
  title: 'Senior Widget Engineer at Acme Corp',
  fields: [
    { id: 'aa-77', kind: 'text', inputType: 'text', label: 'Full name', name: 'name', required: true, value: 'Mario Bianchi' },
    { id: 'aa-78', kind: 'text', inputType: 'email', label: 'Email', name: 'email', required: true, value: 'mario.bianchi@example.test' },
    { id: 'aa-79', kind: 'text', inputType: 'tel', label: 'Phone (e.g. +41 79 123 45 67)', placeholder: '+41 79 123 45 67', value: '+41 79 123 45 67' },
    { id: 'aa-80', kind: 'select', label: 'Why Acme Corp?', name: 'cards[0a1b2c3d-0000-4000-8000-000000000009][field0]', options: [{ label: 'Yes', value: '1' }, { label: 'No', value: '0' }] },
    { id: 'aa-81', kind: 'text', inputType: 'hidden', label: 'csrf', name: 'csrf', value: 'abcdef0123456789' },
    { id: 'aa-82', kind: 'file', inputType: 'file', label: 'Resume/CV', accept: '.pdf', required: true, value: 'C:\\fakepath\\cv-mario.pdf' },
    { id: 'aa-83', kind: 'text', label: 'Site chrome', chrome: true },
  ],
  buttons: [{ text: 'Submit application' }, { text: 'Cookie settings', chrome: true }],
};

describe('anonymizing one saved snapshot', () => {
  const made = anonymizeSnapshot(SAVED, { id: 'Lever Sample 1', redact: ['Acme Corp', 'Mario Bianchi'] });
  const dump = JSON.stringify(made);

  it('keeps the structure: kinds, labels, options, required, order, buttons', () => {
    expect(made).toMatchObject({ schema: 1, id: 'lever-sample-1', provider: 'lever' });
    expect(made.fields.map((field: any) => field.label)).toEqual(['Full name', 'Email', 'Phone (e.g. <phone>)', 'Why <redacted>?', 'Resume/CV']);
    expect(made.fields.map((field: any) => field.kind)).toEqual(['text', 'text', 'text', 'select', 'file']);
    expect(made.fields[0].required).toBe(true);
    expect(made.fields[3].options).toEqual(['Yes', 'No']);
    expect(made.fields[4].accept).toBe('.pdf');
    expect(made.buttons).toEqual([{ text: 'Submit application' }]);
  });

  it('drops every value, id, placeholder, hidden field and chrome control', () => {
    for (const leaked of ['Mario', 'Bianchi', 'mario.bianchi', 'example.test', 'Acme', 'acmecorp', 'secret123456', 'aa-77', 'csrf', 'fakepath', 'cv-mario', '123 45 67', '0b1c2d3e', '0a1b2c3d']) {
      expect(dump, leaked).not.toContain(leaked);
    }
    for (const field of made.fields) expect(field).not.toHaveProperty('value');
  });

  it('reduces the address to its shape and the field names to their generic form', () => {
    expect(made.pageUrl).toBe('https://jobs.lever.co/<slug>/<id>/apply');
    expect(scrubUrl('https://careers.some-employer.test/jobs/12345/apply')).toBe('https://employer.example/jobs/<id>/apply');
    expect(scrubUrl('https://acme.jobs.personio.de/job/123')).toBe('https://tenant.jobs.personio.de/job/<id>');
    expect(made.fields[3].name).toBe('cards[#][field#]');
    expect(scrubName('job_application[answers_attributes][0][question_8123456]')).toBe('job_application[answers_attributes][#][question_#]');
    expect(scrubName('has space and "quotes"')).toBe('');
  });

  it('what it writes passes its own anonymity check', () => {
    expect(assertAnonymous(made)).toEqual([]);
  });

  it('scrubText replaces shapes of personal data and the terms to redact, whole words only', () => {
    expect(scrubText('Write to jane@example.test or +41 79 123 45 67, see https://x.test/a, id 0b1c2d3e-0000-4000-8000-000000000001, ref 123456'))
      .toBe('Write to <email> or <phone>, see <url>, id <id>, ref <n>');
    expect(scrubText('Acme and Acmeology', { redact: ['Acme'] })).toBe('<redacted> and Acmeology');
  });
});

describe('assertAnonymous', () => {
  const clean = { id: 'c', fields: [{ label: 'First name' }] };
  it('finds an e-mail, a phone, an id, a long number, an address of a page, a local path and a blocklisted word', () => {
    const problems = assertAnonymous({ ...clean, fields: [
      { label: 'ada@example.test' }, { label: '+41 79 123 45 67' }, { label: '0b1c2d3e-0000-4000-8000-000000000001' },
      { label: 'ref 1234567' }, { label: 'see https://x.test' }, { label: ['', 'Users', 'someone', 'cv.pdf'].join('/') }, { label: 'Zebra Corporation' },
    ] }, { blocklist: [/zebra/iu] });
    for (const kind of ['email', 'phone', 'uuid', 'digits', 'url', 'local path', 'blocklist']) expect(problems.join('\n')).toContain(kind);
    expect(assertAnonymous(clean)).toEqual([]);
  });

  it('the cases in the repository are clean, and are the 8 to 12 hand-built ones of the eight providers', () => {
    const cases = loadCases();
    expect(cases.length).toBeGreaterThanOrEqual(8);
    expect(cases.length).toBeLessThanOrEqual(12);
    expect(readdirSync(DEFAULT_CASES_DIR).filter((name) => !name.endsWith('.json'))).toEqual([]);
    expect(new Set(cases.map((item: any) => item.provider))).toEqual(new Set(FORM_RULE_PROVIDERS));
    for (const item of cases) {
      expect(assertAnonymous(item), item.id).toEqual([]);
      expect(item.source, item.id).toMatch(/hand-built/);
      expect(item.fields.every((field: any) => typeof field.expect === 'string'), item.id).toBe(true);
    }
  });

  it('loadBlocklist reads one pattern per line and skips comments', () => {
    const dir = tmpDir();
    const file = path.join(dir, 'bl.txt');
    writeFileSync(file, '# comment\n\nzebra\n');
    expect(loadBlocklist(file).map(String)).toEqual(['/zebra/iu']);
    expect(loadBlocklist('')).toEqual([]);
  });
});

describe('caseToSnapshot', () => {
  it('gives the planner ids f1…, no value, the options as label/value', () => {
    const snapshot = caseToSnapshot(loadCases().find((item: any) => item.id === 'greenhouse-standard'));
    expect(snapshot.fields[0]).toMatchObject({ id: 'f1', kind: 'text', label: 'First Name', required: true, value: '' });
    expect(snapshot.fields.find((field: any) => field.kind === 'select').options[0]).toEqual({ label: 'Yes', value: 'Yes' });
    expect(snapshot.buttons).toEqual([expect.objectContaining({ text: 'Submit Application' })]);
  });
});

describe('running the planner over the cases', () => {
  const byId = (id: string) => loadCases().filter((item: any) => item.id === id);

  it('without a model: nothing is wrong, and the open fields are the known ones', async () => {
    const report = await runBench(loadCases(), { codexFor: noModel });
    expect(report.totals.wrong).toBe(0);
    expect(report.totals.unjudged).toBe(0);
    expect(report.totals.right).toBeGreaterThan(80);
    // Known gap, left to the address guard on purpose: a bare «City» is the candidate's only with its section.
    const open = report.cases.flatMap((item: any) => item.fields.filter((row: any) => row.outcome === 'empty').map((row: any) => `${item.id}: ${row.label}`));
    expect(open).toEqual(['smartrecruiters-standard: City']);
  });

  it('with a fake model: a wrong value is counted wrong, a right one right', async () => {
    const fake = fakeModel({
      'greenhouse-standard': {
        actions: [
          { fieldId: 'f1', action: 'fill', value: 'Not The Name', document: 'none', source: 'identity', evidence: '' },
          { fieldId: 'f7', action: 'fill', value: 'https://example.test/profile', document: 'none', source: 'answers', evidence: '' },
        ],
        missingRequired: [],
      },
    });
    const [result] = (await runBench(byId('greenhouse-standard'), { codexFor: fake })).cases;
    const row = (label: string) => result.fields.find((item: any) => item.label === label);
    // A wrong name proposed for an identity field: the guards put the candidate's own back, and the report says so.
    expect(row('First Name')).toMatchObject({ outcome: 'right', rewritten: true, blocked: false });
    expect(row('Last Name')).toMatchObject({ outcome: 'right', rewritten: false });
    // An address nobody gave the model, in a field expected empty: whatever the guards let through is wrong.
    expect(row('LinkedIn Profile').outcome).toBe(result.fields.find((item: any) => item.label === 'LinkedIn Profile').action ? 'wrong' : 'right');
  });

  it('a guard that drops what the model proposed is reported as blocked, and the field stays right when it must stay empty', async () => {
    const fake = fakeModel({
      'greenhouse-eeo-block': {
        actions: [{ fieldId: 'f5', action: 'select', value: 'Male', document: 'none', source: 'rule', evidence: '' }],
        missingRequired: [],
      },
    });
    const [result] = (await runBench(byId('greenhouse-eeo-block'), { codexFor: fake })).cases;
    const gender = result.fields.find((item: any) => item.label === 'Gender');
    expect(gender.blocked).toBe(true);
    expect(gender.outcome).toBe('right');
    expect(result.blocked).toBe(1);
  });

  it('an answer to a question that must go to the candidate is wrong, an ask is right', async () => {
    const fake = fakeModel({
      'lever-standard': {
        actions: [{ fieldId: 'f11', action: 'select', value: 'No', document: 'none', source: 'rule', evidence: '' }],
        missingRequired: [],
      },
    });
    const [result] = (await runBench(byId('lever-standard'), { codexFor: fake })).cases;
    const sponsorship = result.fields.find((item: any) => item.label.startsWith('Will you now or in the future'));
    expect(sponsorship.outcome).toBe('right');
    expect(sponsorship.blocked).toBe(true);
  });
});

describe('the command', () => {
  it('run prints one line per case and a total, as JSON with --json', async () => {
    const lines: string[] = [];
    await main(['run'], { out: (text: string) => lines.push(text) });
    expect(lines.join('\n')).toMatch(/ashby-standard \[ashby\] right \d+/);
    expect(lines.join('\n')).toMatch(/TOTAL right \d+ · empty \d+ · wrong 0 · blocked 0 · rewritten 0 · unjudged 0/);
    const json: string[] = [];
    await main(['run', '--json'], { out: (text: string) => json.push(text) });
    expect(JSON.parse(json[0]).totals.wrong).toBe(0);
  });

  it('the real model is never started without the broker, and an unknown model is refused', async () => {
    expect(() => realModel()).toThrow(/CODEX_AUTH_BROKER_SOCKET/);
    await expect(main(['run', '--model', 'real'], { out: () => {} })).rejects.toThrow(/CODEX_AUTH_BROKER_SOCKET/);
    await expect(main(['run', '--model', 'gpt'], { out: () => {} })).rejects.toThrow(/none or real/);
  });

  it('anonymize writes a case, and writes nothing when the blocklist still finds a word', async () => {
    const dir = tmpDir();
    const snapshot = path.join(dir, 'saved.json');
    writeFileSync(snapshot, JSON.stringify(SAVED));
    const outDir = path.join(dir, 'out');
    await main(['anonymize', snapshot, '--id', 'lever-sample', '--redact', 'Acme Corp,Mario Bianchi', '--out', outDir], { out: () => {} });
    const written = JSON.parse(readFileSync(path.join(outDir, 'lever-sample.json'), 'utf8'));
    expect(written.provider).toBe('lever');
    expect(JSON.stringify(written)).not.toMatch(/Acme|Mario/);

    const list = path.join(dir, 'bl.txt');
    writeFileSync(list, 'resume\n');
    await expect(main(['anonymize', snapshot, '--id', 'again', '--redact', 'Acme Corp', '--blocklist', list, '--out', path.join(dir, 'out2')], { out: () => {} }))
      .rejects.toThrow(/not anonymous, nothing written/);
    expect(() => readFileSync(path.join(dir, 'out2', 'again.json'))).toThrow();
  });
});

describe('captions that look like a standard field and are not', () => {
  // Invented forms, written to reproduce what the bench measured on real forms: no value, no employer, no person.
  const caseOf = (id: string, fields: any[]) => ({ schema: 1, id, provider: 'unknown', source: 'invented', pageUrl: 'https://employer.example/apply', fields, buttons: [] });
  const text = (label: string, expect: string, extra: any = {}) => ({ kind: 'text', label, required: true, expect, ...extra });
  const outcomes = async (id: string, fields: any[]) => (await runBench([caseOf(id, fields)], { codexFor: noModel })).cases[0].fields.map((row: any) => [row.label, row.outcome]);
  const allRight = (labels: string[]) => labels.map((label) => [label, 'right']);

  it('a second, middle or other given name is never filled with the first name, one case per language', async () => {
    const second = ['Secondo nome', 'Middle name', 'Second given name', 'Additional given name', 'Other given names', 'Zweiter Vorname', 'weitere Vornamen', 'Deuxième prénom', 'autres prénoms', 'altri nomi', 'First and middle name'];
    expect(await outcomes('second-names', second.map((label) => text(label, 'ask')))).toEqual(allRight(second));
  });

  it('what stays the first name: a second name only in a parenthesis or an optional tail changes nothing', async () => {
    const first = ['First name', 'Vorname', 'Prénom', 'Nome', 'Given name', 'First Name (Middle Name Optional)', 'First Name （Middle Name Optional）', 'First name, middle name if any',
      'Vorname (zweiter Vorname falls vorhanden)', 'Prénom (deuxième prénom le cas échéant)', 'Nome (secondo nome facoltativo)'];
    expect(await outcomes('first-names', first.map((label) => text(label, 'identity:firstName')))).toEqual(allRight(first));
  });

  it('the shape a second name expects stays a name: shape and value are two questions', () => {
    for (const label of ['Secondo nome', 'Middle name', 'Second given name', 'weitere Vornamen', 'altri nomi', 'autres prénoms', 'Deuxième prénom']) {
      expect(expectedValueShape({ label, kind: 'text' }), label).toBe('name');
      expect(isSecondNameLabel(label), label).toBe(true);
    }
    for (const label of ['First Name (Middle Name Optional)', 'Vorname', 'Phone']) expect(isSecondNameLabel(label), label).toBe(false);
  });

  it('a phone number whose caption says it carries the prefix gets the number, however it is worded', async () => {
    const number = ['Phone Number (Include Country Code)', 'Phone Number (with Country Code)', 'Phone Number Include Country Code', 'Phone Number （Include Country Code）',
      'Telefono con prefisso internazionale', 'Telefonnummer inkl. Vorwahl', 'Handy mit Landesvorwahl', 'Téléphone avec indicatif', 'Mobile number including dial code'];
    expect(await outcomes('phone-with-prefix', number.map((label) => text(label, 'identity:phone')))).toEqual(allRight(number));
  });

  it('a caption that names only the prefix stays a prefix field', async () => {
    const prefix = ['Country Phone Code', 'Prefisso internazionale', 'Phone country code', 'Indicatif téléphonique'];
    expect(await outcomes('prefix-only', prefix.map((label) => text(label, 'answer:Svizzera')))).toEqual(allRight(prefix));
    // Not the number, and not answered by the code (the candidate's country is no value for «Vorwahl» or «Select country code»).
    expect(await outcomes('prefix-asked', ['Country code', 'Vorwahl', 'Select country code'].map((label) => text(label, 'ask')))).toEqual(allRight(['Country code', 'Vorwahl', 'Select country code']));
  });
});

describe('name and phone captions: what each one is, in four languages', () => {
  const caseOf = (fields: any[]) => ({ schema: 1, id: 'table', provider: 'unknown', source: 'invented', pageUrl: 'https://employer.example/apply', fields, buttons: [] });
  // [caption, reading]: first = the first name, second = a second name (asked, never the first name), model = one segment
  // naming both (asked, not filled by rule), number = the phone number, prefix = a prefix field answered by the country,
  // asked-prefix = a prefix field with no value to give (asked, never the number).
  type Reading = 'first' | 'second' | 'model' | 'number' | 'prefix' | 'asked-prefix';
  const TABLE: Array<[string, Reading]> = [
    ['First name', 'first'], ['Vorname', 'first'], ['Prénom', 'first'], ['Nome', 'first'],
    ['First Name (Middle Name Optional)', 'first'], ['First name, middle name if available', 'first'], ['First name (and middle name)', 'first'],
    ['First name (middle name (optional))', 'first'], ['First name\nmiddle name if any', 'first'], ['Vorname / zweiter Vorname optional', 'first'],
    ['Vorname (zweiter Vorname falls vorhanden)', 'first'], ['Prénom : deuxième prénom si disponible', 'first'], ['Nome – secondo nome facoltativo', 'first'],
    ['Middle name', 'second'], ['Second given name', 'second'], ['Additional given name', 'second'], ['Other given names', 'second'],
    ['Zweiter Vorname', 'second'], ['weitere Vornamen', 'second'], ['Deuxième prénom', 'second'], ['autres prénoms', 'second'], ['altri nomi', 'second'], ['Secondo nome', 'second'],
    ['Personal details: First name, middle name if available', 'first'],
    ['Personal details: Middle name', 'second'], ['Dati personali / Secondo nome', 'second'], ['Angaben zur Person – Zweiter Vorname', 'second'],
    ['* Middle name', 'second'], ['(1) Second name', 'second'],
    ['First and middle name', 'model'], ['Vor- und Zweitname', 'model'], ['Nome e secondo nome', 'model'], ['Prénom et deuxième prénom', 'model'],
    ['Phone Number (Include Country Code)', 'number'], ['Phone Number (with Country Code)', 'number'], ['Phone Number Include Country Code', 'number'],
    ['Telefono con prefisso internazionale', 'number'], ['Telefonnummer inkl. Vorwahl', 'number'], ['Téléphone avec indicatif', 'number'],
    ['Te\u0301le\u0301phone avec indicatif', 'number'], ['Handy mit Landesvorwahl', 'number'],
    ['Country Phone Code', 'prefix'], ['Telefon Vorwahl', 'prefix'], ['Prefisso internazionale', 'prefix'], ['Phone country code', 'prefix'], ['Indicatif te\u0301le\u0301phonique', 'prefix'],
    ['Country code', 'asked-prefix'], ['Vorwahl', 'asked-prefix'], ['Select country code', 'asked-prefix'],
  ];
  const EXPECT: Record<Reading, string> = { first: 'identity:firstName', second: 'ask', model: 'ask', number: 'identity:phone', prefix: 'answer:Svizzera', 'asked-prefix': 'ask' };

  it('the rules read each caption as expected', async () => {
    const fields = TABLE.map(([label, reading]) => ({ kind: 'text', label, required: true, expect: EXPECT[reading] }));
    const rows = (await runBench([caseOf(fields)], { codexFor: noModel })).cases[0].fields.map((row: any) => [row.label, row.outcome]);
    expect(rows).toEqual(TABLE.map(([label]) => [label, 'right']));
  });

  it('a second name, or a segment that names both, is a second-name caption; the others are not', () => {
    for (const [label, reading] of TABLE) expect(isSecondNameLabel(label), label).toBe(reading === 'second' || reading === 'model');
  });

  it('a second name keeps the shape of a name', () => {
    for (const [label] of TABLE.filter(([, reading]) => reading === 'second' || reading === 'model')) expect(expectedValueShape({ label, kind: 'text' }), label).toBe('name');
  });
});

describe('the bench report counts', () => {
  it('an explicit maxOptions of 0 keeps no option, and a failed button reading is an error, not no button', async () => {
    const snapshot = { url: 'https://employer.example/apply', fields: [{ kind: 'select', label: 'Country', required: true, options: ['A', 'B'] }], buttons: [] };
    const zero = anonymizeSnapshot(snapshot as any, { id: 'x', maxOptions: 0 }) as any;
    expect(zero.fields[0].options ?? []).toEqual([]);
    expect(await finalButtonOf(null as any)).toBe('error');
  });
});
