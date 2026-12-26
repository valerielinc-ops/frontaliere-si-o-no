// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

const load = () => import('@/components/shared/siteSearchBus');

describe('request to open the site search before it is ready', () => {
  beforeEach(() => {
    vi.resetModules();
    window.history.replaceState(null, '', '/pagina-che-non-esiste/');
  });

  it('opens the search once it subscribes on the same page', async () => {
    const { openSiteSearch, onOpenSiteSearch } = await load();
    openSiteSearch();
    const open = vi.fn();
    onOpenSiteSearch(open)();
    expect(open).toHaveBeenCalledOnce();
  });

  it('is dropped when the person has moved to another page', async () => {
    const { openSiteSearch, onOpenSiteSearch } = await load();
    openSiteSearch();
    window.history.pushState(null, '', '/chi-siamo/');
    const open = vi.fn();
    onOpenSiteSearch(open)();
    window.history.pushState(null, '', '/pagina-che-non-esiste/');
    onOpenSiteSearch(open)();
    expect(open).not.toHaveBeenCalled();
  });
});
