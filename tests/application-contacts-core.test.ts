import { describe, expect, it } from 'vitest';
import {
  carriesContactDetails,
  cleanMessage,
  companyCore,
  contactRecord,
  contactsModeOf,
  contactsMode,
  contactView,
  exclusionKey,
  isHrRole,
  MAX_CONTACTS,
  pageNamesPerson,
  selectContacts,
  usableSourceUrl,
} from '../functions/src/applicationContactsCore.js';

// Invented company and people only.
const COMPANY = 'Officine Lago Verde SA';
const PAGE = 'Officine Lago Verde SA – Il nostro team. Marta Bellavista, Direttrice di produzione presso Officine Lago Verde SA. Luca Ferraris, Responsabile risorse umane.';

describe('the switch', () => {
  it('is off unless the value says shadow or on', async () => {
    expect(contactsModeOf(undefined)).toBe('off');
    expect(contactsModeOf('')).toBe('off');
    expect(contactsModeOf('true')).toBe('off');
    expect(contactsModeOf(' ON ')).toBe('on');
    expect(contactsModeOf('shadow')).toBe('shadow');
    expect(await contactsMode({ env: {}, read: null })).toBe('off');
    expect(await contactsMode({ env: {}, read: async () => 'on' })).toBe('on');
    expect(await contactsMode({ env: { APPLICATION_CONTACTS: 'shadow' }, read: async () => 'on' })).toBe('shadow');
    expect(await contactsMode({ env: {}, read: async () => { throw new Error('rc down'); } })).toBe('off');
  });
});

describe('a page that backs a person', () => {
  it('needs the full name, the company and the role on the page itself', () => {
    expect(pageNamesPerson({ text: PAGE, name: 'Marta Bellavista', company: COMPANY, role: 'Direttrice di produzione' })).toEqual({ ok: true });
  });

  it('discards a source that does not name the person', () => {
    const result = pageNamesPerson({ text: PAGE, name: 'Giulia Montanari', company: COMPANY, role: 'Direttrice di produzione' });
    expect(result).toEqual({ ok: false, reason: 'name_not_on_page' });
  });

  it('discards a page that does not name the company, and a role the page does not word that way', () => {
    expect(pageNamesPerson({ text: 'Marta Bellavista, Direttrice di produzione', name: 'Marta Bellavista', company: COMPANY, role: 'Direttrice di produzione' }).reason).toBe('company_not_on_page');
    expect(pageNamesPerson({ text: PAGE, name: 'Marta Bellavista', company: COMPANY, role: 'Amministratrice delegata' }).reason).toBe('role_not_on_page');
  });

  it('does not take a first name or a surname alone for the person', () => {
    expect(pageNamesPerson({ text: PAGE, name: 'Marta', company: COMPANY, role: 'Direttrice di produzione' }).reason).toBe('name_invalid');
    expect(pageNamesPerson({ text: `${COMPANY} Marta Verdi, Direttrice di produzione`, name: 'Marta Bellavista', company: COMPANY, role: 'Direttrice di produzione' }).reason).toBe('name_not_on_page');
  });

  it('reads accents and the reversed order of a team list', () => {
    const text = 'Officine Lago Verde – Équipe: BELLAVISTA, Märta – Directrice générale chez Officine Lago Verde';
    expect(pageNamesPerson({ text, name: 'Marta Bellavista', company: 'Officine Lago Verde', role: 'Directrice générale' }).ok).toBe(true);
  });

  describe('the role has to sit next to the name', () => {
    const filler = Array.from({ length: 20 }, (_, i) => `parola${i}`).join(' ');
    const crowded = `Officine Lago Verde SA. Anna Verdi, Direttrice commerciale presso Officine Lago Verde SA. ${filler} Bruno Neri, Capo cantiere presso Officine Lago Verde.`;

    it('refuses the role of another person on a page with many people', () => {
      expect(pageNamesPerson({ text: crowded, name: 'Bruno Neri', company: COMPANY, role: 'Direttrice commerciale' })).toEqual({ ok: false, reason: 'role_not_attributed' });
    });

    it('accepts the same role when it stands beside the name', () => {
      expect(pageNamesPerson({ text: crowded, name: 'Bruno Neri', company: COMPANY, role: 'Capo cantiere' })).toEqual({ ok: true });
      expect(pageNamesPerson({ text: crowded, name: 'Anna Verdi', company: COMPANY, role: 'Direttrice commerciale' })).toEqual({ ok: true });
    });

    it('accepts a role that comes before the name', () => {
      const text = `Officine Lago Verde SA. Capo cantiere presso Officine Lago Verde, Bruno Neri. ${filler}`;
      expect(pageNamesPerson({ text, name: 'Bruno Neri', company: COMPANY, role: 'Capo cantiere' })).toEqual({ ok: true });
    });

    it.each([
      'Officine Lago Verde SA apre una sede. Bruno Neri, Capo cantiere presso Impianti Nuvola.',
      'Officine Lago Verde SA e Impianti Nuvola Sagl annunciano che Bruno Neri è Capo cantiere presso Officine Lago Verde SA.',
      'Bruno Neri, Capo cantiere presso Officine Lago Verde e Impianti Nuvola.',
      'Bruno Neri, Capo cantiere presso Officine Lago Verde Nuvola.',
    ])('rejects ambiguous or wrong attribution in %s', (text) => {
      expect(pageNamesPerson({ text, name: 'Bruno Neri', company: COMPANY, role: 'Capo cantiere' }).reason).toBe('role_not_attributed');
    });

  });

  it('cannot verify a company whose name is only a legal form', () => {
    expect(companyCore('SA')).toBe('');
    expect(pageNamesPerson({ text: PAGE, name: 'Marta Bellavista', company: 'SA', role: 'Direttrice di produzione' }).reason).toBe('company_unverifiable');
  });
});

