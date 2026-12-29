/**
 * Planned closures of the A9 (scripts/lib/a9-closures.mjs) and their panel on
 * the Chiasso border page. Rows follow the shape of the operator's public file.
 */
import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';
import { A9_CLOSURES_MAX_AGE_MS, buildA9Closures } from '../scripts/lib/a9-closures.mjs';
import { renderA9Closures, type A9ClosuresFile } from '../build-plugins/borderWaitA9Closures';
import { generateBorderWaitPages } from '../build-plugins/borderWaitPagesPlugin';
import { BORDER_WAIT_LOCALES, buildOggiPath } from '../build-plugins/borderWaitData';

const HOUR = 3_600_000;
const NOW = new Date('2026-12-28T17:00:00.000Z');

function row(over: Record<string, unknown> = {}) {
  return {
    c_str: 'A09', c_dir: 'P', c_grp_tip: 'C', t_des_fra_it: 'Tratto Chiuso', t_des_fra_cau_it: 'Lavori', locpri: 'Chiasso', locsec: 'Como',
    d_sta: Date.parse('2027-01-11T21:00:00.000Z'), d_sto: Date.parse('2027-01-12T04:00:00.000Z'),
    t_des_it: 'Tratto Chiuso tra Como Centro e Chiasso dalle ore 22:00 alle ore 05:00 dal giorno 11/01/2027 al giorno 12/01/2027 per lavori  Entrata consigliata verso Svizzera: Chiasso.',
    ...over,
  };
}
const read = (events: unknown[], options: { now?: Date; previous?: unknown } = {}) =>
  buildA9Closures({ events }, { now: NOW, ...options }) as A9ClosuresFile;

describe('buildA9Closures', () => {
  it('keeps the facts of an A9 closure, with the exact junction names, and none of the wording', () => {
    const file = read([row(), row({ c_str: 'A08' }), row({ c_grp_tip: 'V', t_des_fra_it: 'Coda' })]);
    expect(file).toEqual({
      schemaVersion: 1, fetchedAt: NOW.toISOString(), unreadable: 0,
      closures: [{
        kind: 'stretch', direction: 'chiasso', from: 'Como Centro', to: 'Chiasso', window: 'continuous', cause: 'works',
        startsAt: '2027-01-11T21:00:00.000Z', endsAt: '2027-01-12T04:00:00.000Z',
      }],
    });
    expect(JSON.stringify(file)).not.toContain('consigliata');
  });

  it.each([
    ['Entrata Chiusa', "Como Centro in entrata e' chiuso al traffico dalle ore 22:00", 'entry', 'Como Centro'],
    ['Uscita Chiusa', "L'uscita di Fino Mornasco e' chiusa al traffico dalle ore 22:00", 'exit', 'Fino Mornasco'],
    ['Allacciamento Chiuso', 'Chiuso al traffico Bivio A8/A9 dalle ore 22:00', 'junction', 'Bivio A8/A9'],
    ['Deviazione', 'Deviazione su Turate dalle ore 22:00', 'diversion', 'Turate'],
  ])('reads "%s"', (label, wording, kind, from) => {
    expect(read([row({ t_des_fra_it: label, t_des_it: wording })]).closures).toMatchObject([{ kind, from, to: null }]);
  });

  it('tells a daily time slot from days of continuous closure', () => {
    const d_sto = Date.parse('2027-01-15T04:00:00.000Z');
    const at = (t_des_it: string) => read([row({ d_sto, t_des_it })]);
    expect(at('Tratto Chiuso tra Turate e Saronno dalle ore 22:00 alle ore 05:00 dal giorno 11/01/2027 al giorno 15/01/2027').closures[0].window).toBe('daily');
    expect(at('Tratto Chiuso tra Turate e Saronno dalle ore 22:00 del giorno 11/01/2027 alle ore 05:00 del giorno 15/01/2027').closures[0].window).toBe('continuous');
    expect(at('Tratto Chiuso tra Turate e Saronno dalle ore 22:00 per lavori')).toMatchObject({ closures: [], unreadable: 1 });
  });

  it('counts what it cannot read instead of guessing it', () => {
    const file = read([
      row({ t_des_fra_it: 'Senso Unico Alternato' }),
      row({ c_dir: 'X' }),
      row({ d_sto: null }),
      row({ d_sto: row().d_sta }),
      row({ t_des_it: 'Lavori notturni' }),
      row({ t_des_it: 'Tratto Chiuso tra Bivio A8 e A9 e Turate dalle ore 22:00' }),
    ]);
    expect(file).toMatchObject({ closures: [], unreadable: 6 });
  });

  it('keeps a closure that has started, which the source no longer lists, until it ends', () => {
    const previous = read([row()]);
    const other = [row({ c_str: 'A01' })];
    expect(read(other, { previous, now: new Date('2027-01-11T22:00:00.000Z') }).closures).toEqual(previous.closures);
    expect(read(other, { previous, now: new Date('2027-01-12T04:00:00.000Z') }).closures).toEqual([]);
    // Gone before it starts means cancelled.
    expect(read(other, { previous, now: new Date('2027-01-11T20:00:00.000Z') }).closures).toEqual([]);
  });

  it('rejects a file that is not the expected one', () => {
    for (const payload of [null, {}, { events: [] }, { events: [{ road: 'A9' }] }]) {
      expect(() => buildA9Closures(payload, { now: NOW })).toThrow(/A9 closures/u);
    }
  });
});

