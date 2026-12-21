import { beforeEach, describe, expect, it, vi } from 'vitest';

const { politeFetch, openOvertureIndex } = vi.hoisted(() => ({
  politeFetch: vi.fn(),
  openOvertureIndex: vi.fn(),
}));
vi.mock('../scripts/lib/prospector/sources/overture-index.mjs', () => ({ openOvertureIndex }));

vi.mock('../scripts/lib/prospector/polite-fetch.mjs', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../scripts/lib/prospector/polite-fetch.mjs')>()),
  politeFetch,
}));

import {
  domainGuesses,
  embeddedDomains,
  nameTokens,
  resolveDomain,
  verifyOwnership,
  withOvertureObservation,
} from '../scripts/lib/prospector/domain-resolve.mjs';

const everyHostExists = async () => [{ address: '203.0.113.10', family: 4 }];
const dnsMissing = () => Object.assign(new Error('not found'), { code: 'ENOTFOUND' });

/** Only these hosts exist on the fake network. */
const onlyHosts = (...hosts: string[]) => async (host: string) => {
  if (hosts.includes(host)) return [{ address: '203.0.113.10', family: 4 }];
  throw dnsMissing();
};

const page = (url: string, text: string) => ({
  ok: true,
  status: 200,
  url,
  body: `<html><head><title>${text}</title></head><body>${`${text}. `.repeat(30)}</body></html>`,
});

describe('Prospector domain resolution outcomes', () => {
  beforeEach(() => politeFetch.mockReset());

  it('distinguishes transient network failures from a complete unsuccessful guess set', async () => {
    let calls = 0;
    politeFetch.mockImplementation(async () => {
      calls++;
      return calls === 1
        ? { ok: false, status: 503, body: '' }
        : { ok: false, status: 404, body: '' };
    });

    await expect(resolveDomain({ name: 'Alpha Swiss Consulting' }, { lookupImpl: everyHostExists as never })).resolves.toMatchObject({
      domain: null,
      retryable: true,
      failureStatuses: expect.arrayContaining([503, 404]),
    });

    politeFetch.mockResolvedValue({ ok: false, status: 404, body: '' });
    await expect(resolveDomain({ name: 'Alpha Swiss Consulting' }, { lookupImpl: everyHostExists as never })).resolves.toMatchObject({
      domain: null,
      retryable: false,
      failureStatuses: expect.arrayContaining([404]),
    });
  });

  it('keeps failure metadata when an early guess has partial ownership evidence', async () => {
    let calls = 0;
    politeFetch.mockImplementation(async (url: string) => {
      calls++;
      return calls === 1
        ? {
          ok: true,
          status: 200,
          url: String(url),
          body: `<title>Careers</title><body>${'Alpha Swiss AG offers employment and services at 8001 Zürich, Switzerland. '.repeat(8)}</body>`,
        }
        : { ok: false, status: 503, body: '' };
    });

    await expect(resolveDomain({ name: 'Alpha Swiss AG', zip: '8001' }, { lookupImpl: everyHostExists as never })).resolves.toMatchObject({
      domain: expect.any(String),
      retryable: true,
      failureStatuses: expect.arrayContaining([503]),
    });
  });
});

