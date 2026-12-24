import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderArticlePages } from '../build-plugins/ogPagesPlugin';
import ArticleBreadcrumbs from '../components/community/ArticleBreadcrumbs';
import { ARTICLE_BREADCRUMB_STYLE } from '../packages/articles/engine/shared/articleBreadcrumbs';
import {
  cantonSectionLabel,
  cantonSectionLandingPath,
} from '../packages/articles/engine/shared/cantonSectionCopy.mjs';

const LOCALES = ['it', 'en', 'de', 'fr'] as const;

afterEach(cleanup);

/** What a reader and a crawler get from the row: label, texts and links. */
function trail(root: ParentNode) {
  const nav = root.querySelector('nav.ft-article-crumbs')!;
  return {
    label: nav.getAttribute('aria-label'),
    items: Array.from(nav.children).map((el) => [el.tagName, el.textContent, el.getAttribute('href')]),
  };
}

describe.each([
  ['frontaliere', 'stipendio-netto-2026'],
  ['svizzera', 'costo-vita-svizzera-2026'],
] as const)('%s article breadcrumbs', (section, articleId) => {
  it('draws the same row in the static page and in the app, before the title', async () => {
    const distDir = fs.mkdtempSync(path.join(os.tmpdir(), 'article-crumbs-'));
    try {
      const { entries } = await renderArticlePages({ rootDir: process.cwd(), distDir, section, onlyArticleId: articleId });
      for (const locale of LOCALES) {
        const html = fs.readFileSync(path.join(distDir, entries[0].paths[locale]), 'utf-8');
        const page = new DOMParser().parseFromString(html, 'text/html');
        const article = page.querySelector('article.ft-blog-article')!;
        expect(article.firstElementChild?.matches('nav.ft-article-crumbs')).toBe(true);
        expect(html).toContain(`<style>${ARTICLE_BREADCRUMB_STYLE}</style>`);

        const staticTrail = trail(page);
        const title = article.querySelector('nav.ft-article-crumbs [aria-current="page"]')!.textContent!;
        const view = render(
          <ArticleBreadcrumbs section={section} locale={locale} title={title} onSectionClick={() => {}} />,
        );
        expect(trail(view.container)).toEqual(staticTrail);
        view.unmount();
      }
    } finally {
      fs.rmSync(distDir, { recursive: true, force: true });
    }
  }, 300_000);
});

describe('canton article breadcrumbs', () => {
  it.each(LOCALES)('names the canton section and links its %s landing', (locale) => {
    const view = render(
      <ArticleBreadcrumbs section="canton-ti" locale={locale} title="Titolo" onSectionClick={() => {}} />,
    );
    const link = view.container.querySelectorAll('nav a')[1];
    expect(link.textContent).toBe(cantonSectionLabel('canton-ti', locale));
    expect(link.getAttribute('href')).toBe(cantonSectionLandingPath('canton-ti', locale));
  });

  it('goes back to the list in the app and leaves modified clicks to the browser', () => {
    const onSectionClick = vi.fn();
    const view = render(
      <ArticleBreadcrumbs section="canton-ti" locale="it" title="Titolo" onSectionClick={onSectionClick} />,
    );
    const link = view.container.querySelectorAll('nav a')[1];
    fireEvent.click(link, { metaKey: true });
    expect(onSectionClick).not.toHaveBeenCalled();
    expect(fireEvent.click(link)).toBe(false);
    expect(onSectionClick).toHaveBeenCalledTimes(1);
  });
});
