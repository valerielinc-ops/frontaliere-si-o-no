import { expect, it } from 'vitest';
import { stripPersonPhones, stripStoredPersonalJobContacts } from '../scripts/lib/strip-contact-pii.mjs';
import { buildSpitexChDescription } from '../scripts/lib/spitex-ch-job-parser.mjs';
import { meetsSourceBodyFloor, MIN_SOURCE_BODY_WORDS, sourceBodyWordCount } from '../scripts/lib/source-body-floor.mjs';

const personal = '079 000 00 01';
const office = '044 000 00 02';
const deReference = 'die im Originalinserat genannte Telefonnummer';
const frReference = 'le numéro de téléphone indiqué dans l’annonce d’origine';
const jobBody = 'Wir beraten Menschen in ihrem Alltag und ergänzen unser Pflegeteam. '
  + 'Gemeinsam besuchen wir Klientinnen und Klienten zu Hause und begleiten sie bei der Pflege. '
  + 'Die Mitarbeitenden stimmen Aufgaben im Team ab, koordinieren ihre Termine, dokumentieren die Einsätze, '
  + 'besprechen Veränderungen und tauschen sich regelmässig mit den beteiligten Stellen aus. '
  + 'Wir bieten eine Einführung und genügend Zeit für den Austausch.';

it('redacts only the occurrence linked to a named person and preserves the role and office phones', () => {
  const input = `Mira Beispiel, Leitung Pflege: Tel. ${personal}. Zentrale: ${office}. Empfang: ${personal}.`;
  const expected = `Mira Beispiel, Leitung Pflege: Tel. ${deReference}. Zentrale: ${office}. Empfang: ${personal}.`;
  expect(stripPersonPhones(input)).toBe(expected);
  expect(stripPersonPhones(expected)).toBe(expected);
  expect(stripPersonPhones(`Mira Beispiel, Leitung Pflege: Tel:${personal}.`))
    .toBe(`Mira Beispiel, Leitung Pflege: Tel: ${deReference}.`);
});

it('preserves a phone in an adjacent switchboard block', () => {
  const input = `Frau Mira Beispiel\n\nTelefon: ${office}\nSpitex Beispiel, Leitung Empfang: Tel. ${office}`;
  expect(stripPersonPhones(input)).toBe(input);
});

it('filters freshly parsed Spitex text without thinning its source body', () => {
  const description = buildSpitexChDescription(
    `<p>${jobBody}</p>`,
    `<p>Mira Beispiel, Leitung Pflege: Tel. ${personal}.</p><p>Zentrale: ${office}.</p>`,
  );
  expect(description).toContain(jobBody);
  expect(description).toContain(deReference);
  expect(description).toContain(office);
  expect(description).not.toContain(personal);
  expect(meetsSourceBodyFloor(description)).toBe(true);
});

it('sanitizes stored source and foreign-locale fields before they can be inherited', () => {
  const source = `${jobBody}\nMira Beispiel, Leitung Pflege: Tel. ${personal}.`;
  const french = `${jobBody}\nMadame Mira Exemple, téléphone : ${personal}. Accueil : ${office}.`;
  const jobs = [{
    id: 'spitex-fixture', sourceLang: 'de', description: source,
    descriptionByLocale: { de: source, fr: french, en: `Reception: ${office}.` },
  }];
  expect(stripStoredPersonalJobContacts(jobs)).toBe(jobs);
  expect(jobs[0].id).toBe('spitex-fixture');
  expect(jobs[0].description).toBe(source.replace(personal, deReference));
  expect(jobs[0].descriptionByLocale).toEqual({
    de: source.replace(personal, deReference),
    fr: french.replace(personal, frReference),
    en: `Reception: ${office}.`,
  });
});

it('redacts an under-floor contact without making its stored source publishable', () => {
  const number = personal.replace(/ /g, '');
  const contact = `Mira Beispiel, Leitung Pflege: Tel. ${number}.`;
  const filler = 'Pflege '.repeat(MIN_SOURCE_BODY_WORDS - 1 - sourceBodyWordCount(contact));
  const baseline = filler + contact;
  expect(sourceBodyWordCount(baseline)).toBe(MIN_SOURCE_BODY_WORDS - 1);
  const [stored] = stripStoredPersonalJobContacts([{
    description: baseline, descriptionByLocale: { de: baseline }, sourceLang: 'de',
  }]);
  expect(stored.description).toBe(baseline.replace(number, '—'));
  expect(stored.descriptionByLocale.de).toBe(stored.description);
  expect(meetsSourceBodyFloor(stored.description)).toBe(false);
});
