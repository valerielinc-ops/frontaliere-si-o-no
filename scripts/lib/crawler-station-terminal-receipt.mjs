import { createHash } from 'node:crypto';
import { constants, closeSync, fstatSync, openSync, readSync, realpathSync } from 'node:fs';
import path from 'node:path';
import {
  MAX_GROUP_MANIFEST_BYTES, validateGroupTerminalManifest,
} from './crawler-generation-contract.mjs';
import { parseJsonNoDuplicates } from './json-no-duplicates.mjs';

const digest = (bytes) => 'sha256:' + createHash('sha256').update(bytes).digest('hex');

function parseTerminal(bytes, identity) {
  if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length > MAX_GROUP_MANIFEST_BYTES
    || identity?.attempt !== 1) throw new Error('Invalid station terminal receipt size or attempt');
  const manifest = parseJsonNoDuplicates(new TextDecoder('utf-8', { fatal: true }).decode(bytes), 'station terminal manifest');
  if (!validateGroupTerminalManifest(manifest).valid
    || manifest.group !== identity.group || manifest.generationToken !== identity.generation
    || manifest.callerRepository !== identity.repository || manifest.callerRunId !== identity.runId
    || manifest.callerRunAttempt !== identity.attempt) {
    throw new Error('Station terminal manifest differs from the admitted job');
  }
  return manifest;
}

/** The runner may submit only its attempt's normal finalizer output. */
export function readStationJobTerminal(runnerTemp, identity) {
  if (typeof runnerTemp !== 'string' || !path.isAbsolute(runnerTemp)
    || !/^(?:0[1-9]|1[0-9]|2[0-5])$/.test(identity?.group ?? '')) {
    throw new Error('Invalid station terminal output path');
  }
  const directory = path.join(runnerTemp, 'crawler-generation');
  if (realpathSync(directory) !== directory) throw new Error('Station terminal output directory changed');
  const file = path.join(directory, `crawler-group-${identity.group}-terminal.json`);
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const before = fstatSync(fd);
    if (!before.isFile() || !before.size || before.size > MAX_GROUP_MANIFEST_BYTES) {
      throw new Error('Invalid station terminal output file');
    }
    const body = Buffer.alloc(before.size);
    let offset = 0;
    while (offset < body.length) {
      const count = readSync(fd, body, offset, body.length - offset, offset);
      if (!count) throw new Error('Station terminal output was truncated');
      offset += count;
    }
    const after = fstatSync(fd);
    if (after.size !== before.size || after.mtimeMs !== before.mtimeMs || after.ctimeMs !== before.ctimeMs) {
      throw new Error('Station terminal output changed during read');
    }
    return body;
  } finally {
    closeSync(fd);
  }
}

export function stationTerminalSubmission(bytes, identity) {
  parseTerminal(bytes, identity);
  return { operation: 'seal-terminal', identity, bodySha256: digest(bytes), bodyBase64: bytes.toString('base64') };
}

/**
 * Consumer boundary. Lookup uses the protected broker's read-side authority,
 * never the workflow socket or a provider artifact listing. Digests are fixed by
 * independent custody at admission, and network/lookup failures stay held.
 */
export async function readHeldStationTerminalReceipt({ identity, expectedDigest, readHeldReceipt }) {
  if (typeof expectedDigest !== 'string' || !/^sha256:[0-9a-f]{64}$/.test(expectedDigest)
    || typeof readHeldReceipt !== 'function') throw new Error('Independent station terminal proof is missing');
  const bytes = await readHeldReceipt(identity);
  const manifest = parseTerminal(bytes, identity);
  if (digest(bytes) !== expectedDigest) throw new Error('Held station terminal bytes do not match the independent digest');
  return { manifest, outcome: manifest.valid && manifest.waitOutcome === 'success' ? 'ready' : 'diagnostic' };
}
