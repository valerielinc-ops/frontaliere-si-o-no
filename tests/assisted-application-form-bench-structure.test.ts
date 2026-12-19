import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { anonymizeSnapshot, assertAnonymous, noModel, runBench, scrubText, scrubUrl } from '../scripts/assisted-application/lib/portal/form-bench.mjs';
import { main } from '../scripts/assisted-application/form-bench.mjs';

// Invented employers and people throughout: «Acme SA», «Ada Rossi».
const tmp: string[] = [];
afterEach(() => { while (tmp.length) rmSync(tmp.pop() as string, { recursive: true, force: true }); });

describe('the address of a case never carries the employer', () => {
  it.each([
    ['https://acme-sa.wd3.myworkdayjobs.com/en-US/Careers/job/Lugano/Title_R1', 'https://tenant.wd3.myworkdayjobs.com/<slug>/<slug>/job/<slug>/<slug>'],
    ['https://recruitingapp-2761.umantis.com/Vacancies/2806/Description/4', 'https://tenant.umantis.com/<slug>/<id>/<slug>/<id>'],
    ['https://acmesa.pinpointhq.com/en/postings/abc', 'https://tenant.pinpointhq.com/<slug>/postings/<slug>'],
    ['https://acme-sa.avature.net/careers/Apply', 'https://tenant.avature.net/<slug>/apply'],
    ['https://acme-sa.jobs.personio.de/job/123', 'https://tenant.jobs.personio.de/job/<id>'],
    ['https://acme-sa.teamtailor.com/jobs/1-x', 'https://tenant.teamtailor.com/jobs/<slug>'],
    ['https://acme-sa.recruitee.com/o/x/c/new', 'https://tenant.recruitee.com/o/<slug>/c/new'],
    ['https://boards.greenhouse.io/acmesa/jobs/123', 'https://boards.greenhouse.io/<slug>/jobs/<id>'],
    ['https://jobs.lever.co/acmesa/0b1c2d3e-0000-4000-8000-000000000001/apply', 'https://jobs.lever.co/<slug>/<id>/apply'],
    ['https://jobs.ashbyhq.com/acmesa/0b1c2d3e-0000-4000-8000-000000000001/application', 'https://jobs.ashbyhq.com/<slug>/<id>/application'],
    ['https://apply.workable.com/acmesa/j/ABC123/', 'https://apply.workable.com/<slug>/j/<slug>'],
    ['https://jobs.smartrecruiters.com/AcmeSA/123-engineer', 'https://jobs.smartrecruiters.com/<slug>/<slug>'],
    ['https://acme-sa.successfactors.com/career?company=acmesa', 'https://tenant.successfactors.com/<slug>'],
    ['https://career5.successfactors.eu/career?company=acmesa', 'https://career5.successfactors.eu/<slug>'],
    ['https://careers.acme-sa.example/jobs/12345/apply', 'https://employer.example/jobs/<id>/apply'],
  ])('%s', (url, expected) => {
    expect(scrubUrl(url)).toBe(expected);
    // What a case keeps is its own fixed point: scrubbing it again changes nothing.
    expect(scrubUrl(expected)).toBe(expected);
  });
});

describe('file names', () => {
  it('become file.<ext> wherever they appear, and an accept list is not one', () => {
    expect(scrubText('Delete cv_ada_rossi.PDF (2) and Foto-Ada.jpeg or lettera.docx')).toBe('Delete file.pdf (2) and file.jpeg or file.docx');
    expect(scrubText('Accepted: .pdf,.doc,.docx, image/*')).toBe('Accepted: .pdf,.doc,.docx, image/*');
    const made = anonymizeSnapshot({
      url: 'https://acme-sa.wd3.myworkdayjobs.com/x/job/y',
      fields: [{ kind: 'file', label: 'Lebenslauf_Ada_Rossi.pdf hochladen', accept: '.pdf', options: ['scan_ada.png'] }],
      buttons: [{ text: 'Delete cv_ada_rossi.odt' }, { text: 'Remove Ada.rtf' }],
    }, { id: 'files' });
    expect(JSON.stringify(made)).not.toMatch(/ada|rossi|acme/i);
    expect(made.buttons.map((button: any) => button.text)).toEqual(['Delete file.odt', 'Remove file.rtf']);
    expect(assertAnonymous(made)).toEqual([]);
    expect(assertAnonymous({ ...made, buttons: [{ text: 'cv_ada.pdf' }] }).join('\n')).toContain('file name');
  });
});