describe('the A9 panel', () => {
  const today = new Date(NOW.getTime() + HOUR);
  const text = (html: string) => new JSDOM(html).window.document.body.textContent!.replace(/\s+/gu, ' ');

  it('says what, where, when, why, when it was read and by whom, in the four languages', () => {
    const file = read([row()]);
    const it = text(renderA9Closures(file, 'it', today));
    expect(it).toContain('Tratto chiuso fra Como Centro e Chiasso, in direzione Chiasso (lavori)');
    expect(it).toContain('Da lunedì 11 gennaio 2027, 22:00 a martedì 12 gennaio 2027, 05:00');
    expect(it).toMatch(/Dato letto il 28 dicembre 2026.*18:00/u);
    expect(text(renderA9Closures(file, 'en', today))).toContain('Closed between Como Centro and Chiasso, towards Chiasso (roadworks)');
    expect(text(renderA9Closures(file, 'de', today))).toContain('Gesperrt zwischen Como Centro und Chiasso, Richtung Chiasso (Bauarbeiten)');
    expect(text(renderA9Closures(file, 'fr', today))).toContain('Tronçon fermé entre Como Centro et Chiasso, en direction de Chiasso (travaux)');
    expect(text(renderA9Closures(file, 'fr', today))).toMatch(/Du lundi 11 janvier 2027.*au mardi 12 janvier 2027/u);
    for (const locale of BORDER_WAIT_LOCALES) {
      expect(renderA9Closures(file, locale, today)).toContain('href="https://www.autostrade.it/it/previsioni"');
    }
  });

  it('claims "none planned" only when every A9 notice was read', () => {
    const none = 'Nessuna chiusura in programma';
    expect(text(renderA9Closures(read([row({ c_str: 'A01' })]), 'it', today))).toContain(none);
    const unclear = text(renderA9Closures(read([row({ c_dir: 'X' })]), 'it', today));
    expect(unclear).not.toContain(none);
    expect(unclear).toContain('Alcuni avvisi non sono riportati qui');
  });

  it('says the data is not available when the copy is missing, broken or too old', () => {
    const file = read([row()]);
    const old = new Date(NOW.getTime() + A9_CLOSURES_MAX_AGE_MS + 1);
    for (const html of [
      renderA9Closures(null, 'it', today),
      renderA9Closures({ ...file, schemaVersion: 2 }, 'it', today),
      renderA9Closures({ ...file, fetchedAt: 'x' }, 'it', today),
      renderA9Closures(file, 'it', old),
    ]) {
      const { document } = new JSDOM(html).window;
      expect(document.querySelector<HTMLElement>('[data-a9-unavailable]')!.hidden).toBe(false);
      expect(document.querySelector('[data-a9-known]')).toBeNull();
    }
  });

  it('hides in the browser what has ended since the page was built', () => {
    const file = read([
      row({ d_sta: NOW.getTime() + 2 * HOUR, d_sto: NOW.getTime() + 5 * HOUR }),
      row({ d_sta: NOW.getTime() + 20 * HOUR, d_sto: NOW.getTime() + 25 * HOUR }),
    ]);
    const visible = (hours: number) => {
      const { document } = new JSDOM(renderA9Closures(file, 'it', today), {
        runScripts: 'dangerously',
        beforeParse(window) { window.Date.now = () => NOW.getTime() + hours * HOUR; },
      }).window;
      const shown = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)].filter((node) => !node.hidden).length;
      return { closures: shown('[data-a9-ends]'), known: shown('[data-a9-known]'), unavailable: shown('[data-a9-unavailable]') };
    };
    expect(visible(1)).toEqual({ closures: 2, known: 1, unavailable: 0 });
    expect(visible(6)).toEqual({ closures: 1, known: 1, unavailable: 0 });
    expect(visible(26)).toEqual({ closures: 0, known: 0, unavailable: 1 });
    expect(visible(49)).toMatchObject({ known: 0, unavailable: 1 });
  });

  it('is on the Chiasso page only, once per language', () => {
    const pages = generateBorderWaitPages({ current: { updatedAt: null, perCrossing: {} }, a9Closures: read([row()]), today });
    const withPanel = Object.keys(pages).filter((path) => pages[path].includes('data-a9-closures='));
    expect(withPanel.sort()).toEqual(BORDER_WAIT_LOCALES.map((locale) => buildOggiPath(locale, 'chiasso-brogeda')).sort());
    const { document } = new JSDOM(pages[buildOggiPath('it', 'chiasso-brogeda')]).window;
    expect(document.querySelectorAll('#a9Closures')).toHaveLength(1);
    expect(document.querySelector('[data-a9-known] li')!.textContent).toContain('Tratto chiuso fra Como Centro e Chiasso');
    expect(document.querySelector<HTMLElement>('[data-a9-unavailable]')!.hidden).toBe(true);
  });
});
