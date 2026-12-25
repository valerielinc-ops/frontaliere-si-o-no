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

  it('keeps office mailboxes written in two parts', () => {
    const kept = ['rekrutierung.zh', 'studio.medico', 'pflegeteam.nord', 'pflege.dienst', 'empfang.praxis', 'anmeldung.radiologie',
      'notfall.station', 'accueil.cabinet', 'secretariat.medical', 'ufficio.personale', 'segreteria.studio', 'risorse.umane']
      .map((local) => `${local}@beispiel-klinik.ch`).join(', ');
    expect(stripPersonEmails(kept)).toBe(kept);
  });

  it('takes an address with a number as a person too', () => {
    for (const address of ['v.muster2@beispiel.ch', 'vorname.muster84@beispiel.ch']) {
      expect(stripPersonEmails(`Schreib an ${address}`), address).not.toContain(address);
    }
  });

  // One word is a surname only when the ad itself calls somebody so.
  it('takes a first name with an initial when the text writes the name', () => {
    for (const text of [
      'Fragen beantwortet Ruth Muster: ruth.m@beispiel.ch',
      'Auskunft: Muster Ruth, ruth_m@beispiel.ch',
      'Melde dich bei Frau Ruth, ruth.m@beispiel.ch',
    ]) {
      expect(stripPersonEmails(text), text).not.toContain('@beispiel');
    }
    const unnamed = 'Bewerbungen an haus.b@beispiel.ch';
    expect(stripPersonEmails(unnamed)).toBe(unnamed);
  });

  it('takes a one-word address when the text names that person', () => {
    for (const text of [
      'Bei Fragen hilft Vera Muster gerne weiter: muster@beispiel.ch',
      'Auskunft gibt Frau Muster: muster@beispiel.ch',
      'Kontakt: Vera Muster, Leiterin Pflege (vera@beispiel.ch)',
      'Auskunft gibt Frau Vera Muster: vmuster@beispiel.ch',
      'Herr Müller hilft: mueller2@beispiel.ch',
    ]) {
      expect(stripPersonEmails(text), text).not.toMatch(/@beispiel/);
    }
  });

  it('keeps a one-word address the text does not tie to a person', () => {
    for (const text of ['Schreib an muster@beispiel.ch', 'Bereich Finanzen, Leitung offen: finanzen@beispiel.ch']) {
      expect(stripPersonEmails(text), text).toBe(text);
    }
  });
});
