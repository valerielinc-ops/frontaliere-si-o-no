import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import JobAlertStickyBanner from '@/components/community/JobAlertStickyBanner';
import { consumeJobAlertOpen } from '@/services/jobAlertOpenSignal';
import { consumePendingJobAlert } from '@/services/pendingJobAlert';

const {
 trackJobAlertCtaClick,
 trackJobAlertAuthHandoff,
 trackJobAlertCreated,
 subscribeJobAlertOneTap,
} = vi.hoisted(() => ({
 trackJobAlertCtaClick: vi.fn(),
 trackJobAlertAuthHandoff: vi.fn(),
 trackJobAlertCreated: vi.fn(),
 subscribeJobAlertOneTap: vi.fn(),
}));

vi.mock('@/services/jobAlertService', () => ({
 subscribeJobAlertOneTap,
 stripKeywordEmoji: (value: string) => value.replace(/^\p{Extended_Pictographic}\s*/u, ''),
}));

vi.mock('@/hooks/useJobAlertEligibility', () => ({
 useJobAlertEligibility: () => true,
}));

vi.mock('@/services/analytics', () => ({
 Analytics: {
 trackJobAlertCtaClick,
 trackJobAlertAuthHandoff,
 trackJobAlertCreated,
 trackJobAlertCtaShown: vi.fn(),
 },
}));

vi.mock('@/services/i18n', () => ({
 useTranslation: () => ({
 t: (key: string) => ({
 'jobAlert.stickyBannerText': 'Ti avvisiamo quando escono offerte come queste.',
 'jobAlert.stickyBannerCta': 'Crea alert gratis',
 'jobAlert.stickyBannerAria': 'Invito a iscriversi alle alert lavoro',
 'common.close': 'Chiudi',
 }[key] ?? key),
 }),
}));

vi.mock('@/components/shared/BottomPromptShell', () => ({
 default: ({ children }: { children: ReactNode }) => (
 <div data-testid="bottom-prompt-shell">{children}</div>
 ),
}));

function readAndScroll() {
 act(() => vi.advanceTimersByTime(20_000));
 Object.defineProperty(window, 'scrollY', { configurable: true, value: 300 });
 fireEvent.scroll(window);
}

vi.mock('@/services/jobAlertPromptPolicy', () => ({
 canShowJobAlertPrompt: () => true, markJobAlertPromptShown: vi.fn(), dismissJobAlertPrompt: vi.fn(),
}));

describe('JobAlertStickyBanner', () => {
 beforeEach(() => {
 vi.useFakeTimers();
 localStorage.clear();
 trackJobAlertCtaClick.mockClear();
 trackJobAlertAuthHandoff.mockClear();
 trackJobAlertCreated.mockClear();
 subscribeJobAlertOneTap.mockReset();
 Object.defineProperty(window, 'innerHeight', { configurable: true, value: 600 });
 Object.defineProperty(window, 'scrollY', { configurable: true, value: 100 });
 Object.defineProperty(document.documentElement, 'scrollHeight', { configurable: true, value: 1000 });
 vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
 callback(0);
 return 1;
 });
 });

 afterEach(() => {
 cleanup();
 consumeJobAlertOpen();
 vi.restoreAllMocks();
 vi.useRealTimers();
 });

 it('requires both twenty seconds and a deliberate scroll before offering an alert', () => {
 render(<JobAlertStickyBanner />);
 expect(screen.queryByRole('button', { name: 'Crea alert gratis' })).toBeNull();
 act(() => vi.advanceTimersByTime(20_000));
 expect(screen.queryByRole('button', { name: 'Crea alert gratis' })).toBeNull();
 Object.defineProperty(window, 'scrollY', { configurable: true, value: 300 });
 fireEvent.scroll(window);
 expect(screen.getByRole('button', { name: 'Crea alert gratis' })).toBeTruthy();
 });

 it('keeps a dismissed banner closed on subsequent scrolls', () => {
 render(<JobAlertStickyBanner />);
 readAndScroll();
 fireEvent.click(screen.getByRole('button', { name: 'Chiudi' }));
 fireEvent.scroll(window);
 expect(screen.queryByRole('button', { name: 'Crea alert gratis' })).toBeNull();
 });

 it('puts the primary CTA on its own full-width touch row on mobile', () => {
 render(<JobAlertStickyBanner />);
 readAndScroll();

 const cta = screen.getByRole('button', { name: 'Crea alert gratis' });
 const close = screen.getByRole('button', { name: 'Chiudi' });

 expect(cta.className).toContain('w-full');
 expect(cta.className).toContain('min-h-[48px]');
 expect(close.className).toContain('absolute');
 expect(close.className).toContain('min-w-[44px]');
 expect(cta.compareDocumentPosition(close) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
 });

 it('keeps the alert action as the conversion event, not the close control', () => {
 const dispatchSpy = vi.spyOn(window, 'dispatchEvent');
 render(<JobAlertStickyBanner keyword="infermiere" />);
 readAndScroll();

 fireEvent.click(screen.getByRole('button', { name: 'Crea alert gratis' }));

 expect(trackJobAlertCtaClick).toHaveBeenCalledWith('sticky_banner', 'open');
 expect(dispatchSpy.mock.calls.some(([event]) => event.type === 'openJobAlert')).toBe(true);
 expect(consumeJobAlertOpen()).toEqual({ keyword: 'infermiere', origin: 'sticky_banner' });
 });

 it('parks the keyword and sticky origin before asking an anonymous visitor to authenticate', () => {
 const onRequireAuth = vi.fn();
 render(<JobAlertStickyBanner keyword="infermiere" onRequireAuth={onRequireAuth} />);
 readAndScroll();

 fireEvent.click(screen.getByRole('button', { name: 'Crea alert gratis' }));

 expect(onRequireAuth).toHaveBeenCalledTimes(1);
 expect(consumePendingJobAlert()).toEqual(expect.objectContaining({
  origin: 'sticky_banner',
  config: expect.objectContaining({
   keywords: ['infermiere'],
   frequency: 'weekly',
   locale: 'it',
  }),
 }));
 expect(trackJobAlertAuthHandoff).toHaveBeenCalledWith('sticky_banner', 'pending_saved', 'infermiere');
 expect(consumeJobAlertOpen()).toBeNull();
 });

 it('creates the keyword directly for an authenticated visitor and records sticky attribution', async () => {
 const createdAlert = { id: 'alert-1' };
 subscribeJobAlertOneTap.mockResolvedValueOnce(createdAlert);
 render(
  <JobAlertStickyBanner
   userId="user-1"
   email="sticky-user-email"
   locale="it"
   keyword="infermiere"
   subscribe={subscribeJobAlertOneTap}
  />,
 );
 readAndScroll();

 await act(async () => {
  fireEvent.click(screen.getByRole('button', { name: 'Crea alert gratis' }));
  await Promise.resolve();
 });

 expect(screen.getByRole('status')).toBeTruthy();
 expect(subscribeJobAlertOneTap).toHaveBeenCalledWith('user-1', 'sticky-user-email', 'infermiere', 'it');
 expect(trackJobAlertCreated).toHaveBeenCalledWith(expect.objectContaining({
  keywords: 'infermiere',
  frequency: 'weekly',
  surface: 'sticky_banner',
  authPath: 'direct',
 }));
 expect(trackJobAlertCtaClick).toHaveBeenCalledWith('sticky_banner', 'success', 'infermiere');
 });

 it('keeps the banner retryable and reports an authenticated create error', async () => {
 subscribeJobAlertOneTap.mockRejectedValueOnce(new Error('create failed'));
 render(
  <JobAlertStickyBanner
   userId="user-1"
   email="sticky-user-email"
   keyword="infermiere"
   subscribe={subscribeJobAlertOneTap}
  />,
 );
 readAndScroll();

 await act(async () => {
  fireEvent.click(screen.getByRole('button', { name: 'Crea alert gratis' }));
  await Promise.resolve();
 });

 expect(screen.getByRole('alert')).toBeTruthy();
 expect(trackJobAlertCtaClick).toHaveBeenCalledWith('sticky_banner', 'error', 'infermiere');
 expect(screen.getByRole('button', { name: 'Crea alert gratis' })).toBeEnabled();
 });
});

