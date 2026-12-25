// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { buildSpitexChDescription } from '../scripts/lib/spitex-ch-job-parser.mjs';
import { stripPersonEmails } from '../scripts/lib/strip-contact-pii.mjs';

// #23362: the source writes a named contact's address into the ad text.
describe('personal e-mail addresses in vacancy descriptions', () => {
  it('leaves the Spitex description without them', () => {
    const body = `<p>${'Wir suchen eine Pflegefachperson für die ambulante Versorgung unserer Klientinnen und Klienten. '.repeat(6)}</p>`
      + '<p>Sende deine Bewerbung an vorname.muster@spitex-beispiel.ch.</p>';
    const text = buildSpitexChDescription(body, '');
    expect(text).not.toContain('vorname.muster@');
    expect(text).toContain('Sende deine Bewerbung an die im Originalinserat genannte E-Mail-Adresse.');
  });

  it('keeps the mailboxes of the employer', () => {
    const kept = 'bewerbungen@spitex-beispiel.ch, jobs.pflege@spitex-beispiel.ch, hr@spitex-beispiel.ch, aarau.nord@spitex-aarau.ch';
    expect(stripPersonEmails(kept)).toBe(kept);
    expect(stripPersonEmails('Écrivez à v.muster@exemple.ch', 'fr')).toBe('Écrivez à l’adresse e-mail indiquée dans l’annonce d’origine');
  });
});
