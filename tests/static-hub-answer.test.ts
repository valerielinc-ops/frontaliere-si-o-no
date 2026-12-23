// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHubJobAnswer } from '@/build-plugins/shared/hubJobAnswer';

const ANSWER = renderHubJobAnswer({
  locale: 'it',
  where: 'in Ticino',
  facts: { active: 1320, recent: 194 },
  sectors: [{ label: 'Infermieri', count: 40, href: '/cerca-lavoro-ticino/infermieri/' }],
  employers: [],
});

describe('staticHubAnswer', () => {
  let staticHubAnswer: () => string;
  beforeEach(async () => {
    vi.resetModules();
    ({ staticHubAnswer } = await import('@/services/staticHubAnswer'));
    window.history.replaceState({}, '', '/cerca-lavoro-ticino/');
    document.body.innerHTML = `<div id="root"></div><main class="seo-static-content">${ANSWER}</main>`;
  });

  it('keeps the answer after the app has removed the static page', () => {
    const kept = staticHubAnswer();
    expect(kept).toContain('In Ticino ci sono');
    expect(kept).toContain('<a href="/cerca-lavoro-ticino/infermieri/">Infermieri</a>');
    document.querySelector('main')!.remove();
    expect(staticHubAnswer()).toBe(kept);
  });

  it('says nothing on the page reached after it', () => {
    staticHubAnswer();
    window.history.pushState({}, '', '/cerca-lavoro-zurigo/');
    expect(staticHubAnswer()).toBe('');
  });

  it('says nothing when the visit starts elsewhere', () => {
    document.body.innerHTML = '<main class="seo-static-content"><p>altro</p></main>';
    expect(staticHubAnswer()).toBe('');
  });
});
