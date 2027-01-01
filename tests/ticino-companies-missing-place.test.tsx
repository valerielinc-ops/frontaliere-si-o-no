/**
 * La directory aziende davanti a una voce del registro crawler senza sede.
 *
 * Il componente aveva un proprio valore di ripiego per la citta' e dichiarava
 * lo stesso cantone per ogni azienda nel JSON-LD: togliere il default dal solo
 * generatore lo avrebbe fatto ricomparire qui.
 */
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import TicinoCompanies from '@/components/vita/TicinoCompanies';

vi.mock('@/data/crawler-companies-auto.json', () => ({
  default: [
    { key: 'prova-ignota', name: 'Prova Ignota', country: 'CH' },
    { key: 'prova-bernese', name: 'Prova Bernese', city: 'Liebefeld', canton: 'BE', country: 'CH' },
  ],
}));
vi.mock('@/data/ticino-companies-extra.json', () => ({
  default: [
    { name: 'Prova Ambigua', city: 'Lengnau', country: 'CH' },
    { name: 'Prova Estera', city: 'Parma', canton: '', country: 'IT' },
    { name: 'Prova Argoviese', city: 'Baden', canton: 'AG' },
  ],
}));
vi.mock('@/services/i18n', () => {
  // Identita' stabile: `t` e' una dipendenza degli effect del componente.
  const t = (key: string, params?: { count?: number }) => (params?.count === undefined ? key : `${key} ${params.count}`);
  return {
    useTranslation: () => ({ t }),
    useLocale: () => ['it', () => {}],
    getCantonI18nParams: () => ({}),
  };
});
vi.mock('@/services/analytics', () => ({
  Analytics: { trackUIInteraction: vi.fn(), trackSelectContent: vi.fn() },
}));
vi.mock('@/services/errorReporter', () => ({ reportCaughtError: vi.fn() }));
vi.mock('@/components/shared/MapCanvas', () => ({
  default: ({ children }: { children?: React.ReactNode }) => <div data-testid="map">{children}</div>,
}));
/** L'icona data a ogni marker, a ogni disegno: un oggetto nuovo fa ricostruire il marker a Leaflet. */
const drawnMarkers = vi.hoisted(() => [] as unknown[]);
vi.mock('react-leaflet', () => ({
  Marker: ({ children, icon }: { children?: React.ReactNode; icon: unknown }) => {
    drawnMarkers.push(icon);
    return <div data-testid="marker">{children}</div>;
  },
  Popup: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
}));

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline fixture')));
});
afterEach(() => {
  cleanup();
  drawnMarkers.length = 0;
  vi.unstubAllGlobals();
});

function organization(name: string) {
  const script = document.getElementById('ticino-companies-structured-data');
  const items = JSON.parse(script?.textContent || '{}').mainEntity.itemListElement;
  return items.find((row: { item: { name: string } }) => row.item.name === name).item;
}

/** L'elenco intero compare un po' alla volta: qui si cerca la voce, come farebbe chi legge. */
const search = (name: string) => fireEvent.change(screen.getByPlaceholderText('companies.search'), { target: { value: name } });

