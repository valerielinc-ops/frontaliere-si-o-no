/**
 * «Candidature spontanee» sul sito (scheda 18b). Datori e URL inventati. Con l'interruttore spento non si
 * vede e non si carica nulla; la scheda non e' un annuncio: nessun JobPosting, nessun JSON-LD.
 */
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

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
import { channelsMatchingQuery, channelsOfCompany, resetSpontaneousChannelsRequest, storeSpontaneousBoardDraft, takeSpontaneousBoardDraft, spontaneousCheckoutFields, spontaneousJobFromChannel } from '@/services/spontaneousApplications';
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
afterEach(() => {
  cleanup();
  sessionStorage.clear();
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

describe('SpontaneousChannelsSection', () => {
  it('with the switch off renders nothing and reads nothing', async () => {
    mocks.flag = 'off';
    const { container } = render(<SpontaneousChannelsSection mode="search" query="" offerAvailable onApply={vi.fn()} />);
    await act(async () => {});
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
      fireEvent.click(screen.getByRole('button', { name: 'jobBoard.spontaneous.open' }));
      fireEvent.change(screen.getByLabelText('jobBoard.spontaneous.roleLabel'), { target: { value: 'Infermiere' } });
      fireEvent.change(screen.getByLabelText('jobBoard.spontaneous.areaLabel'), { target: { value: 'Cure' } });
      const submit = screen.getByRole('button', { name: 'jobBoard.spontaneous.cta' });
      const assign = vi.fn();
      vi.stubGlobal('window', Object.create(window, { location: { value: { assign } } }));
      try {
        fireEvent.submit(submit.closest('form')!);
      } finally {
        vi.unstubAllGlobals();
      }
      expect(assign).toHaveBeenCalledExactlyOnceWith(`/cerca-lavoro-ticino/?spontanea=${file.channels[0].id}`);
      expect(takeSpontaneousBoardDraft(file.channels[0].id)).toEqual({ desiredRole: 'Infermiere', desiredArea: 'Cure' });
      expect(container.querySelector('a[href*="spontanea="]')).toBeNull();
    } else {
      expect(screen.queryByTestId('spontaneous-company-section')).toBeNull();
    }
  });

  it.each([false, true])('search: opens the requested card and resumes the offer with a valid role (%s)', async (hasRole) => {
    const params = new URLSearchParams({ spontanea: file.channels[1].id });
    if (hasRole) storeSpontaneousBoardDraft(file.channels[1].id, { desiredRole: 'Infermiere', desiredArea: 'Cure' });
    window.history.replaceState({ test: true }, '', `/cerca-lavoro-ticino/?${params}&keep=1#jobs`);
    const onApply = vi.fn();
    const { rerender } = render(<SpontaneousChannelsSection mode="search" query="demo" offerAvailable={false} offerReady={false} onApply={onApply} />);
    const toggle = await screen.findByRole('button', { name: 'jobBoard.spontaneous.filter' });
    expect(onApply).not.toHaveBeenCalled();
    rerender(<SpontaneousChannelsSection mode="search" query="demo" offerAvailable onApply={onApply} />);
    await waitFor(() => expect(toggle.getAttribute('aria-pressed')).toBe('true'));
    expect(screen.getAllByTestId('spontaneous-application-card')[0].dataset.channelId).toBe(file.channels[1].id);
    expect(screen.getByLabelText<HTMLInputElement>('jobBoard.spontaneous.roleLabel').value).toBe(hasRole ? 'Infermiere' : '');
    expect(screen.getByLabelText<HTMLInputElement>('jobBoard.spontaneous.areaLabel').value).toBe(hasRole ? 'Cure' : '');
    expect(sessionStorage.length).toBe(0);
    expect(window.location.search + window.location.hash).toBe('?keep=1#jobs');
    expect(window.history.state).toEqual({ test: true });
    if (hasRole) {
      expect(onApply).toHaveBeenCalledTimes(1);
      expect(onApply).toHaveBeenCalledWith(expect.objectContaining({
        id: file.channels[1].id, applicationKind: 'spontaneous', desiredRole: 'Infermiere', desiredArea: 'Cure',
      }));
    }
  });

  describe('a channel that opens a list of roles', () => {
    const list = { ...file.channels[1], listing: true as const };
    beforeEach(() => {
      fetchMock.mockImplementation(async () => ({ ok: true, json: async () => ({ ...file, channels: [file.channels[0], list] }) }));
    });
    const expectLinkOnly = (card: HTMLElement) => {
      expect(card.querySelector('a')?.getAttribute('href')).toBe(list.url);
      expect(card.querySelectorAll('a')).toHaveLength(1);
      expect(card.querySelector('button, form, input')).toBeNull();
    };

    it.each([
      ['the board', { offerAvailable: true, onApply: vi.fn() }],
      ['a static or closed-ad page', { offerAvailable: false, boardPath: '/cerca-lavoro-ticino/' }],
    ])('company card on %s: the official link and nothing to buy', async (_place, props) => {
      const { unmount } = render(<SpontaneousChannelsSection mode="company" company="Prova SA" companyKey="prova-sa" {...props} />);
      expectLinkOnly(await screen.findByTestId('spontaneous-application-card'));
      unmount();
      // The channel of one form, in the same file and place, is offered as before.
      render(<SpontaneousChannelsSection mode="company" company="Demo AG" companyKey="demo-ag" {...props} />);
      expect(await screen.findByRole('button', { name: 'jobBoard.spontaneous.open' })).toBeTruthy();
    });

    it('search: link only, even from an address and a draft that ask for the offer', async () => {
      const onApply = vi.fn();
      storeSpontaneousBoardDraft(list.id, { desiredRole: 'Infermiere' });
      window.history.replaceState(null, '', `/cerca-lavoro-ticino/?spontanea=${list.id}`);
      render(<SpontaneousChannelsSection mode="search" query="" offerAvailable onApply={onApply} />);
      const cards = await screen.findAllByTestId('spontaneous-application-card');
      expect(cards.map((card) => card.dataset.channelId)).toEqual([list.id, file.channels[0].id]);
      expectLinkOnly(cards[0]);
      expect(cards[1].querySelector('button')).not.toBeNull();
      expect(onApply).not.toHaveBeenCalled();
      expect(window.location.search).toBe('');
    });
  });

  it('keeps the hub handoff through the auth-keyed board remount', async () => {
    const id = file.channels[1].id;
    const path = '/cerca-lavoro-ticino/';
    const onApply = vi.fn();
    storeSpontaneousBoardDraft(id, { desiredRole: 'Infermiere' });
    window.history.replaceState(null, '', `${path}?spontanea=${id}`);

    const { rerender } = render(
      <SpontaneousChannelsSection key="anonymous" mode="search" offerAvailable offerReady={false} onApply={onApply} />,
    );
    await screen.findByRole('button', { name: 'jobBoard.spontaneous.filter' });
    expect(window.location.search).toBe(`?spontanea=${id}`);
    expect(onApply).not.toHaveBeenCalled();

    rerender(<SpontaneousChannelsSection key="signed-in" mode="search" offerAvailable onApply={onApply} />);
    expect((await screen.findByRole('textbox', { name: 'jobBoard.spontaneous.roleLabel' })).getAttribute('value')).toBe('Infermiere');
    expect(screen.getByRole('button', { name: 'jobBoard.spontaneous.filter' }).getAttribute('aria-pressed')).toBe('true');
    expect(onApply).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id, desiredRole: 'Infermiere' }));
    expect(window.location.pathname).toBe(path);
    expect(window.location.search).toBe('');
  });

  it.each(['expired', 'different'])('search: ignores a %s draft', async (scenario) => {
    const id = file.channels[1].id;
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() - (scenario === 'expired' ? 11 * 60_000 : 0));
    storeSpontaneousBoardDraft(scenario === 'different' ? file.channels[0].id : id, { desiredRole: 'Infermiere', desiredArea: 'Cure' });
    clock.mockRestore();
    window.history.replaceState(null, '', `/cerca-lavoro-ticino/?spontanea=${id}`);
    const onApply = vi.fn();
    render(<SpontaneousChannelsSection mode="search" offerAvailable onApply={onApply} />);
    expect((await screen.findByLabelText<HTMLInputElement>('jobBoard.spontaneous.roleLabel')).value).toBe('');
    expect(onApply).not.toHaveBeenCalled();
    expect(sessionStorage.length).toBe(1);
  });

  it('JobBoard gates the lazy search section on the flag or the initial channel parameter', () => {
    const board = readFileSync('components/community/JobBoard.tsx', 'utf8');
    expect(board).toMatch(/const \[hasSpontaneousEntry\] = useState\(\(\) =>[\s\S]*?URLSearchParams\(window.location.search\).has\('spontanea'\)/);
    expect(board).toMatch(/\{\(spontaneousApplicationsEnabled \|\| hasSpontaneousEntry\) && !companySlugFilter && \(\s*<Suspense[^>]*>\s*<SpontaneousChannelsSection\s+mode="search"/);
  });

  it.each(['unknown', 'expired', 'off'])('search: removes the query for an %s channel without opening anything', async (scenario) => {
    const expired = { ...file.channels[1], lastVerifiedAt: new Date(Date.now() - 365 * 86_400_000).toISOString(), lastSeenAt: null };
    if (scenario === 'expired') fetchMock.mockResolvedValue({ ok: true, json: async () => ({ ...file, channels: [file.channels[0], expired] }) });
    if (scenario === 'off') mocks.flag = 'off';
    const id = scenario === 'unknown' ? 'sp-' + 'a'.repeat(24) : file.channels[1].id;
    window.history.replaceState(null, '', `/cerca-lavoro-ticino/?spontanea=${id}`);
    const onApply = vi.fn();
    render(<SpontaneousChannelsSection mode="search" offerAvailable onApply={onApply} />);
    await waitFor(() => expect(window.location.search).toBe(''));
    expect(screen.queryByTestId('spontaneous-application-card')).toBeNull();
    expect(onApply).not.toHaveBeenCalled();
    if (scenario === 'off') expect(fetchMock).not.toHaveBeenCalled();
  });

  it('company page: another employer shows nothing', async () => {
    const { container } = render(<SpontaneousChannelsSection mode="company" company="Altra AG" companyKey="altra-ag" offerAvailable onApply={vi.fn()} />);
    await act(async () => {});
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
    expect(window.location.pathname).toBe('/');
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
  it('a channel under a declared alias is found on the page of its employer', () => {
    const list = [entry('Coop Genossenschaft', 'coop-test')];
    expect(channelsOfCompany(list, { company: 'Coop Genossenschaft', companyKey: 'coop-test', companySlug: 'coop' })).toEqual(list);
    expect(channelsOfCompany(list, { company: 'Coop City', companyKey: 'coop-test', companySlug: 'coop' })).toEqual([]);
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
