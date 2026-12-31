/**
 * www.riveneuve.ch serves its leaf certificate without the SwissSign intermediate: Node refuses the handshake
 * from any IP while curl answers 200. The parser supplies that public intermediate for riveneuve.ch only.
 * The TLS cases use a throw-away CA created with openssl in a temporary folder (no key in the repository).
 */
import { execFileSync } from 'node:child_process';
import { X509Certificate } from 'node:crypto';
import fs from 'node:fs';
import https from 'node:https';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import tls from 'node:tls';
import { Agent } from 'undici';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createExtraCaFetch, SWISSSIGN_RSA_TLS_DV_ICA_2026_1_PEM } from '../scripts/lib/extra-ca-fetch.mjs';
import { createRiveneuveFetch, fetchAllRiveneuveJobs } from '../scripts/lib/riveneuve-job-parser.mjs';

describe('SwissSign intermediate for www.riveneuve.ch', () => {
  const cert = new X509Certificate(SWISSSIGN_RSA_TLS_DV_ICA_2026_1_PEM);

  it('is the published CA certificate and its signature leads to a root Node already trusts', () => {
    expect(cert.ca).toBe(true);
    expect(cert.subject).toContain('CN=SwissSign RSA TLS DV ICA 2026 - 1');
    expect(cert.fingerprint256).toBe('D6:07:3F:EF:5D:14:3D:A3:CB:CC:A5:2F:68:6E:35:42:09:3F:5E:5F:1A:6A:8F:3A:6B:EB:F6:5D:CC:98:88:F4');
    const issuers = tls.rootCertificates.map((pem) => new X509Certificate(pem)).filter((root) => root.subject === cert.issuer);
    expect(issuers.some((root) => cert.checkIssued(root) && cert.verify(root.publicKey))).toBe(true);
  });
});

function hasOpenssl() {
  try {
    execFileSync('openssl', ['version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

describe.skipIf(!hasOpenssl())('a server that omits the intermediate', () => {
  let dir = '';
  let server: https.Server;
  let port = 0;
  let root = '';
  let intermediate = '';
  const sh = (args: string[]) => execFileSync('openssl', args, { cwd: dir, stdio: 'pipe' });

  /** The real agent (verification on), with every host name resolved to the local server. */
  class LocalAgent extends Agent {
    constructor(options: { connect: object }) {
      super({
        connect: {
          ...options.connect,
          lookup: (_host: string, lookupOptions: { all?: boolean }, done: (...args: unknown[]) => void) => (
            lookupOptions.all ? done(null, [{ address: '127.0.0.1', family: 4 }]) : done(null, '127.0.0.1', 4)),
        },
      } as never);
    }
  }
  const localFetch = (extraCa: string[]) => createExtraCaFetch({ trustedRoots: [root], extraCa, AgentCtor: LocalAgent as never } as never) as never;
  const riveneuve = (extraCa: string[]) => createRiveneuveFetch({ intermediateFetch: localFetch(extraCa), stockFetch: localFetch([]) }) as (url: string) => Promise<Response>;
  const failure = async (request: Promise<unknown>) => {
    const error = await request.then(() => null, (caught) => caught) as { cause?: { code?: string } } | null;
    return error?.cause?.code;
  };

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'riveneuve-tls-'));
    sh(['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'root.key', '-out', 'root.pem', '-days', '30',
      '-subj', '/CN=Test Root', '-addext', 'basicConstraints=critical,CA:TRUE']);
    fs.writeFileSync(path.join(dir, 'int.ext'), 'basicConstraints=critical,CA:TRUE\nkeyUsage=critical,keyCertSign\n');
    sh(['req', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'int.key', '-out', 'int.csr', '-subj', '/CN=Test Intermediate']);
    sh(['x509', '-req', '-in', 'int.csr', '-CA', 'root.pem', '-CAkey', 'root.key', '-CAcreateserial', '-out', 'int.pem', '-days', '30', '-extfile', 'int.ext']);
    // Both names are on the leaf: only the choice of the trust anchor tells the two hosts apart.
    fs.writeFileSync(path.join(dir, 'leaf.ext'), 'subjectAltName=DNS:www.riveneuve.ch,DNS:other.example\nbasicConstraints=CA:FALSE\n');
    sh(['req', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'leaf.key', '-out', 'leaf.csr', '-subj', '/CN=www.riveneuve.ch']);
    sh(['x509', '-req', '-in', 'leaf.csr', '-CA', 'int.pem', '-CAkey', 'int.key', '-CAcreateserial', '-out', 'leaf.pem', '-days', '30', '-extfile', 'leaf.ext']);
    root = fs.readFileSync(path.join(dir, 'root.pem'), 'utf8');
    intermediate = fs.readFileSync(path.join(dir, 'int.pem'), 'utf8');
    server = https.createServer({
      key: fs.readFileSync(path.join(dir, 'leaf.key')),
      cert: fs.readFileSync(path.join(dir, 'leaf.pem')), // the leaf alone, as the real server does
    }, (request, response) => {
      if (request.url === '/elsewhere') response.writeHead(302, { location: `https://other.example:${port}/` }).end();
      else if (request.url === '/moved') response.writeHead(301, { location: '/' }).end();
      else response.end('emplois');
    });
    await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve); });
    port = (server.address() as AddressInfo).port;
  });

  afterAll(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => { server.close(() => resolve()); });
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('fails without the intermediate', async () => {
    expect(await failure(riveneuve([])(`https://www.riveneuve.ch:${port}/`))).toBe('UNABLE_TO_VERIFY_LEAF_SIGNATURE');
  });

  it('answers with the intermediate, also after a redirect on the same host', async () => {
    const fetchImpl = riveneuve([intermediate]);
    for (const page of ['/', '/moved']) {
      expect(await (await fetchImpl(`https://www.riveneuve.ch:${port}${page}`)).text()).toBe('emplois');
    }
  });

  it('another host does not benefit, neither directly nor through a redirect', async () => {
    const fetchImpl = riveneuve([intermediate]);
    expect(await failure(fetchImpl(`https://other.example:${port}/`))).toBe('UNABLE_TO_VERIFY_LEAF_SIGNATURE');
    expect(await failure(fetchImpl(`https://www.riveneuve.ch:${port}/elsewhere`))).toBe('UNABLE_TO_VERIFY_LEAF_SIGNATURE');
  });
});

describe('the crawl', () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it('sends the listing and every detail through the dispatcher that knows the intermediate', async () => {
    const calls: Array<{ url: string; dispatcher: unknown }> = [];
    vi.stubGlobal('fetch', async (url: string, init: { dispatcher?: unknown } = {}) => {
      calls.push({ url: String(url), dispatcher: init.dispatcher });
      return new Response(String(url).endsWith('/emplois')
        ? '<div class="article-title"><a class="card-link" href="jcms/rivd_123/fr/infirmier">Infirmier diplômé</a></div>'
        : `<h1 class="publication-title">Infirmier diplômé</h1><div class="wysiwyg">${'Soins palliatifs aux patients. '.repeat(20)}</div>`);
    });
    expect(await fetchAllRiveneuveJobs()).toHaveLength(1);
    expect(calls.map((call) => call.url)).toEqual([
      'https://www.riveneuve.ch/jcms/rivd_7358/fr/emplois',
      'https://www.riveneuve.ch/jcms/rivd_123/fr/infirmier',
    ]);
    expect(calls.every((call) => call.dispatcher instanceof Agent)).toBe(true);
  });
});
