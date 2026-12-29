import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { stripPersonPhones, stripStoredPersonalJobContacts } from '../scripts/lib/strip-contact-pii.mjs';
import { buildSpitexChDescription } from '../scripts/lib/spitex-ch-job-parser.mjs';
import { meetsSourceBodyFloor, MIN_SOURCE_BODY_WORDS, sourceBodyWordCount } from '../scripts/lib/source-body-floor.mjs';

import { assembleExpiredJobs, repairOffensiveExpiredSlices } from '../scripts/assemble-jobs-dataset.mjs';
import { readExpiredSliceRows, writeExpiredSliceRows } from '../scripts/lib/expired-slice-store.mjs';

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

it.each([
  'Fragen beantwortet Ihnen gerne Mira Beispiel, Teamleitung Pflege Spitex, Telefon',
  'Für Fragen steht dir Mira Beispiel, Betriebsleitung, gerne zur Verfügung.\nTel.:',
  'Für Fragen steht dir Frau Mira Beispiel, Leitung Pflege, unter der Nummer',
  'Mira Beispiel, beantwortet gerne deine Fragen unter',
])('redacts a phone attributed to a named contact in %s', (prefix) => {
  const input = `${prefix} ${personal}. Empfang: ${office}.`;
  expect(stripPersonPhones(input)).toBe(`${prefix} ${deReference}. Empfang: ${office}.`);
});

