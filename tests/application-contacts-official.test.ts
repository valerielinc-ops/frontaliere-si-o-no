import { describe, expect, it, vi } from 'vitest';
import { researchContacts } from '../functions/src/applicationContactsResearch.js';
import { officialPageReader, publicContactEvidence } from '../scripts/assisted-application/lib/contacts.mjs';

const companyName = 'Alpenblick Hotels';
const employerDomain = 'alpenblickhotels.example';
const home = `https://${employerDomain}/`;
const order = { companyName, jobTitle: 'Reception agent', location: 'Lugano' };
const page = (html: string, finalUrl = home) => publicContactEvidence({
  html: `<title>Alpenblick Hotels | Team</title><main>${html}</main>`, finalUrl,
});
const card = (name: string, role: string, location: string) =>
  `<article><h2>${name}</h2><p>${role}</p><p>${location}</p></article>`;
const run = (readOfficialPage: (url: string) => Promise<unknown>, search = vi.fn(async () => [])) =>
  researchContacts({ order, employerDomain, dryRun: true, readPage: async () => null, readOfficialPage, search });

describe('official employer pages', () => {
  it('keeps the local department head and skips other cards', async () => {
    const search = vi.fn(async () => []);
    const reader = vi.fn(async (url: string) => url === home ? page('<a href="/team/">Team</a>') : page(
      card('Adele Nevafinta', 'HR Manager', 'Bellinzona')
      + card('Nerio Roccasogno', 'Sales Manager', 'Lugano')
      + card('HR Manager', 'Livia Selvanube', 'Lugano')
      + card('Bice Albasogno', 'Head of Reception', 'Lugano'), url));
    expect(await run(reader, search)).toMatchObject({ found: 1, officialPage: 1, posting: 0, hr: 0 });
    expect(reader.mock.calls.map(([url]) => url)).toEqual([home, `${home}team/`]);
    expect(search).not.toHaveBeenCalled();
  });

  it('rejects off-domain results and caps employer reads', async () => {
    const reader = vi.fn(async (url: string) => url === home
      ? page(['team', 'jobs', 'contact', 'direction'].map((path) => `<a href="/${path}/">${path}</a>`).join(''))
      : page(card('Bice Albasogno', 'Head of Reception', 'Lugano'), 'https://other.example/'));
    expect(await run(reader)).toMatchObject({ found: 0 });
    expect(reader).toHaveBeenCalledTimes(3);
  });

  it('stops employer reads on rate limit', async () => {
    const reader = vi.fn(async (url: string) => {
      if (url === home) return page('<a href="/team/">Team</a><a href="/jobs/">Jobs</a>');
      throw Object.assign(new Error('rate limited'), { status: 429 });
    });
    expect(await run(reader)).toMatchObject({ found: 0 });
    expect(reader).toHaveBeenCalledTimes(2);
  });

  it('checks robots before opening a page', async () => {
    const beforeNetwork = vi.fn();
    const fetchPage = async (url: string, options: { beforeRequest?: (url: URL) => Promise<boolean> }) => {
      if (url.endsWith('/robots.txt')) return { html: 'User-agent: *\nDisallow: /', finalUrl: url };
      if (!await options.beforeRequest?.(new URL(url))) throw new Error('denied');
      beforeNetwork();
      return { html: '', finalUrl: url };
    };
    const reader = officialPageReader(employerDomain, { fetchPage, wait: async () => {} });
    expect(await reader(home)).toBeNull();
    expect(beforeNetwork).not.toHaveBeenCalled();
  });
});

it('accepts repeated cards whose roles only differ in case and spaces', async () => {
  const reader = async () => page(
    card('Bice Albasogno', 'Head of Reception', 'Lugano')
    + card('Bice Albasogno', 'HEAD OF  RECEPTION', 'Lugano'));
  expect(await run(reader)).toMatchObject({ found: 1 });
});

it('keeps old page-level publication dates disqualifying even alongside staff cards', async () => {
  const reader = async () => page('<meta itemprop="datePublished" content="1990-01-01">'
    + card('Bice Albasogno', 'Head of Reception', 'Lugano'));
  expect(await run(reader)).toMatchObject({ found: 0 });
});

it('allows a robots redirect to a sibling host and rejects a different registrable domain', async () => {
  for (const [host, expected] of [[`www.${employerDomain}`, true], ['other.example', false]] as const) {
    const fetchPage = async (url: string, options: {
      maxRedirects?: number, beforeRequest?: (url: URL) => boolean | Promise<boolean>,
    }) => {
      if (url.endsWith('/robots.txt')) {
        const redirect = new URL(`https://${host}/robots.txt`);
        if (options.maxRedirects === 0 || !await options.beforeRequest?.(redirect)) throw new Error('redirect denied');
        return { html: 'User-agent: *\nAllow: /', finalUrl: redirect.href };
      }
      if (!await options.beforeRequest?.(new URL(url))) throw new Error('denied');
      return { html: '<p>Team page</p>', finalUrl: url };
    };
    const reader = officialPageReader(employerDomain, { fetchPage, wait: async () => {} });
    expect(Boolean(await reader(home))).toBe(expected);
  }
});

it('requires a read page and candidate extraction before counting an absence of names', async () => {
  const extracted = page('<p>Find our team here.</p>');
  expect(await run(async () => extracted)).toMatchObject({
    finalOutcome: { status: 'no_names_in_candidate_block', source: 'official_page' },
  });
  const { contactUnits, ...uninspected } = extracted;
  expect(await run(async () => uninspected)).toMatchObject({
    finalOutcome: { status: 'unknown', source: 'official_page' },
  });
});
