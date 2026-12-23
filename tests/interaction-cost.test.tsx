/**
 * What a tap on a phone has to wait for.
 *
 * Measured on 2026-12-23 (CPU 6x): opening the menu re-rendered the whole page
 * under it (100ms on the job board), several components read widths inside
 * React's commit and forced the layout of thousands of nodes (up to 320ms),
 * and a directory of 1,100 companies was drawn in one 3s task.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Home } from 'lucide-react';
import { MobileMenuButton, MobileMenuPanel, setMobileMenuOpen } from '@/components/navigation/MobileMenu';
import { SubTabNav } from '@/components/navigation/SubTabNav';
import TrendingSection from '@/components/community/TrendingSection';
import JobSearchFloatingButton from '@/components/shared/JobSearchFloatingButton';
import { RotatingItems } from '@/components/shared/RotatingItems';
import { WhenNear } from '@/components/shared/WhenNear';
import { useGrowingList } from '@/hooks/useGrowingList';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  window.history.replaceState({}, '', '/');
});

describe('phone menu', () => {
  it('opens and closes without rendering the page around it', () => {
    const page = vi.fn();
    const items = vi.fn(() => <a href="/guida-frontaliere/">Guida</a>);
    const Page = () => {
      page();
      return <><MobileMenuButton /><MobileMenuPanel>{items}</MobileMenuPanel><main>Annunci</main></>;
    };
    render(<Page />);
    expect(items).not.toHaveBeenCalled();
    const button = screen.getByRole('button', { name: 'Apri menu' });
    fireEvent.click(button);
    expect(screen.getByText('Guida')).toBeTruthy();
    expect(button.getAttribute('aria-expanded')).toBe('true');
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByText('Guida')).toBeNull();
    fireEvent.click(button);
    act(() => setMobileMenuOpen(false)); // a link of the menu was followed
    expect(screen.queryByText('Guida')).toBeNull();
    expect(page).toHaveBeenCalledTimes(1);
  });

  it('is closed again after the page that had it open is gone', () => {
    const view = render(<><MobileMenuButton /><MobileMenuPanel>{() => 'voci'}</MobileMenuPanel></>);
    fireEvent.click(screen.getByRole('button'));
    view.unmount();
    render(<MobileMenuButton />);
    expect(screen.getByRole('button', { name: 'Apri menu' })).toBeTruthy();
  });
});

describe('rotating links', () => {
  const list = ['a', 'b', 'c', 'd'];
  const shown = (container: HTMLElement) => container.textContent;

  it('move on by themselves, and start over with another list', () => {
    vi.useFakeTimers();
    const page = vi.fn();
    const Page = ({ items, listKey }: { items: string[]; listKey: string }) => {
      page();
      return <RotatingItems items={items} listKey={listKey} size={2}>{(item) => <i key={item}>{item}</i>}</RotatingItems>;
    };
    const { container, rerender } = render(<Page items={list} listKey="uno" />);
    expect(shown(container)).toBe('ab');
    act(() => { vi.advanceTimersByTime(15_000); });
    expect(shown(container)).toBe('bc');
    expect(page).toHaveBeenCalledTimes(1);
    rerender(<Page items={['x', 'y', 'z']} listKey="due" />);
    expect(shown(container)).toBe('xy');
  });

  it('stay still when they all fit, or when the visitor asked for less motion', () => {
    vi.useFakeTimers();
    const { container } = render(<RotatingItems items={['a', 'b']} listKey="k" size={2}>{(item) => item}</RotatingItems>);
    expect(vi.getTimerCount()).toBe(0);
    expect(shown(container)).toBe('ab');
    vi.spyOn(window, 'matchMedia').mockReturnValue({ matches: true } as MediaQueryList);
    render(<RotatingItems items={list} listKey="k" size={2}>{(item) => item}</RotatingItems>);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('layout is never forced inside the render', () => {
  const reads: string[] = [];
  let measure: () => void = () => {};
  beforeEach(() => {
    reads.length = 0;
    for (const property of ['scrollWidth', 'clientWidth'] as const) {
      vi.spyOn(Element.prototype, property, 'get').mockImplementation(() => { reads.push(property); return 100; });
    }
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback: () => void) { measure = callback; }
      observe() {}
      disconnect() {}
    });
  });

  it.each([
    ['section menu', () => (
      <SubTabNav items={[{ key: 'uno', icon: Home, label: 'Uno' }]} activeKey="uno" onSelect={() => {}} hubKey="guida" hrefFor={() => '/'} />
    )],
    ['trending offers', () => (
      <TrendingSection trendingJobs={[]} popularity={{}} onJobClick={() => {}} heading="Popolari" ariaLabel="Popolari" emptyLabel="Nessuno" />
    )],
  ])('%s: the first measure comes from the observer', (_name, element) => {
    render(element());
    expect(reads).toEqual([]);
    act(() => measure());
    expect(reads).toContain('scrollWidth');
  });
});

describe('floating search button', () => {
  it('checks what covers it once per frame, after the frame', async () => {
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'setTimeout', 'clearTimeout'] });
    const check = vi.spyOn(document, 'querySelectorAll');
    render(<JobSearchFloatingButton />);
    const checks = () => check.mock.calls.length;
    expect(checks()).toBe(0);
    act(() => { vi.advanceTimersByTime(300); });
    const once = checks();
    expect(once).toBeGreaterThan(0);
    expect(screen.getByRole('link')).toBeTruthy();

    for (let i = 0; i < 20; i += 1) document.body.append(document.createElement('p'));
    await act(async () => {}); // the observer hears them
    expect(checks()).toBe(once);
    act(() => { vi.advanceTimersByTime(300); });
    expect(checks()).toBe(once * 2);
  });

  it('observes nothing on the job board, where it never shows', () => {
    window.history.replaceState({}, '', '/cerca-lavoro-ticino/');
    const observe = vi.spyOn(MutationObserver.prototype, 'observe');
    const { container } = render(<JobSearchFloatingButton />);
    expect(observe).not.toHaveBeenCalled();
    expect(container.innerHTML).toBe('');
  });
});

describe('long lists', () => {
  const List = ({ total, listKey }: { total: number; listKey: string }) => <output>{useGrowingList(total, 40, listKey)}</output>;
  const count = () => Number(screen.getByRole('status').textContent);

  const idleCallback = (browser: string) => {
    if (browser !== 'with an idle callback') return;
    vi.stubGlobal('requestIdleCallback', (run: () => void) => window.setTimeout(run, 1));
    vi.stubGlobal('cancelIdleCallback', (handle: number) => window.clearTimeout(handle));
  };
  const advance = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
  const browsers = ['with an idle callback', 'without it (Safari)'];

  it.each(browsers)('are drawn whole, a step per task, when nobody touches the page: %s', (browser) => {
    vi.useFakeTimers();
    idleCallback(browser);
    const { rerender } = render(<List total={100} listKey="tutte" />);
    expect(count()).toBe(40);
    advance(0);
    expect(count()).toBe(80);
    advance(0);
    expect(count()).toBe(100);
    expect(vi.getTimerCount()).toBe(0);
    rerender(<List total={90} listKey="banche" />);
    expect(count()).toBe(40);
  });

  it.each(browsers)('leave a tap alone, then go on: %s', (browser) => {
    vi.useFakeTimers();
    idleCallback(browser);
    render(<List total={200} listKey="tutte" />);
    act(() => { window.dispatchEvent(new Event('pointerdown')); });
    advance(400);
    expect(count()).toBe(40);
    act(() => { window.dispatchEvent(new Event('click')); });
    advance(450);
    expect(count()).toBe(40);
    advance(60);
    expect(count()).toBeGreaterThan(40);
  });

  it('are not starved by a reader who never stops tapping', () => {
    vi.useFakeTimers();
    render(<List total={80} listKey="tutte" />);
    for (let i = 0; i < 11; i += 1) {
      act(() => { window.dispatchEvent(new Event('pointerdown')); });
      advance(200);
    }
    expect(count()).toBe(80);
  });
});

describe('a map far down the page', () => {
  const box = () => render(<WhenNear height="600px"><p>mappa</p></WhenNear>);

  it('waits in a box of its height until it is near', () => {
    let near = () => {};
    vi.stubGlobal('IntersectionObserver', class {
      constructor(callback: (entries: Array<{ isIntersecting: boolean }>) => void) { near = () => callback([{ isIntersecting: true }]); }
      observe() {}
      disconnect() {}
    });
    const { container } = box();
    expect(screen.queryByText('mappa')).toBeNull();
    expect((container.firstChild as HTMLElement).style.height).toBe('600px');
    act(() => near());
    expect(screen.getByText('mappa')).toBeTruthy();
  });

  it('is drawn at once where the browser cannot tell', () => {
    vi.stubGlobal('IntersectionObserver', undefined);
    box();
    expect(screen.getByText('mappa')).toBeTruthy();
  });
});
