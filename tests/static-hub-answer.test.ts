// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHubJobAnswer } from '@/build-plugins/shared/hubJobAnswer';

const ANSWER = renderHubJobAnswer({
  locale: 'it',
  where: 'in Ticino',
  facts: { active: 1320, recent: 194, newest: '2026-12-22' },
  sectors: [{ label: 'Infermieri', count: 40, href: '/cerca-lavoro-ticino/infermieri/' }],
  employers: [],
});

/** Loads the module the way index.tsx does: with the static page in the document. */
async function loadOn(body: string): Promise<() => string> {
  vi.resetModules();
  window.history.replaceState({}, '', '/cerca-lavoro-ticino/');
  document.body.innerHTML = body;
  return (await import('@/services/staticHubAnswer')).staticHubAnswer;
}

describe('staticHubAnswer', () => {
  let staticHubAnswer: () => string;
  beforeEach(async () => {
    staticHubAnswer = await loadOn(`<div id="root"><main class="seo-static-content">${ANSWER}</main></div>`);
  });

  it('keeps the answer when React clears the static page before the first render', () => {
    document.querySelector('main')!.remove();
    expect(staticHubAnswer()).toContain('In Ticino ci sono');
    expect(staticHubAnswer()).toContain('<a href="/cerca-lavoro-ticino/infermieri/">Infermieri</a>');
  });

  it('says nothing on the page reached after it', () => {
    window.history.pushState({}, '', '/cerca-lavoro-zurigo/');
    expect(staticHubAnswer()).toBe('');
  });

  it('says nothing when the visit starts on a page without an answer', async () => {
    const other = await loadOn('<main class="seo-static-content"><p>altro</p></main>');
    expect(other()).toBe('');
  });
});
