import { describe, expect, it, vi } from 'vitest';
import { JOB_ACTIVE_IDS_URL } from '../functions/src/assistedApplicationAiJob.js';
import {
  checkPostingLiveness, classifyLiveness, isHardClosed, livenessPageFromHtml, postingSaysClosed, withoutHiddenViews,
} from '../functions/src/assistedApplicationLiveness.js';

// Phenom People's career sites (read 2026-12-17): the closure card of an expired posting is in EVERY posting page,
// hidden by a CSS class, next to the page's own state in `phApp.ddo.jobDetail`. The structure of the real pages
// with an invented employer and posting; the removed postings answer 410.
const URL_OF_POSTING = 'https://careers.example-employer.test/global/en/job/EXAMPLEJR0001/synthetic-analyst';
const CARD = "We're sorry… the job you are trying to apply for has been filled.";
const padding = (word: string) => `${word} `.repeat(160).trim();

const ddo = (state: 'exists' | 'absent' | 'none') => {
  if (state === 'none') return '<script>phApp.ddo = {"siteConfig":{"status":"success"}};</script>';
  const detail = state === 'exists'
    ? '"jobDetail":{"status":200,"hits":1,"totalHits":1,"data":{"job":{"title":"Synthetic Analyst"}}}'
    : '"jobDetail":{"status":404,"hits":0,"totalHits":0,"data":{}}';
  return `<script>phApp.ddo = {${detail}};</script>`;
};

// Shape one: a div with the page state, hidden by a class.
const classHiddenView = `<div ph-page-state="expired" class="phw-d-none job-expired-view phw-text-c" data-ph-id="x1">
<div class="phw-card-block"><h2 data-component="card-title">${CARD}</h2>
<div data-component="card-description">Maybe you would like to consider the categories below.</div></div></div>`;

// Shape two: a static widget `job-expire-view` with the card in a ppc-content.
const widgetView = `<section class="ph-widget phw-widget" view="ab12cd-job-expire-view" original-view="job-expire-view" data-static-widget-id="job-expire-view-default">
<div ph-page-state="expired" class="hide job-expired-view"><figure><img src="/expire.png" alt=""></figure>
<h2><ppc-content key="job-expire-view-1" data-ph-at-id="job-completion-info">${CARD}</ppc-content></h2></div></section>`;

const phenomPage = (state: 'exists' | 'absent' | 'none', view: string, extra = '') => `<!doctype html><html lang="en"><head><title>Synthetic Analyst</title>${ddo(state)}</head><body>
<header><a href="/search">Search jobs</a></header>
<main><div ph-page-state="exists"><h1>Synthetic Analyst</h1><p>${padding('Responsibilities')}</p>
<a href="/apply" class="btn">Apply now</a></div>${view}${extra}</main></body></html>`;

const read = (html: string, status = 200) => classifyLiveness({
  status, requestedUrl: URL_OF_POSTING, finalUrl: URL_OF_POSTING, ...livenessPageFromHtml(html),
});