describe('Prospector domain guesses', () => {
  it('reads the domain a legal name spells out', () => {
    expect(nameTokens('Iride.ch SA')).toEqual(['iride']);
    expect(domainGuesses('Iride.ch SA')[0]).toBe('iride.ch');
    expect(domainGuesses('Iride.ch SA')).not.toContain('iridech.ch');
    expect(embeddedDomains('BM Emplois Bonvin-Messerli SA (bm-emplois.ch)')).toEqual(['bm-emplois.ch']);
    expect(embeddedDomains('GETEC PARK.SWISS AG')).toEqual(['park.swiss']);
    expect(embeddedDomains('www.jugendhilfe-fokus.de')).toEqual(['jugendhilfe-fokus.de']);
  });

  it('does not take an abbreviation or a job board for a domain', () => {
    expect(embeddedDomains('St.Gallen Immobilien AG')).toEqual([]);
    expect(embeddedDomains('info@rossi.ch Sagl')).toEqual([]);
    expect(embeddedDomains('jobs.ch AG')).toEqual([]);
    expect(domainGuesses('jobs.ch AG')).not.toContain('jobs.ch');
  });

  it('spells an ampersand both ways', () => {
    const guesses = domainGuesses('Work & Work SA');
    expect(guesses).toEqual(expect.arrayContaining([
      'workwork.ch', 'work-work.ch', 'workandwork.ch', 'work-and-work.ch', 'workework.ch', 'work-e-work.ch',
    ]));
    expect(domainGuesses('Pane e Pomodoro')).toEqual(expect.arrayContaining(['pane-e-pomodoro.ch', 'panepomodoro.ch']));
  });

  it('keeps an article when it opens the name and never a preposition', () => {
    const guesses = domainGuesses('Fondazione La Motta, Istituto Socioterapeutico La Motta');
    expect(guesses).toEqual(expect.arrayContaining(['la-motta.ch', 'lamotta.ch', 'motta.ch']));
    expect(domainGuesses('Flexsis SA, succursale di Locarno')).not.toContain('di-locarno.ch');
  });

  it('builds n-grams of the trading name before the branch suffix', () => {
    expect(domainGuesses('Flexsis SA, succursale di Locarno')[0]).toBe('flexsis.ch');
    expect(domainGuesses('STUDIO RESPINI ARCHITETTI SAGL')).toEqual(expect.arrayContaining([
      'studiorespini.ch', 'respini-architetti.ch',
    ]));
    expect(domainGuesses('STUDIO RESPINI ARCHITETTI SAGL')).not.toContain('respini.ch');
  });

  it('offers every .ch guess before any .com guess', () => {
    const guesses = domainGuesses('Ristorante Ciani Lugano');
    expect(guesses.findLastIndex((domain) => domain.endsWith('.ch')))
      .toBeLessThan(guesses.findIndex((domain) => domain.endsWith('.com')));
  });
});

