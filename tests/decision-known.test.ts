import { beforeEach, describe, expect, it, vi } from 'vitest';
import { decide, resetDecisionModelState } from '../functions/src/lib/decisionModel.js';
import { redactPersonalData } from '../functions/src/lib/decisionRedaction.js';
import { aliasNameWords, knownValuesOf, mailboxNames, recipientNamesOf } from '../functions/src/lib/decisionKnown.js';

// Every name, address and number here is invented.
const ORDER = { applicantName: 'Anna Beispiel', applicantEmail: 'anna@example.test', candidateAlias: { address: 'anna.beispiel.k3j2@alias.example.test' } };

describe('what is struck out before a text goes to the model', () => {
  it('strikes the name the CV and the profile spell differently from the order', () => {
    const known = knownValuesOf(ORDER, { fullName: 'Anna-Maria Beispielmann', firstName: 'Anna-Maria', lastName: 'Beispielmann' });
    const out = redactPersonalData('Liebe Anna-Maria Beispielmann, wir haben Ihre Bewerbung erhalten. Beispielmann, Anna-Maria', known);
    expect(out).not.toMatch(/Beispielmann|Anna-Maria/);
    expect(out).toContain('Bewerbung erhalten');
  });

  it('strikes a name written only in the recipient line of the message and in the alias', () => {
    const headers: Array<[string, string]> = [['to', '"Zoe Muster-Probe" <zoe.muster.a1b2@alias.example.test>'], ['subject', 'x']];
    expect(recipientNamesOf(headers)).toEqual(['Zoe Muster-Probe']);
    const known = knownValuesOf(
      { candidateAlias: { address: 'zoe.muster.a1b2@alias.example.test' } },
      {},
      { recipientNames: recipientNamesOf(headers) },
    );
    const out = redactPersonalData('Hallo Zoe, danke Muster-Probe. Wir melden uns bei muster.', known);
    expect(out).not.toMatch(/Zoe|Muster|alias\.example/);
    expect(out).toContain('Wir melden uns');
  });

  it('strikes a name glued to the greeting and a name without its accents', () => {
    const known = knownValuesOf({ applicantName: 'Chloé Müller' }, { lastName: 'Straße-Beispiel' });
    const out = redactPersonalData('CiaoMuller, grazie. Gentile CHLOE MULLER, saluti. HalloChloé!', known);
    expect(out).not.toMatch(/Muller|Müller|Chlo/i);
    expect(out).toContain('grazie');
  });

  it('keeps the rule that a plain known value is not struck inside a longer word', () => {
    expect(redactPersonalData('Annabelle and Anna', ['Anna'])).toBe('Annabelle and [personal]');
  });

  it('does not strike a short name word inside common words', () => {
    const out = redactPersonalData('Ihre Bewerbung ist eingegangen. Ida schreibt.', knownValuesOf({ applicantName: 'Ida Roth' }));
    expect(out).toContain('Bewerbung');
    expect(out).toContain('eingegangen');
  });

  it('reads the names of a mailbox list and of an alias', () => {
    expect(mailboxNames('Anna Beispiel <a@example.test>, b@example.test, "Roth, Ida" <c@example.test>')).toEqual(['Anna Beispiel', 'Roth, Ida']);
    expect(aliasNameWords('anna.beispiel.k3j2@alias.example.test')).toEqual(['anna', 'beispiel']);
    expect(aliasNameWords('c-abcdefghij@alias.example.test')).toEqual([]);
  });
});

describe('decide with the known values behind a function', () => {
  beforeEach(() => { resetDecisionModelState(); });
  const questions = [{ name: 'sent', type: 'predicate', instructions: 'Has the employer received it?' }];
  const config = (mode: string) => ({ DECISION_USE_PORTAL_PAGE: mode, DECISION_API_ENABLED: '1', DECISION_API_KEY: 'test-key' });
  const fetchImpl = async () => ({ ok: true, status: 200, json: async () => ({ answers: [{ name: 'sent', probability: 0.01 }] }) });

  it('does not read them while the use is off', async () => {
    const known = vi.fn(async () => ['Anna']);
    await decide({ text: 'Pagina inventata', questions, use: 'portal_page', known }, { config: config('off'), readRemote: async () => '', fetchImpl });
    expect(known).not.toHaveBeenCalled();
  });

  it('strikes them out of what is sent, and a function that fails sends nothing', async () => {
    const bodies: string[] = [];
    const spy = async (_url: string, init: any) => { bodies.push(String(init.body)); return fetchImpl(); };
    await decide({ text: 'Pagina di Anna Beispiel', questions, use: 'portal_page', known: async () => ({ name: 'Anna Beispiel' }) }, { config: config('on'), readRemote: async () => '', fetchImpl: spy as any });
    expect(bodies[0]).not.toContain('Beispiel');
    const failed = await decide({ text: 'Pagina inventata', questions, use: 'portal_page', known: async () => { throw new Error('boom'); } }, { config: config('on'), readRemote: async () => '', fetchImpl: spy as any });
    expect(failed.sent).toMatchObject({ answer: null, reason: 'known_unavailable' });
    expect(bodies).toHaveLength(1);
  });
});
