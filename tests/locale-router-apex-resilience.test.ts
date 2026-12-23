/** Apex passthrough: last-good copy, failure logs and the CDN image redirect. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-expect-error — plain JS Worker module, no type declarations.
import worker, { ROUTER_ERROR_MESSAGE_MAX_CHARS, router } from '../infra/cloudflare-worker/locale-router.js';

const APEX = 'https://frontaliereticino.ch';
const page = `${APEX}/calcola-stipendio/`;
const ctx = { waitUntil: () => {} } as unknown as ExecutionContext;
const collect = (promises: Promise<unknown>[]) =>
  ({ waitUntil: (p: Promise<unknown>) => promises.push(p) }) as unknown as ExecutionContext;

/** The first structured line the Worker logged. */
function loggedSignal(log: { mock: { calls: unknown[][] } }) {
  return log.mock.calls[0][0] as { errorMessage: string };
}

let cacheStore: Map<string, Response>;

beforeEach(() => {
  cacheStore = new Map();
  const cache = {
    match: vi.fn(async (req: Request) => cacheStore.get(req.url)?.clone()),
    put: vi.fn(async (req: Request, res: Response) => {
      cacheStore.set(req.url, res.clone());
    }),
  };
  (globalThis as unknown as { caches: { default: typeof cache } }).caches = { default: cache };
});

afterEach(() => {
  vi.restoreAllMocks();
  delete (globalThis as unknown as { caches?: unknown }).caches;
});