describe('Phenom: the hidden closure card does not close an open posting', () => {
  it.each([
    ['class-hidden view (page state says the posting exists)', phenomPage('exists', classHiddenView)],
    ['static widget view (page state says the posting exists)', phenomPage('exists', widgetView)],
    ['class-hidden view, page without a state', phenomPage('none', classHiddenView)],
  ])('%s is not read as closed', (_name, html) => {
    const page = read(html);
    expect(page.code).not.toBe('expired_body');
    expect(isHardClosed(page)).toBe(false);
    expect(postingSaysClosed({ page })).toBe(false);
  });

  it('keeps the posting\'s apply control as the sign it is open', () => {
    expect(read(phenomPage('exists', classHiddenView))).toMatchObject({ result: 'active', code: 'apply_control_visible' });
  });

  it('closes when the page\'s own state says the posting is not there and the card is in the page', () => {
    for (const view of [classHiddenView, widgetView]) {
      const page = read(phenomPage('absent', view));
      expect(page).toMatchObject({ result: 'expired', code: 'expired_body' });
      expect(isHardClosed(page)).toBe(true);
    }
  });

  it('closes on a card shown in the open view itself, whatever the state says', () => {
    const page = read(phenomPage('exists', '', `<div class="notice"><h2>${CARD}</h2></div>`));
    expect(page).toMatchObject({ result: 'expired', code: 'expired_body' });
  });

  it('a removed posting stays closed by its HTTP answer', () => {
    const page = classifyLiveness({ status: 410, requestedUrl: URL_OF_POSTING, finalUrl: URL_OF_POSTING, bodyText: '' });
    expect(page).toMatchObject({ result: 'expired', code: 'http_gone' });
    expect(isHardClosed(page)).toBe(true);
  });

  it('reads the order\'s page through the gate: open for an open posting', async () => {
    const fetchImpl = vi.fn(async (url: string) => {
      if (url === JOB_ACTIVE_IDS_URL) return new Response(JSON.stringify({ schemaVersion: 1, generatedAt: new Date().toISOString(), total: 1, ids: ['syn-1'] }), { status: 200 });
      return new Response(phenomPage('exists', widgetView), { status: 200, headers: { 'content-type': 'text/html;charset=UTF-8' } });
    });
    const liveness = await checkPostingLiveness({
      order: { jobId: 'syn-1', jobUrl: URL_OF_POSTING }, posting: { postingUrl: URL_OF_POSTING }, fetchImpl, resolve: async () => [{ address: '93.184.216.34', family: 4 }],
    });
    expect(liveness.closed).toBe(false);
    expect(postingSaysClosed(liveness)).toBe(false);
  });
});

describe('a visible closure card on any site', () => {
  it('still closes, as before', () => {
    const html = `<html><body><main><h1>Synthetic Role</h1><p>${CARD}</p></main></body></html>`;
    const page = read(html);
    expect(page).toMatchObject({ result: 'expired', code: 'expired_body' });
    expect(isHardClosed(page)).toBe(true);
  });

  it('is not hidden by a class name alone (a script may be what shows it)', () => {
    const html = `<html><body><main><h1>Synthetic Role</h1><div class="hidden"><p>${CARD}</p></div></main></body></html>`;
    expect(read(html)).toMatchObject({ result: 'expired', code: 'expired_body' });
  });
});

describe('withoutHiddenViews', () => {
  it('drops the hidden attribute and inline display:none, and only those', () => {
    const html = `<div hidden><p>gone one</p></div><div style="color:red; display: none"><p>gone two</p></div>
<input type="hidden" value="kept three"><div class="a hidden"><p>kept four</p></div><p>kept five</p>`;
    const text = livenessPageFromHtml(html).bodyText;
    expect(text).not.toMatch(/gone/);
    expect(text).toMatch(/kept four/);
    expect(text).toMatch(/kept five/);
  });

  it('removes a view with nested elements of its own tag up to the matching close', () => {
    const html = '<div class="x"><div ph-page-state="expired" class="hide"><div><div>inner</div></div>card</div><p>after</p></div>';
    expect(livenessPageFromHtml(html).bodyText).toBe('after');
  });

  it('leaves the page as it is when the hidden element never closes', () => {
    const html = '<div hidden><p>never closed';
    expect(withoutHiddenViews(html)).toBe(html);
  });

  it('does not read markup inside scripts', () => {
    const html = '<script>var t = "<div hidden>";</script><p>kept</p><div hidden>gone</div>';
    expect(livenessPageFromHtml(html).bodyText).toBe('kept');
  });

  it('takes the apply controls from the visible page only', () => {
    const html = '<a href="/a">Apply now</a><div hidden><a href="/b">Apply here</a></div>';
    expect(livenessPageFromHtml(html).applyControls).toEqual(['Apply now']);
  });
});
