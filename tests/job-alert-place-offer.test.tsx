/**
 * «mestiere + città» on the alert surfaces: the page link, the form button and
 * what is saved, checked against what the sender reads out of the saved alert.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import JobAlertForm from '@/components/community/JobAlertForm';
import { renderProfessionCityPage } from '@/build-plugins/professionCityLandings';
import { getProfessionCityDef } from '@/build-plugins/professionCityData';
import type { AnyProfessionId, ProfessionLocale } from '@/build-plugins/professionLandingsData';
import type { ProfessionJobsSnapshot } from '@/build-plugins/professionJobsAggregate';
import { boardAlertCantons, readAlertPlaceOffer } from '@/services/jobAlertPlaceOffer';
import { buildAlertProfile } from '@/services/jobAlertMatching.mjs';
import itCore from '@/services/locales/it-core';
import enCore from '@/services/locales/en-core';
import deCore from '@/services/locales/de-core';
import frCore from '@/services/locales/fr-core';

const { createAlertMock, ui } = vi.hoisted(() => ({
  createAlertMock: vi.fn(async (..._args: unknown[]) => ({ id: 'x', sectors: [], cantonFilter: null })),
  ui: { locale: 'it' as 'it' | 'en' | 'de' | 'fr' },
}));

const DICTIONARIES = { it: itCore, en: enCore, de: deCore, fr: frCore };

vi.mock('@/services/i18n', () => ({
  useTranslation: () => {
    const locale = ui.locale;
    const t = (key: string, params?: Record<string, string>) => Object.entries(params ?? {}).reduce(
      (text, [name, value]) => text.replaceAll(`{${name}}`, value),
      DICTIONARIES[locale][key] ?? key,
    );
    return { t, locale };
  },
}));
vi.mock('@/services/jobAlertService', () => ({
  createAlert: createAlertMock,
  getUserAlerts: vi.fn(async () => []),
  deleteAlert: vi.fn(),
  updateAlert: vi.fn(),
}));
vi.mock('@/services/jobAlertEligibility', () => ({
  getJobAlertEligibility: vi.fn(async () => ({ eligible: false, reason: null })),
}));
vi.mock('@/services/userAlertsCache', () => ({ invalidateUserAlertsCache: vi.fn() }));
vi.mock('@/services/profileFirestore', () => ({ loadEnrichmentProfileFields: vi.fn(async () => ({})) }));
vi.mock('@/services/analytics', () => ({
  Analytics: new Proxy({}, { get: () => vi.fn() }),
}));

const authUser = { uid: 'user-1', email: 'foo@example.com' };
const LOCALES: readonly ProfessionLocale[] = ['it', 'en', 'de', 'fr'];
const SNAPSHOT: ProfessionJobsSnapshot = {
  liveCount: 3, fresh30Count: 0, medianSalaryChf: null, featured: [], jobs: [], topEmployers: [],
};

type Texts = Record<ProfessionLocale, [keyword: string, button: string]>;
const PAIRS: ReadonlyArray<[city: string, id: AnyProfessionId, canton: string, texts: Texts]> = [
  ['zurich', 'infermiere', 'ZH', {
    it: ['infermiere zürich', 'Avvisami per infermiere a Zurigo'],
    en: ['nurse zürich', 'Alert me about nurse jobs in Zurich'],
    de: ['krankenpfleger zürich', 'Alert für Krankenpfleger in Zürich erhalten'],
    fr: ['infirmier zürich', 'M’alerter pour infirmier à Zurich'],
  }],
  ['geneve', 'cuoco', 'GE', {
    it: ['cuoco genève', 'Avvisami per cuoco a Ginevra'],
    en: ['cook genève', 'Alert me about cook jobs in Geneva'],
    de: ['koch genève', 'Alert für Koch in Genf erhalten'],
    fr: ['cuisinier genève', 'M’alerter pour cuisinier à Genève'],
  }],
  ['la-chaux-de-fonds', 'elettricista', 'NE', {
    it: ['elettricista la chaux-de-fonds', 'Avvisami per elettricista a La Chaux-de-Fonds'],
    en: ['electrician la chaux-de-fonds', 'Alert me about electrician jobs in La Chaux-de-Fonds'],
    de: ['elektriker la chaux-de-fonds', 'Alert für Elektriker in La Chaux-de-Fonds erhalten'],
    fr: ['électricien la chaux-de-fonds', 'M’alerter pour électricien à La Chaux-de-Fonds'],
  }],
  ['lugano', 'infermiere', 'TI', {
    it: ['infermiere lugano', 'Avvisami per infermiere a Lugano'],
    en: ['nurse lugano', 'Alert me about nurse jobs in Lugano'],
    de: ['krankenpfleger lugano', 'Alert für Krankenpfleger in Lugano erhalten'],
    fr: ['infirmier lugano', 'M’alerter pour infirmier à Lugano'],
  }],
  ['mendrisio', 'muratore', 'TI', {
    it: ['muratore mendrisio', 'Avvisami per muratore a Mendrisio'],
    en: ['mason mendrisio', 'Alert me about mason jobs in Mendrisio'],
    de: ['maurer mendrisio', 'Alert für Maurer in Mendrisio erhalten'],
    fr: ['maçon mendrisio', 'M’alerter pour maçon à Mendrisio'],
  }],
  ['ascona', 'cameriere', 'TI', {
    it: ['cameriere ascona', 'Avvisami per cameriere ad Ascona'],
    en: ['waiter ascona', 'Alert me about waiter jobs in Ascona'],
    de: ['kellner ascona', 'Alert für Kellner in Ascona erhalten'],
    fr: ['serveur ascona', 'M’alerter pour serveur à Ascona'],
  }],
  ['le-locle', 'autista', 'NE', {
    it: ['autista le locle', 'Avvisami per autista a Le Locle'],
    en: ['driver le locle', 'Alert me about driver jobs in Le Locle'],
    de: ['fahrer le locle', 'Alert für Fahrer in Le Locle erhalten'],
    fr: ['chauffeur le locle', 'M’alerter pour chauffeur au Locle'],
  }],
  ['basel', 'impiegato', 'BS', {
    it: ['impiegato basel', 'Avvisami per impiegato a Basilea'],
    en: ['clerk basel', 'Alert me about clerk jobs in Basel'],
    de: ['sachbearbeiter basel', 'Alert für Sachbearbeiter in Basel erhalten'],
    fr: ['employé basel', 'M’alerter pour employé à Bâle'],
  }],
  ['lugano', 'oss', 'TI', {
    it: ['oss lugano', 'Avvisami per OSS a Lugano'],
    en: ['healthcare assistant lugano', 'Alert me about healthcare assistant jobs in Lugano'],
    de: ['fage lugano', 'Alert für FaGe in Lugano erhalten'],
    fr: ['assistant en soins lugano', 'M’alerter pour assistant en soins à Lugano'],
  }],
];

/** The alert step of a page: its label and the keyword it carries. */
function alertLink(locale: ProfessionLocale, cityKey: string, id: AnyProfessionId) {
  const { html } = renderProfessionCityPage({ locale, cityKey, id, snapshot: SNAPSHOT, distDir: '' });
  // The page minifier drops the quotes of some attributes.
  const tag = new RegExp(`<a href="([^"]*)" data-analytics-label="?profession_journey:${id}:alert"?[^>]*>([^<]*)</a>`).exec(html);
  if (!tag) throw new Error(`no alert link on ${locale}/${cityKey}/${id}`);
  const href = tag[1].replaceAll('&amp;', '&');
  return { label: tag[2], keyword: new URL(href, 'https://example.test').searchParams.get('q')! };
}

