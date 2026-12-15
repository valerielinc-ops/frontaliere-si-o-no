import { expect, test, vi } from 'vitest';
import {
  fetchSignedEditorialMarker, MARKER_PACKET_MEDIA_TYPE, signedMarkerRequest,
} from '../scripts/lib/editorial-marker-protected-transport.mjs';

const env = {
  ACTIONS_ID_TOKEN_REQUEST_URL: 'https://pipelinesghubeus22.actions.githubusercontent.com/token?original=1',
  ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'synthetic-request-secret',
};
const token = 'header.payload.signature';
const locale = 'en';
const endpoint = 'https://ci-corpus.frontaliereticino.ch/editorial-marker-readback/en.json';
const projection = { locale, sourceSha: 'a'.repeat(40), head: 'b'.repeat(40) };
const enc = (value: string) => Buffer.from(value).toString('base64url');
const packets = { en: { receipt: enc('receipt bytes'), approval: enc('approval bytes') } };
const data = (body: unknown, type = MARKER_PACKET_MEDIA_TYPE) => new Response(JSON.stringify(body), {
  status: 200, headers: { 'content-type': type },
});

test('uses only the exact existing route audience and returns canonical signature bytes', async () => {
  const fetchImpl = vi.fn(async (input: RequestInfo | URL, options?: RequestInit) => {
    expect(options).toMatchObject({ method: 'GET', redirect: 'error', cache: 'no-store' });
    if (input instanceof URL) {
      expect(input.hostname).toBe('pipelinesghubeus22.actions.githubusercontent.com');
      expect(input.searchParams.get('audience')).toBe(endpoint);
      expect(options?.headers).toMatchObject({ Authorization: 'Bearer synthetic-request-secret' });
      return data({ value: token }, 'application/json');
    }
    expect(input).toBe(endpoint);
    expect(options?.headers).toMatchObject({ Authorization: `Bearer ${token}`, Accept: MARKER_PACKET_MEDIA_TYPE });
    return data({ projection, packets });
  });
  expect(await fetchSignedEditorialMarker({ phase: 'publisher', locale }, { env, fetchImpl })).toEqual({
    projection, packets: { en: { receipt: Buffer.from('receipt bytes'), approval: Buffer.from('approval bytes') } },
  });
  expect(fetchImpl).toHaveBeenCalledTimes(2);
});

test.each([
  'https://evil.pipelines.actions.githubusercontent.com/token',
  'https://pipelines.actions.githubusercontent.com:443/token',
  'https://user@pipelines.actions.githubusercontent.com/token',
  'https://pipelines.actions.githubusercontent.com/token#fragment',
])('does not send the GitHub runtime credential to an unapproved URL', async (url) => {
  const fetchImpl = vi.fn();
  await expect(fetchSignedEditorialMarker({ phase: 'publisher', locale }, {
    env: { ...env, ACTIONS_ID_TOKEN_REQUEST_URL: url }, fetchImpl,
  })).rejects.toThrow(/OIDC configuration/);
  expect(fetchImpl).not.toHaveBeenCalled();
});

test('holds legacy response, signed response shape skew and noncanonical envelope bytes', async () => {
  for (const [body, contentType] of [
    [{ projection, packets }, 'application/json'],
    [{ projection: { ...projection, locale: 'it' }, packets }, MARKER_PACKET_MEDIA_TYPE],
    [{ projection, packets: { it: packets.en } }, MARKER_PACKET_MEDIA_TYPE],
    [{ projection, packets: { en: { ...packets.en, receipt: 'ab' } } }, MARKER_PACKET_MEDIA_TYPE],
  ] as const) {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) =>
      typeof input === 'string' ? data(body, contentType) : data({ value: token }, 'application/json'));
    await expect(fetchSignedEditorialMarker({ phase: 'publisher', locale }, { env, fetchImpl })).rejects.toThrow();
  }
});

test('legacy and unsupported late locale routes have no implicit signed variant', () => {
  expect(signedMarkerRequest('/editorial-marker-readback/it.json', ['application/json'])).toBeNull();
  expect(signedMarkerRequest('/editorial-marker-before-pages/it.json', [MARKER_PACKET_MEDIA_TYPE])).toBe(false);
  expect(() => signedMarkerRequest('/editorial-marker-readback/it.json', [MARKER_PACKET_MEDIA_TYPE, 'application/json'])).toThrow();
});
