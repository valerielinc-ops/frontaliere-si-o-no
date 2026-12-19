/**
 * The form planner's secondary fields: the telephone extension and kind, the name of someone who is NOT the candidate, and the
 * street beside a house number of its own. The bench of the real forms (82 forms, 793 fields) found each of them wrong; the
 * labels below are the classes of those captions in the four portal languages, every value is invented.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';
import { extractFields, extractFieldsInPage } from '../scripts/assisted-application/lib/portal/fields.mjs';
import { markStreetHouseNumberPairs, streetPairRole } from '../scripts/assisted-application/lib/portal/address-pair.mjs';
import { candidateAnswerForField, guardPlan, questionTopic } from '../scripts/assisted-application/lib/portal/plan.mjs';
import { standardFieldRole } from '../scripts/assisted-application/lib/portal/ats-form-rules.mjs';
import { streetNameWithoutNumber } from '../scripts/assisted-application/lib/portal/residence-address.mjs';

const extension = resolve(fileURLToPath(new URL('..', import.meta.url)), 'scripts/assisted-application/extension');
const applyControlSource = readFileSync(resolve(extension, 'apply-control.js'), 'utf8');
const fillerSource = readFileSync(resolve(extension, 'filler.js'), 'utf8');

const candidate = {
  identity: {
    firstName: 'Anna', lastName: 'Muster', fullName: 'Anna Muster', email: 'anna.muster@example.test', phone: '+39 333 1234567',
    address: { street: 'Via Esempio 1', postalCode: '22100', city: 'Como', country: 'Italia' },
  },
  profile: {}, answers: [],
};
const text = (label: string, extra: Record<string, unknown> = {}) => ({ id: 'f1', kind: 'text', inputType: 'text', label, context: '', section: '', required: false, value: '', ...extra });
const choice = (label: string, options: string[], extra: Record<string, unknown> = {}) => ({
  id: 'f2', kind: 'select', label, context: '', section: '', required: true, value: '', options: options.map((option) => ({ label: option, value: option })), ...extra,
});
const answer = (field: Record<string, unknown>) => candidateAnswerForField(candidate, field);

describe('telephone extension and device type take no telephone number', () => {
  const extensions = ['Phone Extension', 'Phone Extension*', 'Extension', 'Telefon Durchwahl', 'Durchwahl (Telefon)', 'Telefono interno', 'Numero di telefono (interno)', 'Poste téléphonique', 'Téléphone - poste', 'Phone ext.', 'Telephone Ext'];
  const deviceTypes = ['Phone Device Type', 'Phone Device Type*', 'Phone Type', 'Telefontyp', 'Telefon-Typ', 'Gerätetyp (Telefon)', 'Tipo di telefono', 'Tipo di dispositivo telefonico', 'Type de téléphone', "Type d'appareil (téléphone)"];

  it.each(extensions)('never answers «%s» with the number, and the topic is not the phone', (label) => {
    expect(questionTopic(label, '', text(label))).not.toBe('phone');
    expect(answer(text(label))).toBeNull();
    expect(answer(text(label, { required: true }))).toBeNull();
  });

  it.each(deviceTypes)('never answers «%s» with the number', (label) => {
    expect(questionTopic(label, '', text(label))).not.toBe('phone');
    expect(answer(text(label))).toBeNull();
  });

  it.each([
    [['Mobile', 'Home', 'Work'], 'Mobile'], [['Landline', 'Cell', 'Fax'], 'Cell'], [['Mobil', 'Festnetz', 'Geschäftlich'], 'Mobil'],
    [['Handy', 'Festnetz'], 'Handy'], [['Cellulare', 'Fisso', 'Ufficio'], 'Cellulare'], [['Portable', 'Fixe', 'Bureau'], 'Portable'],
  ])('picks the mobile option of %j', (options, expected) => {
    expect(answer(choice('Phone Device Type', options))).toEqual({ value: expected, source: 'identity' });
  });

  it('leaves the choice to the model when there is no catalogue or no mobile option, and never picks one for an extension', () => {
    expect(answer(choice('Phone Device Type', []))).toBeNull();
    expect(answer(choice('Phone Device Type', ['Home', 'Work']))).toBeNull();
    expect(answer(choice('Phone Device Type', ['Mobile', 'Cellular']))).toBeNull(); // two mobiles: ambiguous, not guessed
    expect(answer(choice('Phone Extension', ['Mobile', 'Home']))).toBeNull();
  });

  it.each(['Phone', 'Phone Number', 'Telefon', 'Telefonnummer', 'Mobile', 'Mobile Phone Number', 'Telefono', 'Cellulare', 'Téléphone', 'Numéro de téléphone', 'Handy'])
    ('still answers the telephone number field «%s»', (label) => {
      expect(answer(text(label))).toEqual({ value: expect.stringContaining('333'), source: 'identity' });
    });

  it('keeps the country code of a phone as it was, and an optional extension does not become a skipped-but-asked question', () => {
    expect(questionTopic('Phone Country Code', '', text('Phone Country Code'))).not.toBe('phone');
    const plan = guardPlan({ actions: [], questions: [] } as never, [text('Phone Extension'), text('Phone Number', { id: 'f9' })] as never, candidate as never, { errors: [] } as never) as any;
    const filled = (plan.actions || []).map((action: any) => action.fieldId);
    expect(filled).not.toContain('f1');
  });
});

describe('the name of someone who referred the candidate is not the candidate’s name', () => {
  const referrals = [
    'Falls durch RhB Mitarbeiter/in empfohlen: Name und Vorname',
    'Empfohlen von (Name, Vorname)', 'Von wem wurden Sie empfohlen? Vorname', 'Referred by: First name', 'Referral – Last name', 'Name of referrer',
    'Recommandé par : prénom', 'Nom du parrain', 'Segnalato da: nome e cognome', 'Presentato da (nome)', 'Raccomandato da: cognome', 'Marraine – prénom',
  ];
  it.each(referrals)('does not put the candidate’s name in «%s»', (label) => {
    expect(answer(text(label))).toBeNull();
    expect(answer(text(label, { required: true }))).toBeNull();
  });

  it('reads an accent in either Unicode form', () => {
    expect(answer(text('Recommande\u0301 par : pre\u0301nom'))).toBeNull();
    expect(answer(text('Recommandé par : prénom'))).toBeNull();
  });

  it('judges the field’s own captions and section, not the sibling labels around it', () => {
    expect(answer(text('Vorname', { context: 'Vorname · Nachname · Referral · Empfohlen von' }))).toEqual({ value: 'Anna', source: 'identity' });
    expect(answer(text('Vorname', { section: 'Empfohlen von' }))).toBeNull();
    expect(answer(text('Name', { labels: ['Name', 'Referral'] }))).toBeNull();
  });

  it.each([['Vorname', 'Anna'], ['Nachname', 'Muster'], ['First name', 'Anna'], ['Last name', 'Muster'], ['Prénom', 'Anna'], ['Nom de famille', 'Muster'], ['Nome', 'Anna'], ['Cognome', 'Muster'], ['Full name', 'Anna Muster']])
    ('still answers the candidate’s own «%s»', (label, expected) => {
      expect(answer(text(label))?.value).toBe(expected);
    });

  it('is the same list in the standard-field rules of the eight ATSs (empfohlen was not a stem of empfehl)', () => {
    expect(standardFieldRole('personio', text('First name'))).toBe('first_name');
    expect(standardFieldRole('personio', text('Vorname', { label: 'Vorname', section: 'Empfohlen von' }))).toBe('');
    expect(standardFieldRole('personio', text('Referred by: first name'))).toBe('');
  });
});

describe('the extension reads the same two lists', () => {
  const kit = { identity: candidate.identity, answers: [], profile: {}, language: 'it' };
  function pageOf(html: string) {
    const dom = new JSDOM(`<!doctype html><html><body>${html}</body></html>`, { url: 'https://jobs.example.ch/apply', runScripts: 'outside-only' });
    dom.window.eval(applyControlSource);
    dom.window.eval(fillerSource);
    return { window: dom.window, document: dom.window.document, F: (dom.window as any).CompilaCandidatura };
  }
  it('gives no number to an extension or a device type, and no candidate name to a referral', () => {
    const { F, document, window } = pageOf(`<form>
      <label for="a">Phone Extension</label><input id="a">
      <label for="b">Telefon Durchwahl</label><input id="b" type="tel">
      <label for="c">Phone Device Type</label><input id="c">
      <label for="d">Falls durch RhB Mitarbeiter/in empfohlen: Name und Vorname</label><input id="d">
      <label for="e">Referred by: First name</label><input id="e">
      <label for="f">Phone Number</label><input id="f">
      <label for="g">Vorname</label><input id="g">
    </form>`);
    const entries = F.collect(document);
    const valueOf = (id: string) => F.answerFor(entries.find((entry: any) => entry.element.id === id), kit)?.value ?? null;
    expect(['a', 'b', 'c', 'd', 'e'].map(valueOf)).toEqual([null, null, null, null, null]);
    expect(valueOf('f')).toBe('+39 333 1234567');
    expect(valueOf('g')).toBe('Anna');
    window.close();
  });
});

/** The in-page reader on an invented page, then the planner on what it read: the path of a real run. */
function read(html: string) {
  const dom = new JSDOM(`<!doctype html><body>${html}</body>`, { url: 'https://jobs.example.test/apply/', runScripts: 'outside-only' });
  const w = dom.window as any;
  Object.defineProperty(w.HTMLElement.prototype, 'getBoundingClientRect', { value: () => ({ width: 100, height: 24 }) });
  Object.defineProperty(w, 'CSS', { value: { escape: (value: string) => value } });
  w.eval(`window.read = ${extractFieldsInPage.toString()};`);
  const snapshot = w.read();
  return { snapshot, window: w, dom };
}
const pageWith = (...rows: string[]) => `<form><h2>Persönliche Angaben</h2>${rows.map((row, index) => `<label for="i${index}">${row}</label><input id="i${index}" name="i${index}">`).join('')}</form>`;

