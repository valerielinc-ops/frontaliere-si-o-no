import { describe, expect, it, vi } from 'vitest';
import { fetchAxaJibeListingJson } from '../scripts/lib/axa-jibe-transport.mjs';
import { fetchAxaJibeListings } from '../scripts/lib/axa-job-parser.mjs';

const LISTING_URL = 'https://careers.axa.com/api/jobs?country=Switzerland&page=1&limit=100';
const LISTINGS = {
  totalCount: 1,
  jobs: [{ data: { req_id: '123', title: 'Advisor', country_code: 'CH', city: 'BERN' } }],
};

function directResponse(data: unknown = LISTINGS, {
  url = LISTING_URL,
  status = 200,
  contentType = 'application/json; charset=utf-8',
} = {}) {
  return {
    data,
    response: {
      status,
      url,
      headers: { get: (name: string) => (name.toLowerCase() === 'content-type' ? contentType : null) },
    },
  };
}

describe('AXA Jibe listing JSON transport', () => {
  it('rejects a relay call outside the exact Swiss listing URL contract', async () => {
    const direct = vi.fn();
    const relay = vi.fn();

    await expect(fetchAxaJibeListingJson(
      'https://careers.axa.com/api/jobs?country=Switzerland&page=21&limit=100',
      { fetchJsonImpl: direct as any, relayImpl: relay as any },
    )).rejects.toThrow('AXA Jibe relay accepts only the Swiss listing endpoint');

    expect(direct).not.toHaveBeenCalled();
    expect(relay).not.toHaveBeenCalled();
  });

  it('uses the direct JSON transport when AXA answers normally', async () => {
    const direct = vi.fn(async () => directResponse());
    const relay = vi.fn();

    await expect(fetchAxaJibeListingJson(LISTING_URL, {
      fetchJsonImpl: direct as any,
      relayImpl: relay as any,
    })).resolves.toEqual(LISTINGS);

    expect(direct).toHaveBeenCalledWith(
      LISTING_URL,
      expect.objectContaining({
        timeoutMs: 20_000,
        method: 'GET',
        headers: { Accept: 'application/json' },
        returnResponse: true,
        fetchImpl: expect.any(Function),
      }),
    );
    expect(relay).not.toHaveBeenCalled();
  });

  it('relays a connection failure and parses the original JSON body', async () => {
    const directError = Object.assign(new TypeError('fetch failed'), {
      cause: Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }),
    });
    const direct = vi.fn(async () => { throw directError; });
    const relay = vi.fn(async () => ({ status: 200, text: JSON.stringify(LISTINGS), upstream: true }));

    await expect(fetchAxaJibeListingJson(LISTING_URL, {
      fetchJsonImpl: direct as any,
      relayImpl: relay as any,
      env: { JOBS_SOURCE_RELAY_ID_TOKEN: 'id-token' },
    })).resolves.toEqual(LISTINGS);

    expect(relay).toHaveBeenCalledWith(LISTING_URL, {
      timeoutMs: 20_000,
      env: { JOBS_SOURCE_RELAY_ID_TOKEN: 'id-token' },
      method: 'GET',
    });
  });

  it('feeds the relayed JSON listing through the completeness parser', async () => {
    const direct = vi.fn(async () => { throw new TypeError('fetch failed'); });
    const relay = vi.fn(async () => ({ status: 200, text: JSON.stringify(LISTINGS), upstream: true }));
    const rows = await fetchAxaJibeListings({
      fetchJson: (url) => fetchAxaJibeListingJson(url, {
        fetchJsonImpl: direct as any,
        relayImpl: relay as any,
      }),
      pause: async () => {},
    });

    expect(rows).toMatchObject([{ reqId: '123', title: 'Advisor' }]);
    expect(relay).toHaveBeenCalledTimes(1);
  });

  it('uses the relay for an egress WAF status, but not for a source HTTP failure', async () => {
    const blocked = Object.assign(new Error('HTTP 403'), { status: 403 });
    const relay = vi.fn(async () => ({ status: 200, text: JSON.stringify(LISTINGS), upstream: true }));
    await expect(fetchAxaJibeListingJson(LISTING_URL, {
      fetchJsonImpl: vi.fn(async () => { throw blocked; }) as any,
      relayImpl: relay as any,
    })).resolves.toEqual(LISTINGS);
    expect(relay).toHaveBeenCalledTimes(1);

    const unavailable = Object.assign(new Error('HTTP 503'), { status: 503 });
    const noRelay = vi.fn();
    await expect(fetchAxaJibeListingJson(LISTING_URL, {
      fetchJsonImpl: vi.fn(async () => { throw unavailable; }) as any,
      relayImpl: noRelay as any,
    })).rejects.toBe(unavailable);
    expect(noRelay).not.toHaveBeenCalled();
  });

  it('relays an exact-endpoint HTTP 200 HTML WAF challenge and parses upstream JSON', async () => {
    const challenge = Object.assign(new Error('Invalid JSON from AXA'), {
      status: 200,
      cause: new SyntaxError('Unexpected token'),
      response: {
        status: 200,
        url: LISTING_URL,
        headers: { get: () => 'text/html; charset=utf-8' },
      },
      responseBody: '<html><title>Just a moment...</title></html>',
    });
    const direct = vi.fn(async () => { throw challenge; });
    const relay = vi.fn(async () => ({ status: 200, text: JSON.stringify(LISTINGS), upstream: true }));

    await expect(fetchAxaJibeListingJson(LISTING_URL, {
      fetchJsonImpl: direct as any,
      relayImpl: relay as any,
    })).resolves.toEqual(LISTINGS);

    expect(relay).toHaveBeenCalledTimes(1);
    expect(relay).toHaveBeenCalledWith(LISTING_URL, expect.objectContaining({ method: 'GET' }));
  });

  it('relays only a marker-confirmed challenge from the exact Swiss listing URL', async () => {
    const challenge = Object.assign(new Error('Invalid JSON from AXA'), {
      status: 200,
      cause: new SyntaxError('Unexpected token'),
      response: {
        status: 200,
        url: 'https://careers.axa.com/api/jobs?country=Switzerland&page=21&limit=100',
        headers: { get: () => 'text/html' },
      },
      responseBody: '<html><title>Just a moment...</title></html>',
    });
    const direct = vi.fn(async () => { throw challenge; });
    const relay = vi.fn();

    await expect(fetchAxaJibeListingJson(LISTING_URL, {
      fetchJsonImpl: direct as any,
      relayImpl: relay as any,
    })).rejects.toBe(challenge);
    expect(relay).not.toHaveBeenCalled();
  });

  it('preserves the direct error for relay infrastructure failures and surfaces marked source failures', async () => {
    const directError = new TypeError('fetch failed');
    const direct = vi.fn(async () => { throw directError; });
    const relayFailure = vi.fn(async () => ({ status: 422, text: '{"error":"invalid_relay_request"}' }));
    await expect(fetchAxaJibeListingJson(LISTING_URL, {
      fetchJsonImpl: direct as any,
      relayImpl: relayFailure as any,
    })).rejects.toBe(directError);

    const unmarkedSuccess = vi.fn(async () => ({ status: 200, text: JSON.stringify(LISTINGS) }));
    await expect(fetchAxaJibeListingJson(LISTING_URL, {
      fetchJsonImpl: direct as any,
      relayImpl: unmarkedSuccess as any,
    })).rejects.toBe(directError);

    const upstreamFailure = vi.fn(async () => ({ status: 503, text: 'AXA unavailable', upstream: true }));
    await expect(fetchAxaJibeListingJson(LISTING_URL, {
      fetchJsonImpl: direct as any,
      relayImpl: upstreamFailure as any,
    })).rejects.toMatchObject({ status: 503, message: expect.stringContaining('HTTP 503') });
  });

  it('fails closed on invalid JSON rather than retrying through another egress', async () => {
    const invalidJson = Object.assign(new Error('Invalid JSON from AXA'), {
      status: 200,
      retryable: true,
      cause: new SyntaxError('Unexpected token'),
      response: {
        status: 200,
        url: LISTING_URL,
        headers: { get: () => 'application/json' },
      },
      responseBody: '{invalid json}',
    });
    const relay = vi.fn();
    await expect(fetchAxaJibeListingJson(LISTING_URL, {
      fetchJsonImpl: vi.fn(async () => { throw invalidJson; }) as any,
      relayImpl: relay as any,
    })).rejects.toBe(invalidJson);
    expect(relay).not.toHaveBeenCalled();
  });

  it('rejects an invalid JSON body from the relay', async () => {
    const relay = vi.fn(async () => ({ status: 200, text: '<html>challenge</html>', upstream: true }));
    const direct = vi.fn(async () => { throw new TypeError('fetch failed'); });
    await expect(fetchAxaJibeListingJson(LISTING_URL, {
      fetchJsonImpl: direct as any,
      relayImpl: relay as any,
    })).rejects.toThrow('source relay returned invalid JSON');
  });
});