describe('JobAlertStickyBanner — canton of the board page', () => {
 beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  subscribeJobAlertOneTap.mockReset();
  subscribeJobAlertOneTap.mockResolvedValue({ id: 'alert-1' });
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: 600 });
  Object.defineProperty(window, 'scrollY', { configurable: true, value: 100 });
  Object.defineProperty(document.documentElement, 'scrollHeight', { configurable: true, value: 1000 });
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
   callback(0);
   return 1;
  });
 });

 afterEach(() => {
  cleanup();
  consumeJobAlertOpen();
  vi.restoreAllMocks();
  vi.useRealTimers();
 });

 async function clickCreate() {
  readAndScroll();
  vi.useRealTimers();
  fireEvent.click(screen.getByRole('button', { name: 'Crea alert gratis' }));
 }

 it.each([
  ['infermiere', 'TI', ['TI']],
  ['infermiere lugano', 'TI', ['TI']],
  ['developer', 'BASILEA', ['BL', 'BS']],
 ])('saves «%s» on %s with the canton, signed in', async (keyword, cantonCode, cantons) => {
  render(<JobAlertStickyBanner userId="user-1" email="sticky-user-email" keyword={keyword} cantonCode={cantonCode} subscribe={subscribeJobAlertOneTap} />);
  await clickCreate();
  await vi.waitFor(() => expect(subscribeJobAlertOneTap).toHaveBeenCalledWith(
   'user-1', 'sticky-user-email', keyword, 'it', undefined, cantons,
  ));
  expect(subscribeJobAlertOneTap).toHaveBeenCalledTimes(1);
 });

 it('parks the canton with the keyword for an anonymous visitor', async () => {
  const onRequireAuth = vi.fn();
  render(<JobAlertStickyBanner keyword="infermiere" cantonCode="ZH" onRequireAuth={onRequireAuth} />);
  await clickCreate();
  await vi.waitFor(() => expect(onRequireAuth).toHaveBeenCalledTimes(1));
  expect(consumePendingJobAlert()?.config).toMatchObject({ keywords: ['infermiere'], cantonFilter: ['ZH'], locations: [] });
 });

 it('saves no canton when the keyword names a town elsewhere', async () => {
  render(<JobAlertStickyBanner userId="user-1" email="sticky-user-email" keyword="infermiere lugano" cantonCode="ZH" subscribe={subscribeJobAlertOneTap} />);
  await clickCreate();
  await vi.waitFor(() => expect(subscribeJobAlertOneTap).toHaveBeenCalled());
  expect(subscribeJobAlertOneTap.mock.calls[0]).toEqual(['user-1', 'sticky-user-email', 'infermiere lugano', 'it']);
 });
});
