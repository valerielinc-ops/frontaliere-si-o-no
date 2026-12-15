import { createServer, request } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const OID = /^[0-9a-f]{40}$/u;
const MAX_BYTES = 512;
const TIMEOUT_MS = 15_000;
const ARGUMENT_COUNTS = {
  'r2-start': 1, 'r2-complete': 1, 'r2-closed': 1, 'pages-assets': 2, 'pages-marker': 2,
  'pages-marker-readback': 1, 'pages-complete': 1,
};

function validate(argv) {
  const [phase, ...oids] = argv;
  const r2 = typeof phase === 'string' && phase.startsWith('r2-');
  if (!Object.hasOwn(ARGUMENT_COUNTS, phase) || ARGUMENT_COUNTS[phase] !== oids.length
    || oids.some((value) => typeof value !== 'string' || (r2
      ? value.length !== 33 || !/^[0-9]{33}$/u.test(value)
      : value.length !== 40 || !OID.test(value)))) {
    throw new Error('Invalid CDN mutation checkpoint');
  }
  return { phase, oids };
}

/** Private local socket. Its owner supplies the lease and durable checkpoint implementation. */
export async function openEditorialCdnCheckpointChannel(handle) {
  const dir = await mkdtemp(join(tmpdir(), 'ed-cdn-'));
  const socketPath = join(dir, 'checkpoint.sock');
  const server = createServer(async (req, res) => {
    if (req.method !== 'POST' || req.url !== '/checkpoint') {
      res.writeHead(404).end();
      return;
    }
    let bytes = 0;
    const chunks = [];
    try {
      for await (const chunk of req) {
        bytes += chunk.length;
        if (bytes > MAX_BYTES) throw new Error('CDN checkpoint exceeds request bound');
        chunks.push(chunk);
      }
      const argv = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (!Array.isArray(argv)) throw new Error('Invalid CDN checkpoint document');
      await handle(validate(argv));
      res.writeHead(204).end();
    } catch {
      res.writeHead(409).end();
    }
  });
  server.requestTimeout = TIMEOUT_MS;
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(socketPath, resolve);
    });
  } catch (error) {
    await rm(dir, { recursive: true, force: true });
    throw error;
  }
  let closed;
  return {
    socketPath,
    close: () => (closed ??= new Promise((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    }).finally(() => rm(dir, { recursive: true, force: true }))),
  };
}

export function requestEditorialCdnCheckpoint(socketPath, argv) {
  validate(argv);
  return new Promise((resolve, reject) => {
    const req = request({ socketPath, method: 'POST', path: '/checkpoint', timeout: TIMEOUT_MS }, (res) => {
      res.resume();
      if (res.statusCode === 204) resolve();
      else reject(new Error('Editorial CDN checkpoint was refused'));
    });
    req.on('timeout', () => req.destroy(new Error('Editorial CDN checkpoint timed out')));
    req.on('error', reject);
    req.end(JSON.stringify(argv));
  });
}