describe('assertAnonymous with the redacted terms', () => {
  const clean = { schema: 1, id: 'c', provider: 'unknown', source: 'x', pageUrl: 'https://employer.example/jobs', fields: [{ kind: 'text', label: 'First name', required: true }], buttons: [] };
  const redact = ['Acme SA', 'Müller'];

  it('finds a term anywhere, in any case, accents or separators, without printing it', () => {
    expect(assertAnonymous(clean, { redact })).toEqual([]);
    const spellings: Array<[string, (value: string) => any]> = [
      ['label', (value) => ({ ...clean, fields: [{ ...clean.fields[0], label: `Why ${value}?` }] })],
      ['option', (value) => ({ ...clean, fields: [{ ...clean.fields[0], kind: 'select', options: [value] }] })],
      ['button', (value) => ({ ...clean, buttons: [{ text: value }] })],
      ['section', (value) => ({ ...clean, fields: [{ ...clean.fields[0], section: value }] })],
    ];
    for (const [where, build] of spellings) {
      for (const value of ['Acme SA', 'acme-sa', 'ACMESA', 'Äcme S.A.', 'mueller Acmesa', 'MULLER']) {
        const found = assertAnonymous(build(value), { redact });
        const expected = value.toLowerCase().includes('mueller') && !/acme/i.test(value) ? [] : null;
        if (expected) continue;
        expect(found.length, `${where}: ${value}`).toBeGreaterThan(0);
        expect(found.join('\n')).not.toMatch(/acme|müller|muller/i);
      }
    }
  });

  it('looks at the address and its path as well', () => {
    expect(assertAnonymous({ ...clean, pageUrl: 'https://tenant.wd3.myworkdayjobs.com/acme-sa/job' }, { redact }).join('\n')).toContain('redact term #1');
    expect(assertAnonymous({ ...clean, pageUrl: 'https://acmesa.example/jobs' }, { redact }).join('\n')).toContain('redact term #1');
  });

  it('a short term must be a whole word, so «SA» does not reject «Salary»', () => {
    const page = (label: string) => ({ ...clean, fields: [{ ...clean.fields[0], label }] });
    expect(assertAnonymous(page('Salary expectation'), { redact: ['SA'] })).toEqual([]);
    expect(assertAnonymous(page('Employer, SA'), { redact: ['SA'] }).length).toBeGreaterThan(0);
  });

  it('the anonymize command refuses a case that keeps the employer in another spelling, and writes nothing', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'form-bench-'));
    tmp.push(dir);
    const file = path.join(dir, 'snapshot.json');
    writeFileSync(file, JSON.stringify({ url: 'https://careers.example/apply', fields: [{ kind: 'text', label: 'Why Acme-SA?', required: true }], buttons: [] }));
    await expect(main(['anonymize', file, '--id', 'x', '--redact', 'Acme SA', '--out', path.join(dir, 'out')], { out: () => {} })).rejects.toThrow(/not anonymous, nothing written: .*redact term #1/);
  });
});