const submitButton = () => document.querySelector<HTMLButtonElement>('#job-alert-form button')!;
const hint = () => screen.queryByTestId('job-alert-place-hint');

function openForm(keyword: string, cantonCode: string | null, initialLocations: string[] = []) {
  render(<JobAlertForm authUser={authUser} initialKeyword={keyword} initialCantonCode={cantonCode} initialLocations={initialLocations} />);
  // What `?alert=1` does on the board: open the form without creating.
  fireEvent(window, new CustomEvent('openJobAlert', { detail: {} }));
}

beforeEach(() => {
  createAlertMock.mockClear();
  ui.locale = 'it';
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => cleanup());

describe.each(PAIRS)('%s / %s', (cityKey, id, canton, texts) => {
  it.each(LOCALES)('page link, form button, saved alert and sender agree (%s)', async (locale) => {
    ui.locale = locale;
    const [keyword, button] = texts[locale];
    const def = getProfessionCityDef(cityKey)!;
    expect(def.cantonBfs).toBe(canton);
    expect(alertLink(locale, cityKey, id)).toEqual({ label: button, keyword });

    // The board passes its group key, which the form ignores for half-cantons.
    openForm(keyword, def.cantonUrlKey);
    await waitFor(() => expect(submitButton().textContent).toBe(button));
    expect(hint()).not.toBeNull();

    fireEvent.click(submitButton());
    await waitFor(() => expect(createAlertMock).toHaveBeenCalledTimes(1));
    const saved = createAlertMock.mock.calls[0][2] as Record<string, unknown>;
    expect(saved).toEqual({
      keywords: [keyword],
      locations: [],
      contractTypes: [],
      sectors: [],
      cantonFilter: def.cantonUrlKey === 'BASILEA' ? null : [canton],
      frequency: 'daily',
      frequencyOverride: true,
      locale,
    });

    const profile = buildAlertProfile(saved);
    expect(profile.cantons).toEqual([canton.toLowerCase()]);
    expect(profile.preferredTowns).toHaveLength(1);
  });
});

describe('the second line', () => {
  it.each([
    ['it', 'Prima le offerte a Lugano. Se sono poche, aggiungiamo quelle del resto del Ticino.'],
    ['en', 'Jobs in Lugano come first. If there are only a few, we add those from the rest of Ticino.'],
    ['de', 'Zuerst die Stellen in Lugano. Sind es wenige, ergänzen wir sie mit Stellen aus dem übrigen Tessin.'],
    ['fr', 'D’abord les offres à Lugano. S’il y en a peu, nous ajoutons celles du reste du Tessin.'],
  ] as const)('names Ticino (%s)', async (locale, text) => {
    ui.locale = locale;
    openForm('infermiere lugano', 'TI');
    await waitFor(() => expect(hint()?.textContent).toBe(text));
  });

  it.each([
    ['it', 'cuoco aarau', 'Prima le offerte ad Aarau. Se sono poche, aggiungiamo quelle del resto del Canton Argovia.'],
    ['en', 'cook aarau', 'Jobs in Aarau come first. If there are only a few, we add those from the rest of the canton of Aargau.'],
    ['de', 'koch aarau', 'Zuerst die Stellen in Aarau. Sind es wenige, ergänzen wir sie mit Stellen aus dem übrigen Kanton Aargau.'],
    ['fr', 'cuisinier aarau', 'D’abord les offres à Aarau. S’il y en a peu, nous ajoutons celles du reste du canton d\'Argovie.'],
  ] as const)('names the other cantons (%s)', async (locale, keyword, text) => {
    ui.locale = locale;
    openForm(keyword, null);
    await waitFor(() => expect(hint()?.textContent).toBe(text));
  });
});

describe('everything else stays as it was', () => {
  it.each([
    'infermiere',
    'lugano',
    'developer lugano',
    'infermiere lugano, cuoco',
    'infermiere lugano, cuoco lugano',
    'infermiere lugano e mendrisio',
    'infermiere zurigo', // outside the chosen canton
    'sanità lugano',
    'infermiere canton ticino',
  ])('keeps the generic button for «%s»', async (keyword) => {
    openForm('infermiere lugano', 'TI');
    await waitFor(() => expect(hint()).not.toBeNull());
    fireEvent.change(document.getElementById('job-alert-keyword')!, { target: { value: keyword } });
    expect(submitButton().textContent).toBe(itCore['jobAlert.create']);
    expect(hint()).toBeNull();
  });

  it('keeps the generic button once a town is picked under «Zona»', async () => {
    openForm('infermiere lugano', 'TI');
    await waitFor(() => expect(hint()).not.toBeNull());
    fireEvent.click(document.querySelector('button[aria-controls="job-alert-advanced"]')!);
    fireEvent.click(screen.getByRole('button', { name: 'Mendrisio' }));
    expect(submitButton().textContent).toBe(itCore['jobAlert.create']);
    expect(hint()).toBeNull();
  });

  it('keeps the role alone on a page whose town is also an ordinary word', () => {
    expect(alertLink('it', 'roche', 'infermiere')).toEqual({ label: 'Avvisi sulle nuove offerte', keyword: 'infermiere' });
  });
});

describe('boardAlertCantons', () => {
  it.each([
    ['infermiere', 'TI', ['TI']],
    ['infermiere lugano', 'TI', ['TI']],
    ['developer', 'BASILEA', ['BL', 'BS']],
    ['infermiere lugano', 'ZH', null],
    ['lugano', 'ZH', null],
    ['infermiere', '_AGGREGATE_', null],
    ['developer', 'APPENZELLO', ['AI', 'AR']],
    ['ticino', 'BASILEA', null],
    ['infermiere canton ticino', 'BASILEA', null],
    ['cuoco, grigioni', 'TI', null],
    ['infermiere lugano ticino', 'TI', ['TI']],
    ['zurigo', 'ZH', ['ZH']],
  ])('«%s» on %s', (keyword, pageCanton, expected) => {
    expect(boardAlertCantons(keyword, pageCanton)).toEqual(expected);
  });
});

describe('readAlertPlaceOffer', () => {
  it('needs one canton to fill from', () => {
    expect(readAlertPlaceOffer('infermiere lugano', ['TI', 'ZH'], 'it')).toBeNull();
    expect(readAlertPlaceOffer('infermiere lugano', [], 'it')).toMatchObject({ canton: 'TI' });
  });

  it('reads «mestiere, città» as the sender does, and writes the role for a sentence', () => {
    expect(readAlertPlaceOffer('Infermiere, Lugano', [], 'it')).toMatchObject({ role: 'infermiere', town: 'Lugano' });
  });
});
