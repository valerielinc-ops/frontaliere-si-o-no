import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { JSDOM } from 'jsdom';
import { expect, it, vi } from 'vitest';
import { buildComparisonsHubPath, COMPARISONS_LOCALES } from '../../build-plugins/comparisonsHubData';
import { ALL_FAQ_HUB, buildFaqHubPath } from '../../data/faq-hub';
import { emitStaticPages } from '../utils/emitStaticPages';

const buildDates = ['2026-12-29T12:00:00Z', '2027-01-02T12:00:00Z'];
const taxQuestions = {
  it: 'Come si calcola il prelievo fiscale totale di un nuovo frontaliere?',
  en: 'How do I compute the total tax burden as a new cross-border worker?',
  de: 'Wie berechne ich die Gesamtsteuerlast als neuer Grenzgänger?',
  fr: 'Comment calculer la charge fiscale totale d’un nouveau frontalier ?',
};

it.each(buildDates)('emits evergreen comparison copy and retains source years on %s', async (date) => {
  const root = mkdtempSync(path.join(tmpdir(), 'evergreen-comparisons-'));
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(date));
  vi.stubEnv('SKIP_COMPARISONS_HUB', '0');
  vi.resetModules();
  try {
    const { comparisonsHubPlugin } = await import('../../build-plugins/comparisonsHubPlugin');
    mkdirSync(path.join(root, 'dist'));
    await (comparisonsHubPlugin(root).closeBundle as () => Promise<void>)();
    for (const locale of COMPARISONS_LOCALES) {
      const route = buildComparisonsHubPath(locale);
      const html = readFileSync(path.join(root, 'dist', route, 'index.html'), 'utf8');
      const dom = new JSDOM(html);
      try {
        const doc: Document = dom.window.document;
        const captions = Array.from(doc.querySelectorAll('caption'), (caption) => caption.textContent);
        expect(doc.title).not.toMatch(/202[67]/);
        expect(doc.querySelector('meta[name="description"]')?.getAttribute('content')).not.toMatch(/202[67]/);
        expect(doc.body.textContent).toContain(taxQuestions[locale]);
        expect(captions.some((caption) => caption?.includes('2026'))).toBe(true);
        expect(doc.querySelector('a[href*="bsv.admin.ch/dam/"]')?.getAttribute('href')).toMatch(
          date.startsWith('2026') ? /20260101/ : /Importi-validi_2027/,
        );
      } finally {
        dom.window.close();
      }
    }
  } finally {
    vi.unstubAllEnvs();
    vi.useRealTimers();
    vi.resetModules();
    rmSync(root, { recursive: true, force: true });
  }
}, 30_000);

it('emits the general FAQ copy separately from dated entries and links', async () => {
  const { __renderFaqHubPageForTest } = await import('../../build-plugins/faqHubPlugin');
  for (const locale of COMPARISONS_LOCALES) {
    const { html } = __renderFaqHubPageForTest(
      locale, undefined, new Set(COMPARISONS_LOCALES), new Set(ALL_FAQ_HUB.map(({ id }) => id)),
    );
    expect(html).toContain(buildFaqHubPath(locale));
    expect(html).toContain('fisco-imposta-fonte-ticino-2027/');
    expect(html).not.toMatch(/fisco 2026|2026 tax deadlines|Steuerfristen 2026|échéances fiscales 2026/);
    if (locale !== 'it') expect(html).toMatch(/href="[^"]+-2026\/"/);
  }
});

it('emits evergreen calculator editorial and translated consulting metadata', async () => {
  const salaryRoutes = ['/calcola-stipendio/', '/en/calculate-salary/', '/de/gehalt-berechnen/', '/fr/calculer-salaire/'];
  const salary = await emitStaticPages(salaryRoutes[0], salaryRoutes);
  expect(salary[salaryRoutes[1]]).toContain('uses Swiss and Italian tax and social security parameters');
  expect(salary[salaryRoutes[1]]).toContain('The tools explain how the Switzerland–Italy tax agreement');
  expect(salary[salaryRoutes[2]]).toContain('Steuer- und Sozialversicherungsparameter der Schweiz und Italiens');
  expect(salary[salaryRoutes[3]]).toContain('paramètres fiscaux et de sécurité sociale de la Suisse');

  const consultingRoutes = ['/consulenza/', '/en/consulting/', '/de/beratung/', '/fr/consultation/'];
  const consulting = await emitStaticPages(consultingRoutes[0], consultingRoutes);
  for (const route of consultingRoutes.slice(1)) {
    expect(consulting[route].match(/<title>[^<]+/)?.[0]).not.toMatch(/2026/);
  }
}, 30_000);
