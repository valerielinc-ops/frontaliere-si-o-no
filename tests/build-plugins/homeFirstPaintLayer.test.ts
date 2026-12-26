// @vitest-environment jsdom
/**
 * Home CLS: before index.css swaps in only the inline styles of index.html
 * apply. The unstyled discovery links formed one unbreakable ~500px line, so
 * mobile Chrome widened the layout viewport and reflowed the fixed shell when
 * the sheet arrived. The `ft-first-paint` layer covers that first frame.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { patchHistoricalEventsArchiveLink } from '@/build-plugins/eventsSeoPagesPlugin';
import { minifyRootCriticalIndexCss } from '@/build-plugins/minifyCriticalIndexCss';
import {
  applyHomeExpiredArchiveLink,
  applyHomeNewJobsBlock,
  renderHomeExpiredArchiveLink,
  renderHomeNewJobsBlock,
} from '@/build-plugins/shared/homeNewJobs';
import { minifyHtml } from '@/build-plugins/shared/htmlMinify';
import { injectHomepageSeoContent, renderLocaleRootShell } from '@/build-plugins/staticPagesPlugin';

const template = fs.readFileSync(path.resolve(__dirname, '../../index.html'), 'utf8');
const blocks = template.match(/<style>\s*@layer ft-first-paint\s*\{[\s\S]*?<\/style>/g) ?? [];
const block = blocks[0] ?? '';

describe('homepage first-paint layer', () => {
  it('sits in the head, ahead of every stylesheet, so it ranks below index.css', () => {
    expect(blocks).toHaveLength(1);
    const head = template.slice(0, template.indexOf('</head>'));
    expect(head).toContain(block);
    const before = head.slice(0, head.indexOf(block)).replace(/<!--[\s\S]*?-->/g, '');
    expect(before).not.toMatch(/<link[^>]+rel="stylesheet"/);
  });

  it('survives the CSS minifier (clean-css breaks @layer) and the HTML minifier', async () => {
    expect(block).not.toBe('');
    const built = await minifyRootCriticalIndexCss(template);
    expect(built).toContain(block);
    // A literal style tag in a comment would be masked up to the next closing
    // tag, then dropped with the comment, taking this block with it.
    expect(minifyHtml(built)).toContain(block);
  });

  it('leaves the static main element as the first main tag of the built page', async () => {
    // Link plugins inject after the first match, comments included.
    const built = await minifyRootCriticalIndexCss(template);
    expect(built.match(/<main\b[^>]*>/)?.[0]).toBe('<main id="main-content">');
  });

  it('anticipates preflight', () => {
    expect(block).toMatch(/\*, ::before, ::after \{ box-sizing: border-box; margin: 0; padding: 0; \}/);
    expect(block).toMatch(/html \{ line-height: 1\.5; \}/);
    expect(block).toMatch(/h1, h2 \{ font-size: inherit; font-weight: inherit; \}/);
  });

  it.each(['it', 'en', 'de', 'fr'] as const)('%s homepage: every generated nav link can wrap', (locale) => {
    const selector = block.match(/\n\s*([^\n{]+?)\s*\{ display: inline-block; \}/)?.[1] ?? '';
    const shell = locale === 'it' ? template : renderLocaleRootShell(template, locale);
    const jobs = [{ title: 'T', company: 'C', location: 'L', href: '/cerca-lavoro-ticino/t/' }];
    let html = injectHomepageSeoContent(shell, locale);
    html = applyHomeNewJobsBlock(html, renderHomeNewJobsBlock({ locale, jobs })).html;
    html = applyHomeExpiredArchiveLink(html, renderHomeExpiredArchiveLink(locale)).html;

    const doc = new DOMParser().parseFromString(html, 'text/html');
    const links = [...doc.querySelectorAll('nav a')].filter((a) => !a.closest('#loading-shell, #root'));
    expect(doc.querySelectorAll('.hp-new-jobs-links a').length).toBeGreaterThan(0);
    expect(links.length).toBeGreaterThan(10);
    expect(links.filter((a) => !a.matches(selector)).map((a) => a.outerHTML)).toEqual([]);
  });

  it('mirrors the box of the events archive section injected into <main>', () => {
    const distDir = fs.mkdtempSync(path.join(os.tmpdir(), 'home-first-paint-'));
    try {
      fs.writeFileSync(path.join(distDir, 'index.html'), '<main id="main-content"></main>');
      patchHistoricalEventsArchiveLink(distDir, 'index.html', 'it', '/eventi/ticino/archivio/');
      const doc = new DOMParser().parseFromString(fs.readFileSync(path.join(distDir, 'index.html'), 'utf8'), 'text/html');
      const section = doc.querySelector('#main-content > [data-events-history-archive-link]');
      // 32px, 20px and 1px below are these three utilities.
      expect([...(section?.classList ?? [])]).toEqual(expect.arrayContaining(['my-8', 'p-5', 'border']));
      expect(block).toContain(
        '#main-content > [data-events-history-archive-link] { margin-block: 32px; padding: 20px; border: 1px solid transparent; }',
      );
    } finally {
      fs.rmSync(distDir, { recursive: true, force: true });
    }
  });
});