describe('Prospector domain verification', () => {
  beforeEach(() => { politeFetch.mockReset(); });

  it('spends no request on a domain DNS does not know', async () => {
    politeFetch.mockResolvedValue({ ok: false, status: 404, body: '' });
    const result = await resolveDomain({ name: 'Nulla Esiste SA' }, { lookupImpl: onlyHosts() as never });
    expect(politeFetch).not.toHaveBeenCalled();
    expect(result).toMatchObject({ domain: null, tried: 0, retryable: false });
    expect(result.dnsAbsent).toBeGreaterThan(0);
  });

  it('keeps the probe budget for domains that exist, whatever their rank', async () => {
    const real = 'respini-architetti.ch';
    politeFetch.mockImplementation(async (url: string) => (String(url).includes(real)
      ? page(String(url), 'Respini Architetti, 6900 Lugano, Svizzera')
      : { ok: false, status: 404, body: '' }));
    const result = await resolveDomain(
      { name: 'STUDIO RESPINI ARCHITETTI SAGL', city: 'Lugano', zip: '6900' },
      { lookupImpl: onlyHosts(real) as never },
    );
    expect(result.domain).toBe(real);
    expect(result.tried).toBe(1);
  });

  it('reads a resolver failure as unknown, not as a missing domain', async () => {
    const lookupImpl = async () => { throw Object.assign(new Error('timeout'), { code: 'EAI_AGAIN' }); };
    const result = await resolveDomain({ name: 'Rete Giu SA' }, { lookupImpl: lookupImpl as never });
    expect(politeFetch).not.toHaveBeenCalled();
    expect(result).toMatchObject({ domain: null, retryable: true });
  });

  it('allows the apex to redirect to www, and only to www', async () => {
    politeFetch.mockImplementation(async (url: string, opts: { urlPolicy: (raw: string) => Promise<string> }) => {
      await opts.urlPolicy('https://www.cianilugano.ch/');
      await expect(opts.urlPolicy('https://altrosito.ch/')).rejects.toThrow(/origin not allowed/);
      return page('https://www.cianilugano.ch/', 'Ristorante Ciani Lugano, 6900 Lugano, Svizzera');
    });
    const result = await resolveDomain(
      { name: 'Ristorante Ciani Lugano', city: 'Lugano', zip: '6900' },
      { lookupImpl: onlyHosts('cianilugano.ch') as never },
    );
    expect(result.domain).toBe('cianilugano.ch');
    expect(result.tried).toBe(1);
    expect(result.score).toBeGreaterThanOrEqual(3);
  });

  it('reaches a site that only answers on www', async () => {
    politeFetch.mockImplementation(async (url: string) => page(String(url), 'BAUgest SA, 6705 Cresciano, Svizzera'));
    const result = await resolveDomain(
      { name: 'BAUgest SA', city: 'Cresciano', zip: '6705' },
      { lookupImpl: onlyHosts('www.baugest.ch') as never },
    );
    expect(politeFetch).toHaveBeenCalledWith('https://www.baugest.ch/', expect.anything());
    expect(result.domain).toBe('baugest.ch');
  });

  it('keeps a transient www failure behind a stub on the apex', async () => {
    politeFetch.mockImplementation(async (url: string) => (String(url).startsWith('https://www.')
      ? { ok: false, status: 503, body: '' }
      : { ok: true, status: 200, url: String(url), body: 'short' }));
    const result = await resolveDomain(
      { name: 'BAUgest SA', city: 'Cresciano', zip: '6705' },
      { lookupImpl: onlyHosts('baugest.ch', 'www.baugest.ch') as never },
    );
    expect(result).toMatchObject({ domain: null, retryable: true, failureStatuses: [503] });
  });

  it('tries www when the apex fails and forgets the apex failure if www answers', async () => {
    politeFetch.mockImplementation(async (url: string) => (String(url).startsWith('https://www.')
      ? page(String(url), 'Altra azienda qualunque, Italia')
      : { ok: false, status: 503, body: '' }));
    const result = await resolveDomain(
      { name: 'BAUgest SA', city: 'Cresciano', zip: '6705' },
      { lookupImpl: onlyHosts('baugest.ch', 'www.baugest.ch') as never },
    );
    expect(result).toMatchObject({ domain: null, retryable: false });
  });

  it.each([
    ['a guessed domain', { name: 'Ristorante Ciani Lugano', city: 'Lugano', zip: '6900' }],
    ['a hinted domain', { name: 'Ristorante Ciani Lugano', city: 'Lugano', zip: '6900', domainHints: ['cianilugano.ch'] }],
  ])('reads www when the apex of %s answers with a stub', async (_, employer) => {
    politeFetch.mockImplementation(async (url: string) => (String(url).startsWith('https://www.')
      ? page(String(url), 'Ristorante Ciani Lugano, 6900 Lugano, Svizzera')
      : { ok: true, status: 200, url: String(url), body: 'x'.repeat(399) }));
    const result = await resolveDomain(employer, {
      lookupImpl: onlyHosts('cianilugano.ch', 'www.cianilugano.ch') as never,
    });
    expect(result.domain).toBe('cianilugano.ch');
  });

  it('still refuses a page that names the employer without a second signal', async () => {
    politeFetch.mockImplementation(async (url: string) => page(String(url), 'Iride, il blog dei colori'));
    const result = await resolveDomain(
      { name: 'Iride Trasporti SA', city: 'Lugano', zip: '6900' },
      { lookupImpl: onlyHosts('iride.ch', 'iridetrasporti.ch') as never },
    );
    expect(result.domain).toBeNull();
  });

  it('accepts a domain the name spells out once the page names the employer', async () => {
    politeFetch.mockImplementation(async (url: string) => page(String(url), 'Iride, soluzioni digitali'));
    const result = await resolveDomain({ name: 'Iride.ch SA' }, { lookupImpl: onlyHosts() as never });
    expect(result.domain).toBe('iride.ch');
    expect(result.evidence).toContain('name-domain');
  });

  it('refuses a namesake that matches part of the name and no place', async () => {
    politeFetch.mockImplementation(async (url: string) => page(String(url), 'The International School, a Swiss education group'));
    const result = await resolveDomain(
      { name: 'GIS The International School of Lugano SA', city: 'Pazzallo', zip: '6912' },
      { lookupImpl: onlyHosts('international-school.ch') as never },
    );
    expect(result.domain).toBeNull();
  });

  it('refuses a domain that drops a word of the name when the page gives no place', async () => {
    politeFetch.mockImplementation(async (url: string) => page(String(url), 'TEAM Home, Marketing AG, Svizzera'));
    const result = await resolveDomain(
      { name: 'das team ag', city: 'Zürich', zip: '8001' },
      { lookupImpl: onlyHosts('team.ch') as never },
    );
    expect(result.domain).toBeNull();
  });

  it('accepts a one-word company on its own domain without a place', async () => {
    politeFetch.mockImplementation(async (url: string) => page(String(url), 'Orienta consulenza, Svizzera'));
    const result = await resolveDomain(
      { name: 'Orienta SA', city: 'Manno', zip: '6928' },
      { lookupImpl: onlyHosts('orienta.ch') as never },
    );
    expect(result.domain).toBe('orienta.ch');
  });

  it('does not read a short token inside a longer word', () => {
    const text = 'Il nostro servizio di consulenza in Svizzera e il nostro dazio doganale. '.repeat(5);
    expect(verifyOwnership(`<html><title>Servizio</title><body>${text}</body></html>`, { name: 'Zio Berse' }).evidence)
      .not.toContain('tokens:1/2');
  });

  it('no longer counts the TLD of an embedded domain as a name token', () => {
    const text = 'Una pagina qualunque che parla di tutt altro e contiene molte parole in Svizzera. '.repeat(5);
    expect(verifyOwnership(`<html><body>${text}</body></html>`, { name: 'Iride.ch SA' }).evidence)
      .not.toContain('tokens:1/2');
  });
});