describe('locale-router apex resilience', () => {
  it('stores a last-good copy of an apex page and serves it when the origin fails', async () => {
    const pending: Promise<unknown>[] = [];
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('<html>ok</html>', { status: 200 }));
    const live = await worker.fetch(new Request(page), {}, collect(pending));
    expect(await live.text()).toBe('<html>ok</html>');
    await Promise.all(pending);

    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('network down'));
    const stale = await worker.fetch(new Request(page), {}, ctx);
    expect(stale.status).toBe(200);
    expect(stale.headers.get('X-Served-Stale')).toBe('apex-timeout');
    expect(await stale.text()).toBe('<html>ok</html>');
  });

  it('never stores the copy under the public URL, where the origin fetch would read it back', async () => {
    const pending: Promise<unknown>[] = [];
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('<html>ok</html>', { status: 200 }));
    await worker.fetch(new Request(page), {}, collect(pending));
    await Promise.all(pending);

    expect([...cacheStore.keys()]).toEqual([`${APEX}/__last-good/calcola-stipendio/`]);
  });

  it('does not serve the synthetic last-good path', async () => {
    const origin = vi.spyOn(globalThis, 'fetch');
    const res = await worker.fetch(new Request(`${APEX}/__last-good/calcola-stipendio/`), {}, ctx);
    expect(res.status).toBe(404);
    expect(origin).not.toHaveBeenCalled();
  });

  it('does not store version files or query-string URLs', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('x', { status: 200 }));
    const pending: Promise<unknown>[] = [];
    await worker.fetch(new Request(`${APEX}/commit-hash.txt`), {}, collect(pending));
    await worker.fetch(new Request(`${page}?utm_source=x`), {}, collect(pending));
    expect(cacheStore.size).toBe(0);
  });

  it('answers a bounded 503 and logs one structured line without the query string', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('network down'));
    const res = await worker.fetch(new Request(`${page}?token=secret`), {}, ctx);
    expect(res.status).toBe(503);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0][0]).toEqual({
      event: 'origin_failure',
      reason: 'apex-timeout',
      path: '/calcola-stipendio/',
      stale: false,
    });
  });

  it('binds unexpected top-level errors and returns a sanitized observable 503', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(router, 'fetch').mockRejectedValueOnce(new TypeError('token=must-not-leak'));

    const res = await worker.fetch(new Request(`${page}?token=secret`), {}, ctx);

    expect(res.status).toBe(503);
    expect(res.headers.get('Retry-After')).toBe('30');
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(await res.text()).toBe('Origin unavailable');
    const signal = log.mock.calls[0][0];
    expect(signal).toEqual({
      event: 'origin_failure',
      reason: 'router-exception',
      path: '/calcola-stipendio/',
      status: 503,
      stage: 'router',
      error: 'TypeError',
      errorMessage: 'token=[redacted]',
    });
    expect(JSON.stringify(signal)).not.toContain('secret');
    expect(JSON.stringify(signal)).not.toContain('must-not-leak');
  });

  it.each([
    [
      'keeps a runtime message readable',
      new Error('Cannot perform I/O on behalf of a different request. (I/O type: RefcountedCanceler)'),
      'Cannot perform I/O on behalf of a different request. (I/O type: RefcountedCanceler)',
    ],
    [
      'strips URL credentials, query and fragment',
      new Error('Fetch https://user:pw@cdn.example.com/edge/registry.json?sig=abc123#frag failed'),
      'Fetch https://cdn.example.com/edge/registry.json failed',
    ],
    [
      'drops the query of a relative URL',
      new Error('Invalid URL: /disiscrivi/?c=abc&t=def'),
      'Invalid URL: /disiscrivi/?[query]',
    ],
    [
      'redacts plain and percent-encoded email addresses',
      new Error('no row for persona.finta+test@example.com or persona%40example.org, nor https://example.com/u/a@example.com'),
      'no row for [email] or [email], nor https://example.com/u/[email]',
    ],
    [
      'redacts credentials and opaque tokens',
      new Error('Authorization: Bearer abc.def.ghi rejected Zm9vYmFyMTIzNDU2Nzg5MGFiY2RlZg password: "uno due"'),
      'Authorization: [redacted] rejected [token] password: [redacted]',
    ],
    ['flattens control characters', new Error('line one\n\tline two\u0000'), 'line one line two'],
    ['reports a thrown string', 'plain failure', 'plain failure'],
  ])('router-exception message: %s', async (_label, thrown, expected) => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(router, 'fetch').mockRejectedValueOnce(thrown);

    const res = await worker.fetch(new Request(page), {}, ctx);

    expect(res.status).toBe(503);
    expect(loggedSignal(log).errorMessage).toBe(expected);
  });

  it('truncates a long router-exception message after redacting it', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const filler = 'parola '.repeat(2000);
    vi.spyOn(router, 'fetch').mockRejectedValueOnce(new Error(`${filler}persona@example.com`));

    await worker.fetch(new Request(page), {}, ctx);

    const { errorMessage } = loggedSignal(log);
    expect(errorMessage).toHaveLength(ROUTER_ERROR_MESSAGE_MAX_CHARS);
    expect(errorMessage.endsWith('…')).toBe(true);
    expect(errorMessage).not.toContain('@');
  });

  it('never leaves half of a secret cut by the input bound', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    // URLs collapse on redaction, which would pull a half-cut address into view.
    const longUrl = `https://example.com/a?q=${'x'.repeat(1960)}`;
    vi.spyOn(router, 'fetch').mockRejectedValueOnce(new Error(`${longUrl} persona.finta.lunga@example.com`));

    await worker.fetch(new Request(page), {}, ctx);

    expect(loggedSignal(log).errorMessage).toBe('https://example.com/a');
  });

  it('still answers 503 when the thrown value cannot be read', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const hostile = new Error('x');
    Object.defineProperty(hostile, 'message', { get: () => { throw new Error('boom'); } });
    vi.spyOn(router, 'fetch').mockRejectedValueOnce(hostile);

    const res = await worker.fetch(new Request(page), {}, ctx);

    expect(res.status).toBe(503);
    expect(loggedSignal(log).errorMessage).toBe('[unreadable]');
  });

  it('never logs on the happy path', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('<html></html>', { status: 200 }));
    await worker.fetch(new Request(page), {}, ctx);
    expect(log).not.toHaveBeenCalled();
  });

  it.each(['/sitemap_index.xml', '/sitemap-jobs-ticino.xml'])('redirects %s to the sitemap index', async (pathname) => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('', { status: 404 }));
    const res = await worker.fetch(new Request(`${APEX}${pathname}`), {}, ctx);
    expect(res.status).toBe(301);
    expect(new URL(res.headers.get('Location')!, APEX).pathname).toBe('/sitemap.xml');
  });

  it('redirects a missing apex blog image to the CDN', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('', { status: 404 }));
    const res = await worker.fetch(new Request(`${APEX}/images/blog/foto.webp`), {}, ctx);
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('https://cdn.frontaliereticino.ch/images/blog/foto.webp');
  });
});