describe('street and house number in two fields (reader → pairing → planner)', () => {
  function planned(html: string) {
    const { snapshot, window } = read(html);
    const frame = { url: () => 'https://jobs.example.test/apply/', evaluate: async (fn: unknown, arg: unknown) => (window.eval(`(${String(fn)})`))(arg), frameElement: async () => null };
    const page = { url: () => 'https://jobs.example.test/apply/', frames: () => [frame], context: () => null };
    return extractFields(page as never, { listboxOptions: false }).then((result: any) => ({
      fields: result.fields, byLabel: Object.fromEntries(result.fields.map((field: any) => [field.label, candidateAnswerForField(candidate, field)?.value ?? null])), snapshot,
    }));
  }

  it.each([
    ['Strasse', 'Hausnummer'], ['Strasse*', 'Hausnummer*'], ['Via', 'Numero civico'], ['Via', 'Civico'], ['Rue', 'N°'], ['Rue', 'Numéro de la rue'], ['Street', 'House number'],
    ['Strasse', 'Nr.'], ['Street', 'No.'], ['Via', 'N.'], ['Indirizzo', 'Numero civico'], ['Straße', 'Nummer'],
  ])('«%s» receives the street name and «%s» the number', async (street, number) => {
    const { byLabel, fields } = await planned(pageWith(street, number, 'PLZ', 'Ort'));
    expect(fields.map((field: any) => field.addressPair)).toEqual(['street', 'houseNumber', undefined, undefined]);
    expect(byLabel[fields[0].label]).toBe('Via Esempio');
    expect(byLabel[fields[1].label]).toBe('1');
  });

  it('keeps the whole address in a street field that has no number field of its own', async () => {
    for (const label of ['Strasse', 'Street address', 'Via', 'Adresse']) {
      const { byLabel, fields } = await planned(pageWith(label, 'PLZ', 'Ort'));
      expect(fields[0].addressPair).toBeUndefined();
      expect(byLabel[fields[0].label]).toBe('Via Esempio 1');
    }
  });

  it('does not take a bare «Nr.» for a house number when no street field is near it', async () => {
    const { fields, byLabel } = await planned(pageWith('Vorname', 'Nachname', 'E-Mail', 'Telefon', 'Nr.'));
    expect(fields.map((field: any) => field.addressPair)).toEqual([undefined, undefined, undefined, undefined, undefined]);
    expect(byLabel['Nr.']).toBeNull();
  });

  it('pairs each street with its own number in two address blocks, and never across forms', () => {
    const field = (label: string, form: number, extra: Record<string, unknown> = {}) => ({ kind: 'text', label, frame: 0, form, section: 'Persönliche Angaben', ...extra });
    const twin = markStreetHouseNumberPairs([field('Strasse', 0), field('Hausnummer', 0), field('PLZ', 0), field('Strasse', 0), field('Hausnummer', 0)]) as any[];
    expect(twin.map((item) => item.addressPair)).toEqual(['street', 'houseNumber', undefined, 'street', 'houseNumber']);
    const apart = markStreetHouseNumberPairs([field('Strasse', 0), field('Hausnummer', 1)]) as any[];
    expect(apart.map((item) => item.addressPair)).toEqual([undefined, undefined]);
    expect(markStreetHouseNumberPairs([field('Strasse', 0), field('Hausnummer', 0, { options: [{ label: '1', value: '1' }] })]).map((item: any) => item.addressPair)).toEqual([undefined, undefined]);
  });

  it('names the role of a caption and leaves the combined «Strasse/Nr.» as one field', () => {
    expect(streetPairRole({ label: 'Strasse *' })).toBe('street');
    expect(streetPairRole({ label: 'Hausnummer:' })).toBe('houseNumber');
    expect(streetPairRole({ label: 'Strasse/Nr.' })).toBe('');
    expect(streetPairRole({ label: 'Ort' })).toBe('');
  });

  it.each([
    ['Via Esempio 1', 'Via Esempio'], ['Via Esempio 12a', 'Via Esempio'], ['12 Rue de la Gare', 'Rue de la Gare'], ['Hauptstrasse Nr. 5a', 'Hauptstrasse'],
    ['Via Esempio, 1', 'Via Esempio'], ['Via 4 Novembre 7', 'Via 4 Novembre'], ['Via Esempio', 'Via Esempio'], ['Rue 5', 'Rue 5'],
  ])('takes the number out of «%s»', (street, expected) => {
    expect(streetNameWithoutNumber(street)).toBe(expected);
  });
});
