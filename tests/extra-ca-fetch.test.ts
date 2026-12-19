/**
 * Fetch verso host che inviano il certificato foglia senza l'intermedio.
 *
 * Caso reale (hilcona, ondata hu5qa gruppo 11): career.bellfoodgroup.com
 * risponde HTTP 200 a un browser ma Node chiude l'handshake con
 * UNABLE_TO_VERIFY_LEAF_SIGNATURE ("fetch failed"), da ogni runner, perche' il
 * server non manda l'intermedio Sectigo DV R36. La correzione aggiunge
 * l'intermedio PUBBLICO come fiducia per quel solo host, senza spegnere la
 * verifica. I certificati qui sotto sono creati al volo con openssl in una
 * cartella temporanea (nessuna chiave nel repository).
 */
import { execFileSync } from 'node:child_process';
import { X509Certificate } from 'node:crypto';
import fs from 'node:fs';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createExtraCaFetch,
  SECTIGO_DV_R36_INTERMEDIATE_PEM,
} from '../scripts/lib/extra-ca-fetch.mjs';

function hasOpenssl() {
  try {
    execFileSync('openssl', ['version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

const OPENSSL = hasOpenssl();

describe.skipIf(!OPENSSL)('createExtraCaFetch con una catena incompleta', () => {
  let dir = '';
  let server: https.Server;
  let url = '';
  let rootPem = '';
  let intermediatePem = '';

  const sh = (args: string[]) => execFileSync('openssl', args, { cwd: dir, stdio: 'pipe' });

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'extra-ca-fetch-'));
    sh(['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'root.key', '-out', 'root.pem',
      '-days', '30', '-subj', '/CN=Test Root', '-addext', 'basicConstraints=critical,CA:TRUE']);
    sh(['req', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'int.key', '-out', 'int.csr', '-subj', '/CN=Test Intermediate']);
    fs.writeFileSync(path.join(dir, 'int.ext'), 'basicConstraints=critical,CA:TRUE\nkeyUsage=critical,keyCertSign\n');
    sh(['x509', '-req', '-in', 'int.csr', '-CA', 'root.pem', '-CAkey', 'root.key', '-CAcreateserial',
      '-out', 'int.pem', '-days', '30', '-extfile', 'int.ext']);
    sh(['req', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'leaf.key', '-out', 'leaf.csr', '-subj', '/CN=localhost']);
    fs.writeFileSync(path.join(dir, 'leaf.ext'), 'subjectAltName=DNS:localhost,IP:127.0.0.1\nbasicConstraints=CA:FALSE\n');
    sh(['x509', '-req', '-in', 'leaf.csr', '-CA', 'int.pem', '-CAkey', 'int.key', '-CAcreateserial',
      '-out', 'leaf.pem', '-days', '30', '-extfile', 'leaf.ext']);
    rootPem = fs.readFileSync(path.join(dir, 'root.pem'), 'utf8');
    intermediatePem = fs.readFileSync(path.join(dir, 'int.pem'), 'utf8');
    server = https.createServer({
      key: fs.readFileSync(path.join(dir, 'leaf.key')),
      // Solo la foglia: e' la configurazione difettosa del server reale.
      cert: fs.readFileSync(path.join(dir, 'leaf.pem')),
    }, (_req, res) => { res.end('<urlset></urlset>'); });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    url = `https://localhost:${(server.address() as AddressInfo).port}/sitemap.xml`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("senza l'intermedio la verifica fallisce (la causa reale del fetch failed)", async () => {
    const plain = createExtraCaFetch({ trustedRoots: [rootPem], extraCa: [] });
    const error: any = await plain(url).then(() => null, (e) => e);
    expect(error).toBeInstanceOf(TypeError);
    expect(error.cause?.code).toBe('UNABLE_TO_VERIFY_LEAF_SIGNATURE');
  });

  it("con l'intermedio pubblico completa la catena e legge la risposta", async () => {
    const fixed = createExtraCaFetch({ trustedRoots: [rootPem], extraCa: [intermediatePem] });
    const res = await fixed(url);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('<urlset></urlset>');
  });

  it("un intermedio estraneo non basta: l'host resta verificato", async () => {
    sh(['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'other.key', '-out', 'other.pem',
      '-days', '1', '-subj', '/CN=Other', '-addext', 'basicConstraints=critical,CA:TRUE']);
    const other = fs.readFileSync(path.join(dir, 'other.pem'), 'utf8');
    const fetcher = createExtraCaFetch({ trustedRoots: [rootPem], extraCa: [other] });
    const error: any = await fetcher(url).then(() => null, (e) => e);
    expect(error?.cause?.code).toBe('UNABLE_TO_VERIFY_LEAF_SIGNATURE');
  });
});

describe('intermedio Sectigo DV R36 per career.bellfoodgroup.com', () => {
  const cert = new X509Certificate(SECTIGO_DV_R36_INTERMEDIATE_PEM);

  it("e' una CA valida e non scaduta, emessa dalla radice Sectigo R46", () => {
    expect(cert.ca).toBe(true);
    expect(cert.subject).toContain('Sectigo Public Server Authentication CA DV R36');
    expect(cert.issuer).toContain('Sectigo Public Server Authentication Root R46');
    expect(new Date(cert.validTo).getTime()).toBeGreaterThan(Date.now() + 365 * 24 * 3600 * 1000);
  });

  it('riusa un solo dispatcher dedicato con radici piu\' intermedio', async () => {
    const calls: any[] = [];
    const fetcher = createExtraCaFetch({
      extraCa: ['EXTRA'],
      trustedRoots: ['ROOT'],
      fetchImpl: ((u: string, init: any) => { calls.push([u, init]); return Promise.resolve(new Response('ok')); }) as any,
      AgentCtor: class { opts: any; constructor(o: any) { this.opts = o; } } as any,
    });
    await fetcher('https://example.test/a', { headers: { a: 'b' } });
    await fetcher('https://example.test/b');
    expect(calls[0][1].headers).toEqual({ a: 'b' });
    expect(calls[0][1].dispatcher.opts).toEqual({ connect: { ca: ['ROOT', 'EXTRA'] } });
    expect(calls[1][1].dispatcher).toBe(calls[0][1].dispatcher);
  });
});