describe('TicinoCompanies con una voce senza sede', () => {
  it('la mostra in elenco senza marker e senza un indirizzo inventato', () => {
    render(<TicinoCompanies />);
    search('Prova Ignota');
    // Una sola intestazione: la card. Il popup della mappa ne avrebbe una seconda.
    const headings = screen.getAllByRole('heading', { name: 'Prova Ignota' });
    expect(headings).toHaveLength(1);
    expect(headings[0].closest('[data-testid="marker"]')).toBeNull();
    const card = headings[0].parentElement!.parentElement!.parentElement!;
    expect(card.querySelector('a[href^="https://"]')).toBeNull();
    expect(card.querySelector('img')).toBeNull();
    expect(organization('Prova Ignota')).not.toHaveProperty('url');
    expect(organization('Prova Ignota').address).toEqual({ '@type': 'PostalAddress', addressCountry: 'CH' });
  });

  it('per una sede nota dichiara il cantone del registro', () => {
    render(<TicinoCompanies />);
    search('Prova Bernese');
    expect(screen.getAllByRole('heading', { name: 'Prova Bernese' })).toHaveLength(2);
    expect(organization('Prova Bernese').address).toMatchObject({
      addressLocality: 'Liebefeld',
      addressRegion: 'BE',
    });
  });

  it.each([
    ['Prova Ambigua', { addressLocality: 'Lengnau', addressCountry: 'CH' }],
    ['Prova Estera', { addressLocality: 'Parma', addressCountry: 'IT' }],
    ['Prova Argoviese', { addressLocality: 'Baden', addressRegion: 'AG', addressCountry: 'CH' }],
  ])('%s: regione e paese vengono dal dato, senza cantone la regione manca', (name, address) => {
    render(<TicinoCompanies />);
    expect(organization(name).address).toEqual({ '@type': 'PostalAddress', ...address });
  });

  it('conta gli annunci ticinesi di ogni azienda, anche se cambiano nome scritto e indirizzo', async () => {
    const job = (company: string, url: string, canton = 'TI') => ({ company, companyKey: '', companyDomain: '', canton, url });
    const eoc = 'Ente Ospedaliero Cantonale (EOC)';
    // The board's loader: the CDN copy every visitor shares, no cache-buster.
    const fetchMock = vi.fn(async (url: unknown) => (String(url).endsWith('/data/jobs-it-index.json')
      ? new Response(JSON.stringify([
        job('Prova Bernese', 'https://lavoro.example.ch/1'),
        job('Prova Bernese', 'https://lavoro.example.ch/2'),
        job('PROVA  BERNESE', 'https://altro.example.ch/3'),
        job('Prova Bernese', 'https://lavoro.example.ch/7', 'BE'),
        job('Prova Estera', 'https://lavoro.example.ch/4'),
        job(eoc, 'https://lavoro.example.ch/6'),
        job('Azienda mai censita', 'https://sconosciuta.example.ch/5'),
      ]))
      : new Response('', { status: 404 })));
    vi.stubGlobal('fetch', fetchMock);
    render(<TicinoCompanies />);
    search('Prova Bernese');
    const [link] = await screen.findAllByRole('link', { name: 'companies.jobsPublishedPlural 3' });
    expect(link.getAttribute('href')).toMatch(/azienda-prova-bernese$/);
    search('Prova Estera');
    expect(screen.getAllByRole('link', { name: 'companies.jobsPublishedSingle 1' }).length).toBeGreaterThan(0);
    // A declared alias opens the hub that holds its jobs.
    search(eoc);
    expect(screen.getAllByRole('link', { name: 'companies.jobsPublishedSingle 1' })[0].getAttribute('href'))
      .toMatch(/azienda-eoc-ente-ospedaliero-cantonale$/);
    expect(fetchMock.mock.calls.map(([url]) => String(url)))
      .toEqual(['/data/jobs-it-board.json', '/data/jobs-it-index.json']);
  });

  it('mentre l’elenco cresce la mappa non si ridisegna, e il puntatore cambia una sola icona', () => {
    vi.useFakeTimers();
    try {
      render(<TicinoCompanies />);
      const markers = screen.getAllByTestId('marker').length;
      const cards = () => document.querySelectorAll('h3').length - markers;
      const before = cards();
      const icons = drawnMarkers.splice(0).slice(-markers);
      for (let i = 0; i < 5; i += 1) act(() => { vi.advanceTimersByTime(0); });
      expect(cards()).toBeGreaterThan(before);
      expect(drawnMarkers).toHaveLength(0);

      const onMap = new Set(Array.from(document.querySelectorAll('[data-testid="marker"] h3'), (h) => h.textContent));
      const card = Array.from(document.querySelectorAll('h3')).find((h) => !h.closest('[data-testid="marker"]') && onMap.has(h.textContent))!;
      fireEvent.mouseEnter(card.closest('.cursor-pointer')!);
      expect(drawnMarkers).toHaveLength(markers);
      expect(drawnMarkers.filter((icon, i) => icon !== icons[i])).toHaveLength(1);
    } finally { vi.useRealTimers(); }
  });

  it('una voce curata fuori dal Ticino dichiara il proprio cantone', () => {
    render(<TicinoCompanies />);
    expect(organization('CEDES AG').address).toMatchObject({ addressLocality: 'Landquart', addressRegion: 'GR' });
  });
});
