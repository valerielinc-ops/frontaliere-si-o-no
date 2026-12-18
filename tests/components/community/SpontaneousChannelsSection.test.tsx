/**
 * «Candidature spontanee» sul sito (scheda 18b). Datori e URL inventati. Con l'interruttore spento non si
 * vede e non si carica nulla; la scheda non e' un annuncio: nessun JobPosting, nessun JSON-LD.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const mocks = vi.hoisted(() => ({ flag: 'on' as string }));

vi.mock('@/services/i18n', () => ({
  getLocale: () => 'it',
  useLocale: () => ['it'],
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock('@/components/community/CompanyFollowCta', () => ({
  default: () => null,
  CompanyFollowPopup: () => null,
}));
vi.mock('@/services/jobAlertService', () => ({ companyAlertKey: (company: string) => company }));

vi.mock('@/services/firebase', () => ({
  getPublicConfigValue: vi.fn(async () => mocks.flag),
}));

import { companyFollowMountPlaceholder } from '@/build-plugins/shared/companyFollowMountPlaceholder';
import CompanyFollowMount from '@/components/community/CompanyFollowMount';
import SpontaneousChannelsSection from '@/components/community/SpontaneousChannelsSection';
import { channelsMatchingQuery, channelsOfCompany, resetSpontaneousChannelsRequest, spontaneousCheckoutFields, spontaneousJobFromChannel } from '@/services/spontaneousApplications';
import { spontaneousJobId } from '../../../functions/src/lib/spontaneousChannelId.js';

const recent = () => new Date(Date.now() - 3 * 86_400_000).toISOString();
const channel = (key: string, company: string) => ({
  id: spontaneousJobId(key), company, companyKey: key, url: `https://${key}.example/lavora-con-noi/`, canton: 'TI', location: 'Lugano',
  titleLang: 'it', evidence: 'page', lastSeenAt: recent(), lastVerifiedAt: recent(),
});
const file = { version: 1, count: 2, channels: [channel('demo-ag', 'Demo AG'), channel('prova-sa', 'Prova SA')] };

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  mocks.flag = 'on';
  resetSpontaneousChannelsRequest();
  fetchMock = vi.fn(async () => ({ ok: true, json: async () => file }));
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('SpontaneousChannelsSection', () => {
  it('with the switch off renders nothing and reads nothing', async () => {
    mocks.flag = 'off';
    const { container } = render(<SpontaneousChannelsSection mode="search" query="" offerAvailable onApply={vi.fn()} />);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(container.innerHTML).toBe('');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('search: the filter is off by default, and opens the cards only when pressed', async () => {
    render(<SpontaneousChannelsSection mode="search" query="" offerAvailable onApply={vi.fn()} />);
    const toggle = await screen.findByRole('button', { name: 'jobBoard.spontaneous.filter' });
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
    expect(screen.queryByTestId('spontaneous-application-card')).toBeNull();
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    expect(screen.getAllByTestId('spontaneous-application-card')).toHaveLength(2);
  });

  it('search: follows the words typed in the search box', async () => {
    render(<SpontaneousChannelsSection mode="search" query="prova" offerAvailable onApply={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'jobBoard.spontaneous.filter' }));
    expect(screen.getAllByTestId('spontaneous-application-card')).toHaveLength(1);
    expect(screen.getByText('Prova SA')).toBeTruthy();
  });

  it('company page: the card of that employer only, labelled, honest, with no structured data', async () => {
    const { container } = render(<SpontaneousChannelsSection mode="company" company="Demo AG" companyKey="demo-ag" offerAvailable onApply={vi.fn()} />);
    await waitFor(() => expect(screen.getAllByTestId('spontaneous-application-card')).toHaveLength(1));
    expect(screen.getByTestId('spontaneous-application-badge').textContent).toBe('jobBoard.spontaneous.badge');
    expect(screen.getByText('jobBoard.spontaneous.honest')).toBeTruthy();
    expect(container.querySelector('script[type="application/ld+json"]')).toBeNull();
    expect(container.innerHTML).not.toContain('JobPosting');
    expect(container.querySelector('[itemtype]')).toBeNull();
  });

  it.each([
    ['demo-ag', 'demo-ag', true],
    ['demo-ag', 'aggregator', false],
    ['parent-group', 'demo-ag', false],
  ])('hydrates a rendered employer hub at %s with key %s (visible: %s)', async (slug, companyKey, visible) => {
    const company = slug === 'demo-ag' ? 'Demo AG' : 'Parent Group';
    const { container } = render(
      <>
        <main className="seo-static-content" dangerouslySetInnerHTML={{ __html:
          `<h1>${company} — posizioni aperte</h1><article>Annuncio del datore</article>`
          + companyFollowMountPlaceholder({ company, companyKey, locale: 'it', surface: 'employer_hub' }),
        }} />
        <CompanyFollowMount staticCompanyPath={`/cerca-lavoro-ticino/azienda-${slug}/`} />
      </>,
    );
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const mount = container.querySelector('[data-company-follow-mount]');
    if (visible) {
      const section = await screen.findByTestId('spontaneous-company-section');
      expect(mount?.contains(section)).toBe(true);
      expect(screen.getByRole('link').getAttribute('href')).toBe(file.channels[0].url);
    } else {
      expect(screen.queryByTestId('spontaneous-company-section')).toBeNull();
    }
  });

  it('company page: another employer shows nothing', async () => {
    const { container } = render(<SpontaneousChannelsSection mode="company" company="Altra AG" companyKey="altra-ag" offerAvailable onApply={vi.fn()} />);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(container.innerHTML).toBe('');
  });

  it('asks the desired role, refuses an empty one, and hands the offer a spontaneous job', async () => {
    const onApply = vi.fn();
    render(<SpontaneousChannelsSection mode="company" company="Demo AG" companyKey="demo-ag" offerAvailable onApply={onApply} />);
    await screen.findByTestId('spontaneous-application-card');
    fireEvent.click(screen.getByRole('button', { name: 'jobBoard.spontaneous.open' }));
    fireEvent.click(screen.getByRole('button', { name: 'jobBoard.spontaneous.cta' }));
    expect(onApply).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toBe('jobBoard.spontaneous.roleRequired');
    fireEvent.change(screen.getByLabelText(/jobBoard.spontaneous.roleLabel/), { target: { value: 'Infermiere' } });
    fireEvent.click(screen.getByRole('button', { name: 'jobBoard.spontaneous.cta' }));
    expect(onApply).toHaveBeenCalledTimes(1);
    expect(onApply.mock.calls[0][0]).toMatchObject({ applicationKind: 'spontaneous', desiredRole: 'Infermiere', company: 'Demo AG' });
  });

  it('without the paid offer only the employer page is offered', async () => {
    render(<SpontaneousChannelsSection mode="company" company="Demo AG" companyKey="demo-ag" offerAvailable={false} onApply={vi.fn()} />);
    await screen.findByTestId('spontaneous-application-card');
    expect(screen.queryByRole('button', { name: 'jobBoard.spontaneous.open' })).toBeNull();
    const link = screen.getByRole('link');
    expect(link.getAttribute('href')).toBe('https://demo-ag.example/lavora-con-noi/');
    expect(link.getAttribute('rel')).toContain('noopener');
  });
});

describe('search words', () => {
  const list = [
    { ...channel('demo-ag', 'Demo AG'), location: 'Lugano' },
    { ...channel('magazzini-sa', 'Magazzini SA'), location: 'Bellinzona' },
    { ...channel('nord-gmbh', 'Nord GmbH'), canton: 'ZH', location: 'Zurigo' },
  ] as any[];
  const names = (query: string) => channelsMatchingQuery(list, query).map((item) => item.company);
  it('a word of 2-3 letters is a whole word of the company or the place', () => {
    expect(names('ag')).toEqual(['Demo AG']);
    expect(names('sa')).toEqual(['Magazzini SA']);
    expect(names('lug')).toEqual([]);
  });
  it('from 4 letters it is the start of a word', () => {
    expect(names('maga')).toEqual(['Magazzini SA']);
    expect(names('azzini')).toEqual([]);
    expect(names('lugan')).toEqual(['Demo AG']);
  });
  it('a canton code finds the channels of that canton', () => {
    expect(names('TI')).toEqual(['Demo AG', 'Magazzini SA']);
    expect(names('zh')).toEqual(['Nord GmbH']);
    expect(names('ti lugano')).toEqual(['Demo AG']);
  });
  it('an empty search matches all', () => { expect(names('  ')).toHaveLength(3); });
});

describe('the channels of an employer\'s page', () => {
  const entry = (company: string, companyKey: string) => ({ ...channel(companyKey || company, company), company, companyKey }) as any;
  const found = (channels: any[], names: { company?: string; companyKey?: string }) => channelsOfCompany(channels, names).map((item) => item.id);

  it('the same name with another key is another employer: nothing', () => {
    const list = [entry('Demo AG', 'demo-ag')];
    expect(found(list, { company: 'Demo AG', companyKey: 'altro-demo' })).toEqual([]);
  });
  it('the same key found whatever way the name is written', () => {
    const list = [entry('Demo AG', 'demo-ag')];
    expect(found(list, { company: 'DEMO  A.G.', companyKey: 'demo-ag' })).toEqual([list[0].id]);
  });
  it('without a key on either side the name is enough when it is unique in the file', () => {
    const noKey = [entry('Demo AG', ''), entry('Prova SA', 'prova-sa')];
    expect(found(noKey, { company: 'demo ag' })).toEqual([noKey[0].id]);
    expect(found(noKey, { company: 'Demo AG', companyKey: 'qualunque' })).toEqual([noKey[0].id]);
    const pageNoKey = [entry('Demo AG', 'demo-ag'), entry('Prova SA', 'prova-sa')];
    expect(found(pageNoKey, { company: 'Demo AG' })).toEqual([pageNoKey[0].id]);
  });
  it('without a key and with two employers of the same name: nothing', () => {
    const twins = [entry('Demo AG', ''), { ...entry('Demo AG', ''), id: 'sp-' + 'b'.repeat(24) }];
    expect(found(twins, { company: 'Demo AG' })).toEqual([]);
    const oneKeyed = [entry('Demo AG', 'demo-ag-ti'), entry('Demo AG', 'demo-ag-zh')];
    expect(found(oneKeyed, { company: 'Demo AG' })).toEqual([]);
    expect(found(oneKeyed, { company: 'Demo AG', companyKey: 'demo-ag-zh' })).toEqual([oneKeyed[1].id]);
  });
  it('a key shared by several channels names none of them, unless the name agrees', () => {
    const aggregator = [entry('Alfa AG', 'agenzia'), entry('Beta SA', 'agenzia')];
    expect(found(aggregator, { company: 'Alfa AG', companyKey: 'agenzia' })).toEqual([aggregator[0].id]);
    expect(found(aggregator, { company: 'Gamma SA', companyKey: 'agenzia' })).toEqual([]);
  });
  it('a key shared across company pages cannot send the channel to the parent page', () => {
    const list = [entry('Demo AG', 'parent-group')];
    expect(channelsOfCompany(list, { company: 'Parent Group', companyKey: 'parent-group', companySlug: 'parent-group' })).toEqual([]);
    expect(channelsOfCompany(list, { company: 'Demo AG', companyKey: 'parent-group', companySlug: 'demo-ag' })).toEqual(list);
  });
  it('an empty name and no key give nothing', () => {
    expect(found([entry('Demo AG', 'demo-ag')], {})).toEqual([]);
  });
});

describe('checkout fields', () => {
  const job = spontaneousJobFromChannel(channel('demo-ag', 'Demo AG') as any, { desiredRole: 'Infermiere', desiredArea: 'Cure' }, { it: 'a', en: 'a', de: 'a', fr: 'a' });
  it('sends the kind and the role for a spontaneous job only', () => {
    expect(spontaneousCheckoutFields(job)).toEqual({ applicationKind: 'spontaneous', desiredRole: 'Infermiere', desiredArea: 'Cure' });
    expect(spontaneousCheckoutFields({ id: 'abc', title: 'Infermiere' })).toEqual({});
  });
});