describe('TRACE Overture prepared index observation', () => {
  const employer = { name: 'Impianti Esempio SA', city: 'Lugano', zip: '6900', country: 'CH', category: 'manufacturer' };
  const domain = 'directory-esempio.invalid';

  beforeEach(() => {
    politeFetch.mockReset();
    openOvertureIndex.mockReset();
  });

  it('does not open an absent path and continues on a corrupt index', async () => {
    const run = vi.fn(async () => 42);
    await expect(withOvertureObservation(undefined, run)).resolves.toEqual({ result: 42, metrics: null });
    expect(openOvertureIndex).not.toHaveBeenCalled();
    openOvertureIndex.mockImplementationOnce(() => { throw new Error('corrupt SQLite'); });
    await expect(withOvertureObservation('corrotto.sqlite', run)).resolves.toMatchObject({
      result: 42, metrics: { state: 'index_unavailable', proposed: 0, confirmed: 0 },
    });
    expect(run.mock.calls).toEqual([[undefined], [undefined]]);
  });

  it('counts one exact proposal before Places without attributing the POI domain', async () => {
    const order: string[] = [];
    const findByIdentity = vi.fn(() => {
      order.push('overture');
      return [{ domain }];
    });
    const close = vi.fn();
    openOvertureIndex.mockReturnValue({ source: { generation: '101' }, findByIdentity, close });
    const outcome = await withOvertureObservation('ready.sqlite', async observeOverture => resolveDomain(employer, {
      observeOverture,
      lookupImpl: onlyHosts() as never,
      googlePlaces: {
        apiKey: 'synthetic-key',
        budget: { reserve: () => true },
        fetchJson: async () => { order.push('places'); return { places: [] }; },
      },
    }));
    expect(order).toEqual(['overture', 'places']);
    expect(outcome).toMatchObject({
      result: { domain: null, googlePlaces: { outcome: 'no_place' } },
      metrics: { generation: '101', state: 'ready', proposed: 1, confirmed: 0 },
    });
    expect(JSON.stringify(outcome)).not.toContain(domain);
    expect(openOvertureIndex).toHaveBeenCalledExactlyOnceWith('ready.sqlite');
    expect(findByIdentity).toHaveBeenCalledExactlyOnceWith({
      name: employer.name, locality: 'Lugano', postcode: '6900', country: 'CH', category: 'manufacturer',
    });
    expect(politeFetch).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('keeps the preceding verified free source and closes when the batch throws', async () => {
    const findByIdentity = vi.fn();
    const close = vi.fn();
    openOvertureIndex.mockReturnValue({ source: { generation: '101' }, findByIdentity, close });
    const free = 'impiantiesempio.ch';
    politeFetch.mockResolvedValue(page(`https://${free}/`, 'Impianti Esempio SA · 6900 Lugano · Svizzera'));
    await expect(withOvertureObservation('ready.sqlite', async observeOverture => {
      await expect(resolveDomain({ ...employer, domainHints: [free] }, {
        observeOverture, lookupImpl: onlyHosts(free) as never,
      })).resolves.toMatchObject({ domain: free });
      throw new Error('synthetic batch failure');
    })).rejects.toThrow('synthetic batch failure');
    expect(findByIdentity).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('refuses incomplete identity, wrong postcode, ambiguous or saturated matches and incompatible domains', async () => {
    const findByIdentity = vi.fn()
      .mockReturnValueOnce([])
      .mockReturnValueOnce([{ domain }, { domain }])
      .mockReturnValueOnce(Array.from({ length: 21 }, () => ({ domain })))
      .mockReturnValueOnce([{ domain: 'https://directory-esempio.invalid/another-seat/' }])
      .mockReturnValueOnce([{ domain: 'randstad.ch' }])
      .mockImplementationOnce(() => { throw new Error('synthetic corrupt table read'); });
    const close = vi.fn();
    openOvertureIndex.mockReturnValue({ source: { generation: '101' }, findByIdentity, close });
    const outcome = await withOvertureObservation('ready.sqlite', async observe => {
      observe?.({ ...employer, country: undefined });
      observe?.({ ...employer, zip: 'invalid' });
      observe?.({ ...employer, zip: '6500' }); // Registered seat differs from the POI.
      for (let i = 0; i < 5; i++) observe?.(employer);
    });
    expect(outcome.metrics).toMatchObject({
      missing_identity: 2, no_match: 1, ambiguous: 1, saturated: 1, incompatible_domain: 2, query_error: 1,
      proposed: 0, confirmed: 0,
    });
    expect(findByIdentity).toHaveBeenCalledTimes(6);
    expect(findByIdentity).toHaveBeenNthCalledWith(1, expect.objectContaining({ postcode: '6500' }));
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('counts cardinality without category and never reads a candidate domain', async () => {
    const unseen = { get domain() { throw new Error('domain must remain unread'); } };
    const findByIdentity = vi.fn()
      .mockReturnValueOnce([])
      .mockReturnValueOnce([unseen])
      .mockReturnValueOnce([unseen, unseen])
      .mockReturnValueOnce(Array.from({ length: 21 }, () => unseen))
      .mockImplementationOnce(() => { throw new Error('synthetic unavailable row'); });
    const close = vi.fn();
    openOvertureIndex.mockReturnValue({ source: { generation: '101' }, findByIdentity, close });
    const { category: _category, ...company } = employer;
    const { result, metrics } = await withOvertureObservation('ready.sqlite', async observeOverture => {
      observeOverture?.({ ...company, zip: '69000' });
      observeOverture?.({ ...company, country: undefined });
      observeOverture?.(company);
      const resolution = await resolveDomain(company, { observeOverture, lookupImpl: onlyHosts() as never });
      observeOverture?.({ ...company, category: ' ' });
      observeOverture?.(company);
      observeOverture?.(company);
      return resolution;
    });
    expect(result.domain).toBeNull();
    expect(metrics).toMatchObject({
      missing_identity: 2, proposed: 0, confirmed: 0, no_match: 0, ambiguous: 0, saturated: 0,
      query_error: 0,
      without_category: { no_match: 1, single: 1, ambiguous: 1, saturated: 1, query_error: 1 },
    });
    expect(findByIdentity.mock.calls).toEqual(Array.from({ length: 5 }, () => [{
      name: company.name, locality: company.city, postcode: company.zip, country: 'CH', category: '',
    }]));
    expect(politeFetch).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledTimes(1);
  });

});
