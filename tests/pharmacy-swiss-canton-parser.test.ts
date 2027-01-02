// @vitest-environment node
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import sharp from 'sharp';
import { describe, expect, it } from 'vitest';

import {
  classifyColour,
  extractAjoieRows,
  extractDelemontRows,
  parseBaselStadtDutyPage,
  parseMoutierCalendar,
  parseDelemontPdf,
  parseJuraCalendars,
  parseSolothurnDutyPage,
  parseZurichDutyPage,
} from '../scripts/lib/pharmacy-swiss-canton-parser.mjs';

const SOURCE_URL = 'https://www.jura.ch/official.pdf';
const FETCHED_AT = '2026-09-29T12:00:00.000Z';
const BASEL_SOURCE_URL = 'https://www.bs.ch/gd/md/hoheitliche-funktionen/kantonsapothekerin/liste-der-apotheken-basel-stadt';
const BASEL_SOURCE_HTML = readFileSync(new URL('./fixtures/pharmacy-duties/basel-stadt/source.html', import.meta.url), 'utf8');
const ZURICH_SOURCE_URL = 'https://www.avkz.ch/notfalldienst';
const ZURICH_SOURCE_HTML = readFileSync(new URL('./fixtures/pharmacy-duties/zurich/source.html', import.meta.url), 'utf8');
const SOLOTHURN_SOURCE_URL = 'https://avso.ch/notfalldienst-apotheken/';
const SOLOTHURN_SOURCE_HTML = readFileSync(new URL('./fixtures/pharmacy-duties/solothurn/source.html', import.meta.url), 'utf8');