describe('the report without expectations', () => {
  const caseOf = (id: string, fields: any[], buttons: any[], pageUrl = 'https://employer.example/apply') => ({ schema: 1, id, provider: 'unknown', source: 'invented', pageUrl, fields, buttons });

  it('says, for each case, what the rules filled, what they put to the candidate, what is left to the model and the final button', async () => {
    const report = await runBench([
      caseOf('last-page', [
        { kind: 'text', label: 'First name', required: true },
        { kind: 'text', label: 'Email', required: true },
        { kind: 'text', label: 'Why do you want this job?', required: true },
        { kind: 'text', label: 'Anything else?', required: false },
      ], [{ text: 'Submit application' }]),
      caseOf('login', [{ kind: 'text', label: 'Anything else?', required: false }], [{ text: 'Create account' }]),
    ], { codexFor: noModel });
    const [last, login] = report.cases as any[];
    expect(last.rules).toEqual({ filled: 2, asked: 1, left: 1 });
    expect(last.finalButton).toBe('submit');
    expect(login.rules).toEqual({ filled: 0, asked: 0, left: 1 });
    expect(login.finalButton).toBe('none');
    expect(last.unjudged).toBe(4);
    expect(report.totals).toMatchObject({ rules: { filled: 2, asked: 1, left: 2 }, finalButton: { submit: 1, next: 0, none: 1 } });
    const lines: string[] = [];
    const dir = mkdtempSync(path.join(os.tmpdir(), 'form-bench-'));
    tmp.push(dir);
    writeFileSync(path.join(dir, 'a.json'), JSON.stringify(caseOf('last-page', [{ kind: 'text', label: 'First name', required: true }], [{ text: 'Submit application' }])));
    await main(['run', '--cases', dir], { out: (text: string) => lines.push(text) });
    expect(lines.join('\n')).toMatch(/last-page \[unknown\] right 0 .* unjudged 1\n  rules: filled 1 · asked 0 · left to the model 0 · final button submit/);
    expect(lines.join('\n')).toMatch(/RULES filled 1 · asked 0 · left to the model 0 · final button: submit 1 · next 0 · none 0/);
  });
});

describe('optional fields that are the candidate\'s own', () => {
  const field = (label: string, extra: any = {}) => ({ kind: 'text', label, required: false, ...extra });
  const run = async (fields: any[]) => {
    const { runCase } = await import('../scripts/assisted-application/lib/portal/form-bench.mjs');
    const { inventedCandidate } = await import('../scripts/assisted-application/lib/portal/form-bench.mjs');
    const candidate = await inventedCandidate();
    const result = await runCase({ schema: 1, id: 'optional', provider: 'unknown', source: 'invented', pageUrl: 'https://employer.example/apply', fields, buttons: [] }, { candidate, codexFor: noModel });
    return result.fields.map((row: any) => row.action ? `${row.label}=${row.value}` : `${row.label}=-`);
  };

  it('phone, mobile, e-mail, first and last name are filled from the identity, however they are captioned', async () => {
    expect(await run([field('Telefono'), field('Cellulare'), field('Mobile number'), field('firstName'), field('lastName'), field('email'), field('Vorname')])).toEqual([
      'Telefono=+41 79 000 00 00', 'Cellulare=+41 79 000 00 00', 'Mobile number=+41 79 000 00 00',
      'firstName=Ada', 'lastName=Rossi', 'email=ada.rossi@example.test', 'Vorname=Ada',
    ]);
  });

  it('never for another person, a second name, a choice, a prefix or what the page already holds', async () => {
    expect(await run([
      field('Referee email'), field('Emergency contact phone'), field('Reference name'), field('Employer phone'),
      field('Secondo nome'), field('Middle name'), field('Zweiter Vorname'),
      field('Phone Device Type', { kind: 'select', options: ['Mobile', 'Home'] }), field('Country Phone Code'),
    ])).toEqual([
      'Referee email=-', 'Emergency contact phone=-', 'Reference name=-', 'Employer phone=-',
      'Secondo nome=-', 'Middle name=-', 'Zweiter Vorname=-',
      'Phone Device Type=-', 'Country Phone Code=-',
    ]);
  });

  it('and not over what the portal already shows', async () => {
    const { caseToSnapshot, inventedCandidate } = await import('../scripts/assisted-application/lib/portal/form-bench.mjs');
    const { planPage } = await import('../scripts/assisted-application/lib/portal/plan.mjs');
    const snapshot = caseToSnapshot({ schema: 1, id: 'held', provider: 'unknown', source: 'invented', pageUrl: 'https://employer.example/apply', fields: [field('Telefono')], buttons: [] });
    snapshot.fields[0].value = '079 111 22 33';
    const plan = await planPage({ snapshot, candidate: await inventedCandidate(), candidateLocale: 'en', codex: async () => ({ actions: [], missingRequired: [] }) });
    expect(plan.actions).toEqual([]);
  });
});