it('preserves a separately labelled office contact after the invitation', () => {
  const input = `Für Fragen steht dir Mira Beispiel gerne zur Verfügung.\nZentrale: Tel. ${office}.`;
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

it('redacts the same private number in translations and preserves office and ambiguous copies', () => {
  const international = '+41 79 000 00 01';
  const officeCopy = `${jobBody} Réception : ${international}.`;
  const repeatedCopy = `${jobBody} Ufficio: ${personal}. Contatto: ${personal}.`;
  const [stored] = stripStoredPersonalJobContacts([{
    description: `${jobBody} Für Fragen steht dir Mira Beispiel, Betriebsleitung, gerne zur Verfügung. Tel.: ${personal}.`,
    sourceLang: 'de',
    descriptionByLocale: {
      en: `${jobBody} Mira Example can help. Phone: ${international}. Switchboard: ${office}.`,
      fr: officeCopy,
      it: repeatedCopy,
    },
  }]);

  expect(stored.description).toContain(deReference);
  expect(stored.descriptionByLocale.en).not.toContain(international);
  expect(stored.descriptionByLocale.en).toContain(office);
  expect(stored.descriptionByLocale.fr).toBe(officeCopy);
  expect(stored.descriptionByLocale.it).toBe(repeatedCopy);
});

it('preserves an earlier office sentence and counts duplicate numbers before redaction', () => {
  const international = '+41 (0)79 000 00 01';
  const [stored] = stripStoredPersonalJobContacts([{
    description: `${jobBody} Mira Beispiel, Leitung Pflege: Tel. ${personal}.`,
    descriptionByLocale: {
      en: `${jobBody} Reception: ${office}. Mira Example can help. Phone: ${international}.`,
      fr: `${jobBody} Ms. Mira Example, Phone: ${personal}; Other enquiries: ${international}.`,
      it: `${jobBody} Reception: Tel. ${international}.`,
    },
  }]);
  expect(stored.descriptionByLocale.en).toContain(`Reception: ${office}.`);
  expect(stored.descriptionByLocale.en).not.toContain(international);
  expect(stored.descriptionByLocale.fr).not.toContain(personal);
  expect(stored.descriptionByLocale.fr).toContain(`Other enquiries: ${international}.`);
  expect(stored.descriptionByLocale.it).toContain(international);
});

it('uses the German locale for attribution when the legacy source is empty', () => {
  const [stored] = stripStoredPersonalJobContacts([{
    description: '',
    descriptionByLocale: {
      de: `${jobBody} Mira Beispiel, Leitung Pflege: Tel. ${personal}.`,
      en: `${jobBody} Reach us on ${personal}.`,
    },
  }]);
  expect(stored.description).toBe('');
  expect(stored.descriptionByLocale.de).not.toContain(personal);
  expect(stored.descriptionByLocale.en).not.toContain(personal);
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


it.each(['writer', 'full assembly', 'cached assembly'] as const)(
  'redacts archived source and locale copies through %s while preserving route owners',
  (boundary) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spitex-archive-'));
    const row = {
      id: 'spitex-archive-fixture',
      slug: 'pflege-spitex-fixture',
      previousSlugsByLocale: { de: ['historische-pflege-spitex-fixture'] },
      title: 'Pflegefachperson',
      companyKey: 'spitex',
      sourceIdentity: 'https://example.com/spitex-job',
      expiredAt: '2026-12-01T01:00:00.000Z',
      sourceLang: 'de',
      description: `${jobBody} Mira Beispiel, Leitung Pflege: Tel. ${personal}. Zentrale: ${office}.`,
      descriptionByLocale: { fr: `${jobBody} Madame Mira Exemple, téléphone : ${personal}.` },
    };
    const foreign = { ...row, id: 'foreign-fixture', slug: 'foreign-fixture', companyKey: 'foreign' };
    const sliceDir = path.join(dir, 'slices');
    fs.mkdirSync(sliceDir);
    const foreignPath = path.join(sliceDir, 'foreign.json');
    const foreignBytes = JSON.stringify([foreign]);
    const shardPath = path.join(sliceDir, 'spitex-ch.shard-001.json');
    try {
      fs.writeFileSync(foreignPath, foreignBytes);
      fs.writeFileSync(path.join(sliceDir, 'spitex-ch.json'), '[]');
      fs.writeFileSync(shardPath, JSON.stringify([row]));
      if (boundary === 'writer') writeExpiredSliceRows('spitex-ch', [row], { dir: sliceDir });
      else if (boundary === 'full assembly') {
        const aggregatePath = path.join(dir, 'previous-aggregate.json');
        fs.writeFileSync(aggregatePath, JSON.stringify([row]));
        const rows = assembleExpiredJobs({ sliceDir, aggregatePath });
        const assembled = rows?.find((entry) => entry.id === row.id);
        expect(assembled?.description).toBe(row.description.replace(personal, deReference));
        expect(assembled?.descriptionByLocale?.fr).toBe(row.descriptionByLocale.fr.replace(personal, frReference));
      } else {
        repairOffensiveExpiredSlices({ sliceDir });
      }
      const [saved] = readExpiredSliceRows('spitex-ch', { dir: sliceDir });
      expect(saved).toMatchObject({
        id: row.id, slug: row.slug, sourceIdentity: row.sourceIdentity,
        expiredAt: row.expiredAt, previousSlugsByLocale: row.previousSlugsByLocale,
        description: row.description.replace(personal, deReference),
        descriptionByLocale: { fr: row.descriptionByLocale.fr.replace(personal, frReference) },
      });
      expect(JSON.parse(fs.readFileSync(shardPath, 'utf8'))[0].id).toBe(row.id);
      expect(JSON.parse(fs.readFileSync(foreignPath, 'utf8'))[0].description).toBe(foreign.description);
      const cleanBytes = fs.readFileSync(shardPath, 'utf8');
      repairOffensiveExpiredSlices({ sliceDir });
      expect(fs.readFileSync(shardPath, 'utf8')).toBe(cleanBytes);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  },
);

it.each(['spitex-ch', 'spitex-zuerich'])(
  'keeps opaque values and caller-owned text intact while persisting a sanitized %s archive',
  (key) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spitex-archive-writer-'));
    try {
      const text = `${jobBody} Mira Beispiel, Leitung Pflege: Tel. ${personal}.`;
      const row = Object.freeze({
        slug: 'fixture',
        description: text,
        sourceLang: 'de',
        descriptionByLocale: Object.freeze({ de: text }),
      });
      const opaque = [
        null, false, 12, 'legacy value', ['legacy array'],
        Object.freeze({ slug: 'legacy', descriptionByLocale: 'malformed locale text' }),
      ];
      writeExpiredSliceRows(key, [row, ...opaque], { dir });
      expect(readExpiredSliceRows(key, { dir })).toEqual([
        {
          ...row,
          description: text.replace(personal, deReference),
          descriptionByLocale: { de: text.replace(personal, deReference) },
        },
        ...opaque,
      ]);
      expect(row.description).toBe(text);
      expect(row.descriptionByLocale.de).toBe(text);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  },
);