describe('who is kept', () => {
  const person = (name: string, role: string) => ({ name, role, sourceUrl: 'https://example.ch/team', sourceTitle: 'Team' });

  it('keeps at most three people, and at most one of the human-resources side', () => {
    const chosen = selectContacts([
      person('Anna Rossi', 'Responsabile risorse umane'),
      person('Bruno Verdi', 'Direttore di produzione'),
      person('Carla Neri', 'HR Business Partner'),
      person('Dario Gialli', 'Capo reparto logistica'),
      person('Elena Blu', 'Responsabile qualità'),
    ], { company: COMPANY });
    expect(chosen.map((item) => item.name)).toEqual(['Anna Rossi', 'Bruno Verdi', 'Dario Gialli']);
    expect(chosen.filter((item) => isHrRole(item.role))).toHaveLength(1);
    expect(chosen.length).toBeLessThanOrEqual(MAX_CONTACTS);
  });

  it('keeps nobody twice and nobody on the opposition list', () => {
    const excluded = new Set([exclusionKey('Bruno Verdi', COMPANY)]);
    const chosen = selectContacts([
      person('Anna Rossi', 'Direttrice'), person('anna  ROSSI', 'Direttrice'), person('Bruno Verdi', 'Direttore'),
    ], { company: COMPANY, excluded });
    expect(chosen.map((item) => item.name)).toEqual(['Anna Rossi']);
  });

  it('keys the opposition by name and company, whatever the case, accents, order or legal form', () => {
    const key = exclusionKey('Marta Bellavista', 'Officine Lago Verde SA');
    expect(key).toMatch(/^[0-9a-f]{64}$/);
    expect(exclusionKey('BELLAVISTA marta', 'officine lago verde')).toBe(key);
    expect(exclusionKey('Marta Bellavista', 'Altra Azienda')).not.toBe(key);
    expect(key).not.toContain('bellavista');
  });
});

describe('the record kept', () => {
  it('has exactly the fields of the sheet and no address or phone', () => {
    const record = contactRecord({
      name: 'Marta Bellavista', role: 'Direttrice di produzione', sourceUrl: 'https://example.ch/team#x', sourceTitle: '',
      message: 'Gentile Marta Bellavista, mi sono candidata come tecnica.', email: 'marta@example.ch', phone: '+41 91 000 00 00',
    }, { verifiedAt: 1700000000000 });
    expect(Object.keys(record!).sort()).toEqual(['message', 'name', 'role', 'sourceTitle', 'sourceUrl', 'verifiedAt']);
    expect(record!.sourceUrl).toBe('https://example.ch/team');
    expect(record!.sourceTitle).toBe('example.ch');
    expect(JSON.stringify(record)).not.toMatch(/@|\+41/);
  });

  it('drops a message that carries an address, a link or a phone number, or runs past 500 characters', () => {
    expect(cleanMessage('Scrivimi a marta@example.ch')).toBe('');
    expect(cleanMessage('Vedi https://example.ch/cv')).toBe('');
    expect(cleanMessage('Chiamami al +41 79 123 45 67')).toBe('');
    expect(carriesContactDetails('Telefono 091 123 45 67')).toBe(true);
    expect(cleanMessage('x'.repeat(501))).toBe('');
    expect(cleanMessage('x'.repeat(500))).toHaveLength(500);
    expect(cleanMessage('Buongiorno,\n\nmi sono candidata.')).toContain('mi sono candidata');
  });

  it('refuses a source that is not an https page of the open web, or is a social network', () => {
    expect(usableSourceUrl('http://example.ch/team')).toBe('');
    expect(usableSourceUrl('https://user:pw@example.ch/team')).toBe('');
    expect(usableSourceUrl('https://www.linkedin.com/in/someone')).toBe('');
    expect(usableSourceUrl('javascript:alert(1)')).toBe('');
    expect(contactRecord({ name: 'Marta Bellavista', role: 'Direttrice', sourceUrl: 'https://it.linkedin.com/in/x' }, { verifiedAt: 1 })).toBeNull();
  });

  it('applies the opposition list again when the page reads a record', () => {
    const stored = { name: 'Marta Bellavista', role: 'Direttrice', sourceUrl: 'https://example.ch/team', sourceTitle: 'Team', verifiedAt: 1, message: '' };
    expect(contactView(stored, { company: COMPANY })).toMatchObject({ name: 'Marta Bellavista' });
    expect(contactView(stored, { company: COMPANY, excluded: new Set([exclusionKey('Marta Bellavista', COMPANY)]) })).toBeNull();
  });
});