describe('Swiss canton pharmacy calendar parser', () => {
  it('builds a year of Basel-Stadt 24-hour duties from the official identity and opening declaration', () => {
    const parsed = parseBaselStadtDutyPage({
      html: BASEL_SOURCE_HTML,
      sourceUrl: BASEL_SOURCE_URL,
      fetchedAt: FETCHED_AT,
    });

    expect(parsed.coverageName).toBe('Basilea Città');
    expect(parsed.pharmacies).toEqual([expect.objectContaining({
      id: 'bs-24-stunden-apotheke-basel',
      name: '24 Stunden Apotheke Basel AG',
      city: 'Basel',
      cantonCode: 'BS',
    })]);
    expect(parsed.rows).toHaveLength(365);
    expect(parsed.rows[0]).toEqual(expect.objectContaining({
      id: 'bs-24-stunden-2026-01-01',
      startsAt: '2025-12-31T23:00:00.000Z',
      endsAt: '2026-01-01T23:00:00.000Z',
      dutyType: '24h',
      status: 'expired',
    }));
    expect(parsed.rows.at(-1)).toEqual(expect.objectContaining({
      id: 'bs-24-stunden-2026-12-31',
      status: 'verified',
    }));
    expect(parsed.rows.find((row) => row.id === 'bs-24-stunden-2026-03-29')).toEqual(expect.objectContaining({
      startsAt: '2026-03-28T23:00:00.000Z',
      endsAt: '2026-03-29T22:00:00.000Z',
    }));
    expect(parsed.rows.find((row) => row.id === 'bs-24-stunden-2026-10-25')).toEqual(expect.objectContaining({
      startsAt: '2026-10-24T22:00:00.000Z',
      endsAt: '2026-10-25T23:00:00.000Z',
    }));
  });

  it('rejects a Basel-Stadt page when the year-round opening declaration disappears', () => {
    const html = '<td><strong>24 Stunden Apotheke Basel AG</strong> Petersgraben 3 4051 Basel Montag-Sonntag 24 Stunden</td>';
    expect(() => parseBaselStadtDutyPage({
      html,
      sourceUrl: BASEL_SOURCE_URL,
      fetchedAt: FETCHED_AT,
    })).toThrow('Basel-Stadt page no longer declares year-round opening');
  });

  it('builds a year of Zürich 24-hour duties from the official association declaration', () => {
    const parsed = parseZurichDutyPage({
      html: ZURICH_SOURCE_HTML,
      sourceUrl: ZURICH_SOURCE_URL,
      fetchedAt: FETCHED_AT,
    });

    expect(parsed.coverageName).toBe('Zurigo');
    expect(parsed.pharmacies).toEqual([expect.objectContaining({
      id: 'zh-bellevue-apotheke',
      name: 'Bellevue Apotheke',
      city: 'Zürich',
      cantonCode: 'ZH',
      sourceType: 'association',
    })]);
    expect(parsed.rows).toHaveLength(365);
    expect(parsed.rows[0]).toEqual(expect.objectContaining({
      id: 'zh-bellevue-2026-01-01',
      startsAt: '2025-12-31T23:00:00.000Z',
      endsAt: '2026-01-01T23:00:00.000Z',
      dutyType: '24h',
      sourceType: 'association',
      status: 'expired',
    }));
    expect(parsed.rows.at(-1)).toEqual(expect.objectContaining({
      id: 'zh-bellevue-2026-12-31',
      status: 'verified',
    }));
  });

  it('rejects a Zürich page when the 24-hour declaration disappears', () => {
    const html = '<p>Bellevue Apotheke, Theaterstrasse 14, Zürich, 365 Tage im Jahr geöffnet</p>';
    expect(() => parseZurichDutyPage({
      html,
      sourceUrl: ZURICH_SOURCE_URL,
      fetchedAt: FETCHED_AT,
    })).toThrow('Zürich page no longer declares daily 24-hour opening');
  });

  it('ignores Solothurn opening-hours metadata and builds the three regional schedules', () => {
    const parsed = parseSolothurnDutyPage({
      html: SOLOTHURN_SOURCE_HTML,
      sourceUrl: SOLOTHURN_SOURCE_URL,
      fetchedAt: FETCHED_AT,
    });

    expect(parsed.coverageName).toBe('Soletta · Dorneck-Thierstein, Olten e Soletta');
    expect(parsed.pharmacies).toHaveLength(5);
    expect(parsed.rows).toHaveLength(6);
    expect(new Set(parsed.rows.map((row) => row.coverageName))).toEqual(new Set(['Dorneck-Thierstein', 'Olten', 'Solothurn']));
    expect(parsed.rows.find((row) => row.id === 'so-dorneck-thierstein-2026-10-04')).toEqual(expect.objectContaining({
      pharmacyId: 'so-dorneck-saner-apotheke-dornach',
      coverageType: 'region',
      startsAt: '2026-10-04T07:00:00.000Z',
      endsAt: '2026-10-04T10:00:00.000Z',
      sourceType: 'association',
      status: 'verified',
    }));
    expect(parsed.rows.find((row) => row.id === 'so-olten-2026-12-25')).toEqual(expect.objectContaining({
      pharmacyName: 'Hammer-Apotheke',
      startsAt: '2026-12-25T09:00:00.000Z',
      endsAt: '2026-12-25T11:00:00.000Z',
    }));
  });

  it('imports both source years across the Swiss calendar rollover', () => {
    const html = SOLOTHURN_SOURCE_HTML.replace('25. Dezember 2026', '1. Januar 2027');
    for (const fetchedAt of ['2026-12-31T22:59:00.000Z', '2026-12-31T23:01:00.000Z']) {
      const parsed = parseSolothurnDutyPage({ html, sourceUrl: SOLOTHURN_SOURCE_URL, fetchedAt });
      expect(parsed.rows).toHaveLength(6);
      expect(parsed.rows.some((row) => row.startsAt.startsWith('2026-12-25'))).toBe(true);
      expect(parsed.rows.some((row) => row.startsAt.startsWith('2027-01-01'))).toBe(true);
    }
  });

  it('rejects a date outside the adjoining calendar years', () => {
    const html = SOLOTHURN_SOURCE_HTML.replace('25. Dezember 2026', '25. Dezember 2028');
    expect(() => parseSolothurnDutyPage({ html, sourceUrl: SOLOTHURN_SOURCE_URL, fetchedAt: FETCHED_AT }))
      .toThrow('outside the adjacent calendar years');
  });

  it('fails closed when a Solothurn source introduces an unknown pharmacy identity', () => {
    const html = SOLOTHURN_SOURCE_HTML.replace('Hammer-Apotheke', 'Unknown Apotheke');
    expect(() => parseSolothurnDutyPage({
      html,
      sourceUrl: SOLOTHURN_SOURCE_URL,
      fetchedAt: FETCHED_AT,
    })).toThrow('Solothurn pharmacy identity is not allowlisted: Unknown Apotheke');
  });

  it('recognizes the pharmacy that joins the Olten rota in the 2027 calendar', () => {
    // The fixture keeps the card address (4600 Olten) of the pharmacy it replaces.
    const html = SOLOTHURN_SOURCE_HTML.replace('Hammer-Apotheke', 'Apotheke Santé Sälipark');
    const parsed = parseSolothurnDutyPage({ html, sourceUrl: SOLOTHURN_SOURCE_URL, fetchedAt: FETCHED_AT });
    expect(parsed.pharmacies).toContainEqual(expect.objectContaining({
      id: 'so-olten-apotheke-sante-saelipark',
      name: 'Apotheke Santé Sälipark',
      city: 'Olten',
    }));
  });

  it('fails closed when a fresh Solothurn calendar skips the fetch week', () => {
    expect(() => parseSolothurnDutyPage({
      html: SOLOTHURN_SOURCE_HTML,
      sourceUrl: SOLOTHURN_SOURCE_URL,
      fetchedAt: '2026-10-26T12:00:00.000Z',
    })).toThrow('Solothurn calendar has no duty in fetch week 2026-10-26');
  });

  it('accepts a source fetch after the current-week duty has ended', () => {
    const html = SOLOTHURN_SOURCE_HTML.replaceAll('25. Dezember 2026', '15. November 2026');
    const parsed = parseSolothurnDutyPage({
      html,
      sourceUrl: SOLOTHURN_SOURCE_URL,
      fetchedAt: '2026-11-15T13:52:32.000Z',
    });

    const currentWeekRows = parsed.rows.filter((row) => row.startsAt.startsWith('2026-11-15'));
    expect(currentWeekRows).toHaveLength(3);
    expect(currentWeekRows.every((row) => row.status === 'expired')).toBe(true);
  });

  it('rejects a Delémont row whose pharmacy is not allowlisted', () => {
    const unknownRow = 'Unlisted Pharmacy du sam 1 janvier au sam 7 janvier à8h';
    const text = Array.from({ length: 52 }, () => unknownRow).join('\n');

    expect(() => extractDelemontRows(text, {
      sourceUrl: SOURCE_URL,
      fetchedAt: FETCHED_AT,
      calendarYear: 2026,
    })).toThrow('Delémont pharmacy identity is not allowlisted: Unlisted Pharmacy');
  });

  it('accepts the spaced time label used by the current Jura PDF layout', () => {
    const row = 'Pharmacie du Jura du sam 27 décembre à 8 h au sam 3 janvier à 8 h';
    const text = Array.from({ length: 52 }, () => row).join('\n');

    const parsed = extractDelemontRows(text, {
      sourceUrl: SOURCE_URL,
      fetchedAt: FETCHED_AT,
      calendarYear: 2026,
    });

    expect(parsed.rows).toHaveLength(52);
    expect(parsed.pharmacies).toEqual([expect.objectContaining({
      id: 'ju-delemont-pharmacie-du-jura',
      name: 'Pharmacie du Jura',
      city: 'Delémont',
    })]);
  });

  it.each(['AMAVITA - MALVOISINS 1', 'AMAVITA PORRENTRUY', 'AMAVITA PORRENTUY'])('maps the Ajoie Amavita source label %s to its canonical identity', (sourceName) => {
    const formatDate = (offset: number) => {
      const date = new Date(Date.UTC(2026, 0, 1 + offset));
      return `${String(date.getUTCDate()).padStart(2, '0')}.${String(date.getUTCMonth() + 1).padStart(2, '0')}.${date.getUTCFullYear()}`;
    };
    const text = Array.from({ length: 45 }, (_, index) =>
      `du ${formatDate(index)} au ${formatDate(index + 1)} Pharmacie ${sourceName}`,
    ).join('\n');

    const parsed = extractAjoieRows(text, {
      sourceUrl: SOURCE_URL,
      fetchedAt: FETCHED_AT,
    });

    expect(parsed.pharmacies).toEqual([expect.objectContaining({
      id: 'ju-ajoie-amavita-porrentruy',
      name: 'Amavita Porrentruy',
      city: 'Porrentruy',
    })]);
    expect(parsed.rows).toHaveLength(45);
    expect(new Set(parsed.rows.map((row) => row.pharmacyId))).toEqual(new Set(['ju-ajoie-amavita-porrentruy']));
  });

  const pdf = Buffer.from('%PDF-trascrizione sintetica');
  const transcription = {
    sha256: createHash('sha256').update(pdf).digest('hex'),
    startsOn: '2027-01-02',
    endsOn: '2027-01-23',
    rows: [
      { startsOn: '2027-01-02', endsOn: '2027-01-09', name: 'Benu-Gare' },
      { startsOn: '2027-01-09', endsOn: '2027-01-16', name: 'Voirol' },
      { startsOn: '2027-01-16', endsOn: '2027-01-23', name: 'Val Terbi' },
    ],
  };
  const scan = { pdf, text: '  ', transcription, fetchedAt: '2027-01-09T07:00:00Z', sourceUrl: SOURCE_URL, calendarYear: 2027 };

  it('accetta la trascrizione con impronta uguale e risolve le identità canoniche', () => {
    const parsed = parseDelemontPdf(scan);
    expect(parsed.rows.map((row) => row.pharmacyId)).toEqual(['ju-delemont-benu-gare', 'ju-delemont-voirol', 'ju-delemont-val-terbi']);
    expect(() => parseDelemontPdf({ ...scan, text: 'Testo estraibile' })).toThrow('only 0 weekly rows');
  });

  it('segnala l’impronta nuova del PDF e richiede una nuova trascrizione', () => {
    const changed = Buffer.from('%PDF-nuovo');
    expect(() => parseDelemontPdf({ ...scan, pdf: changed }))
      .toThrow(`SHA-256 ${createHash('sha256').update(changed).digest('hex')}, serve una nuova trascrizione`);
  });

  it('rifiuta una riga mancante al margine e un buco o doppione tra settimane', () => {
    const [first, middle, last] = transcription.rows;
    for (const [rows, message] of [
      [[first, middle], /righe mancanti/],
      [[first, last], /settimane non contigue/],
      [[first, middle, middle, last], /settimane non contigue/],
    ] as const) {
      expect(() => parseDelemontPdf({ ...scan, transcription: { ...transcription, rows } })).toThrow(message);
    }
  });

  it('rifiuta Delémont già alla raccolta che supera la finestra pubblica', () => {
    expect(() => parseDelemontPdf({ ...scan, fetchedAt: '2027-01-16T07:00:00Z' })).not.toThrow();
    expect(() => parseDelemontPdf({ ...scan, fetchedAt: '2027-01-16T07:00:01Z' })).toThrow('prossimi 7 giorni');
  });

  it('richiede il piano Ajoie prima del 27 febbraio, appena restano meno di sette giorni', () => {
    const official = JSON.parse(readFileSync(new URL('../data/pharmacy-duty-transcriptions.json', import.meta.url), 'utf8')).delemont;
    const dates = (i: number) => new Date(Date.UTC(2026, 1, 28 + i * 7)).toISOString().slice(0, 10).split('-').reverse().join('.');
    const ajoieText = Array.from({ length: 52 }, (_, i) => `du ${dates(i)} au ${dates(i + 1)} Pharmacie BENU`).join('\n');
    const options = {
      delemontText: '', delemontPdf: pdf, delemontTranscription: { ...official, sha256: transcription.sha256 },
      delemontSourceUrl: SOURCE_URL, ajoieText, ajoieSourceUrl: SOURCE_URL, calendarYear: 2027,
    };
    expect(parseJuraCalendars({ ...options, fetchedAt: '2027-02-20T07:00:00Z' }).validTo).toBe('2027-02-27');
    expect(() => parseJuraCalendars({ ...options, fetchedAt: '2027-02-20T07:00:01Z' })).toThrow(/Ajoie:.*serve il nuovo piano/);
  });

  it('rejects a Moutier crop without a unique dominant colour', () => {
    const pixels = Buffer.alloc(8 * 3);
    for (let index = 0; index < 4; index += 1) {
      pixels.set([220, 20, 20], index * 3);
    }
    for (let index = 4; index < 8; index += 1) {
      pixels.set([20, 20, 220], index * 3);
    }

    expect(classifyColour(pixels)).toBeNull();
  });

  it('separa il 10 aprile dal 10 maggio quando manca l’intestazione OCR di maggio', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'frontaliere-moutier-2027-'));
    const imagePath = join(directory, 'moutier.png');
    const width = 595;
    const height = 842;
    const pitch = 15;
    const words = [];
    const shapes = ['<rect width="595" height="842" fill="white"/>'];
    for (const side of [0, 1]) {
      const left = width * (side === 0 ? 0.092 : 0.548);
      const cellWidth = width * 0.365 / 8;
      let y = 75;
      const word = (x: number, top: number, value: string) =>
        `<word xMin="${x}" yMin="${top}" xMax="${x + 8}" yMax="${top + 5}">${value}</word>`;
      for (let index = 0; index < 6; index++) {
        const month = side * 6 + index + 1;
        const offset = (new Date(Date.UTC(2027, month - 1, 1)).getUTCDay() + 6) % 7;
        const days = new Date(Date.UTC(2027, month, 0)).getUTCDate();
        const rows = Math.ceil((offset + days) / 7) + 2;
        words.push(word(side === 0 ? 59 : 331, y + 4, '2027'));
        if (month === 4) words.push(word(left + 8 * cellWidth - 20, y + 4, 'Avril'));
        for (let row = 0; row <= rows; row++) {
          shapes.push(`<rect x="${left}" y="${y + row * pitch}" width="${8 * cellWidth}" height="2"/>`);
        }
        for (let day = 1; day <= days; day++) {
          const cell = offset + day - 1;
          const x = left + (1 + cell % 7) * cellWidth + 10;
          const top = y + (2 + Math.floor(cell / 7)) * pitch + 4;
          const red = month === 5 && day === 10;
          shapes.push(`<rect x="${x}" y="${top}" width="6" height="6" fill="${red ? '#dc1414' : '#148c14'}"/>`);
          if (day === 10 && (month === 4 || month === 5)) words.push(word(x, top, '10'));
        }
        y += rows * pitch;
      }
      if (side === 1) words.push(word(331, y + 4, '2028'));
    }
    try {
      const render = () => sharp(Buffer.from(`<svg width="${width}" height="${height}">${shapes.join('')}</svg>`)).png().toFile(imagePath);
      await render();
      const parse = () => parseMoutierCalendar({
        bboxHtml: words.join('\n'),
        imagePath,
        sourceUrl: SOURCE_URL,
        fetchedAt: '2027-01-02T12:00:00Z',
        calendarYear: 2027,
      });
      const { rows } = await parse();
      expect(rows.find((row) => row.id === 'ju-moutier-night-2027-04-10')?.pharmacyName).toBe('Centre Coop');
      expect(rows.find((row) => row.id === 'ju-moutier-night-2027-05-10')?.pharmacyName).toBe('Gare');
      // Il primo gennaio è venerdì: una cella colorata di lunedì è ambigua.
      shapes.push('<rect x="92" y="110" width="6" height="6" fill="#dc1414"/>');
      await render();
      await expect(parse()).rejects.toThrow('Cella colorata fuori mese');

      shapes.pop();
      // Due colori nella cella del primo gennaio impediscono l'assegnazione.
      shapes.push('<rect x="207" y="111" width="2" height="4" fill="#dc1414"/>');
      await render();
      await expect(parse()).rejects.toThrow('due colori di farmacia');
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('rejects duplicate Moutier dates instead of overwriting their colour', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'frontaliere-moutier-parser-'));
    const imagePath = join(directory, 'moutier.png');
    const width = 595;
    const height = 842;
    const pixels = Buffer.alloc(width * height * 3);
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const offset = (y * width + x) * 3;
        if (x >= 98 && x < 114) pixels.set([220, 20, 20], offset);
        else if (x >= 118 && x < 134) pixels.set([20, 20, 220], offset);
      }
    }
    await sharp(pixels, { raw: { width, height, channels: 3 } }).png().toFile(imagePath);

    const bboxHtml = [
      '<word xMin="100" yMin="50" xMax="150" yMax="60">janvier</word>',
      '<word xMin="100" yMin="200" xMax="108" yMax="210">1</word>',
      '<word xMin="120" yMin="200" xMax="128" yMax="210">1</word>',
    ].join('\n');

    try {
      await expect(parseMoutierCalendar({
        bboxHtml,
        imagePath,
        sourceUrl: SOURCE_URL,
        fetchedAt: FETCHED_AT,
        calendarYear: 2026,
      })).rejects.toThrow('Moutier calendar contains duplicate coloured date: 2026-01-01');
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