describe('from-report: the bench reads the pages of a run report', () => {
  const field = (label: string, extra: any = {}) => ({ kind: 'text', label, required: false, ...extra });
  const page = (url: string, labels: string[], extra: any = {}) => ({ schema: 1, id: 'runner-page', provider: 'unknown', source: 'runner snapshot', pageUrl: url, fields: labels.map((label) => field(label)), buttons: [{ text: 'Next' }], ...extra });
  const write = (report: any) => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'form-bench-'));
    tmp.push(dir);
    const file = path.join(dir, 'report.json');
    writeFileSync(file, JSON.stringify(report));
    return { dir, file, out: path.join(dir, 'cases') };
  };
  const read = (out: string) => readdirSync(out).sort().map((name) => JSON.parse(readFileSync(path.join(out, name), 'utf8')));

  it('writes one case for each page with fields, once for a repeated signature, and none for the pages without', async () => {
    const first = page('https://employer.example/<slug>/apply', ['First name', 'Email']);
    const second = page('https://employer.example/<slug>/confirmation', ['Country']);
    const { file, out } = write({ applyUrl: 'x', evidence: { formStructures: [
      { ...first, signature: 'x' }, { ...second }, { ...first, pageUrl: 'https://employer.example/<slug>/apply' },
      { skipped: 'not_anonymous', problems: 1 }, page('https://employer.example/<slug>/thanks', []),
    ] } });
    const lines: string[] = [];
    const result: any = await main(['from-report', file, '--out', out], { out: (text: string) => lines.push(text) });
    const cases = read(out);
    expect(cases).toHaveLength(2);
    expect(cases.map((made: any) => made.fields.map((f: any) => f.label))).toEqual(expect.arrayContaining([['First name', 'Email'], ['Country']]));
    expect(cases.every((made: any) => /^report-[a-p]{12}$/.test(made.id) && made.schema === 1 && !('signature' in made))).toBe(true);
    expect(result).toMatchObject({ duplicates: 1, skipped: 1, empty: 1, refused: [] });
    expect(lines.join('\n')).toMatch(/written 2 case\(s\).*\nleft out: 1 repeated, 1 not kept by the runner, 1 without fields, 0 not anonymous/);
    // The cases run in the bench like any other.
    const report = await runBench(cases, { codexFor: noModel });
    expect(report.cases).toHaveLength(2);
  });

  it('takes formStructure when the report has no list, as the reports before this change', async () => {
    const { file, out } = write({ evidence: { formStructure: page('https://employer.example/<slug>/apply', ['First name']) } });
    await main(['from-report', file, '--out', out, '--prefix', 'old-report'], { out: () => {} });
    expect(read(out).map((made: any) => made.id)).toEqual([expect.stringMatching(/^old-report-[a-p]{12}$/)]);
  });

  it('a report with only buttons writes nothing', async () => {
    const { file, out } = write({ evidence: { formStructure: page('https://employer.example/<slug>/thanks', []) } });
    const result: any = await main(['from-report', file, '--out', out], { out: () => {} });
    expect(result.cases).toEqual([]);
    expect(existsSync(out)).toBe(false);
  });

  it('the blocklist and the anonymity check look again: the page that fails is not written, the others are', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'form-bench-'));
    tmp.push(dir);
    const blocklist = path.join(dir, 'blocklist.txt');
    writeFileSync(blocklist, '# invented\nmarmellata\n');
    const { file, out } = write({ evidence: { formStructures: [
      page('https://employer.example/<slug>/apply', ['First name']),
      page('https://employer.example/<slug>/confirmation', ['Do you like Marmellata?']),
      page('https://employer.example/<slug>/thanks', ['Write to ada.rossi@example.test']),
      page('https://real-employer.example/jobs/42', ['Country']),
    ] } });
    const lines: string[] = [];
    const result: any = await main(['from-report', file, '--out', out, '--blocklist', blocklist], { out: (text: string) => lines.push(text) });
    expect(read(out).map((made: any) => made.fields[0].label)).toEqual(['First name']);
    expect(result.refused).toHaveLength(3);
    expect(lines.join('\n')).toMatch(/3 not anonymous .*blocklist.*email.*url/s);
  });

  it('needs the report and --out', async () => {
    await expect(main(['from-report'], { out: () => {} })).rejects.toThrow(/usage: from-report/);
  });
});
