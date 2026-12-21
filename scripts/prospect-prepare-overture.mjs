import { mkdir, readFile } from 'node:fs/promises';
import { dirname, isAbsolute } from 'node:path';
import { isInvokedDirectly } from './lib/is-invoked-directly.mjs';
import { getServiceAccountAccessToken } from './lib/google-service-account-token.mjs';
import { PREFIX, boundedBody } from './lib/prospector/sources/overture.mjs';
import { prepareOvertureIndex } from './lib/prospector/sources/overture-index.mjs';

const BUCKET = 'frontaliere-ticino-crawler';

function storageReader(token) {
  async function get(name, generation) {
    if (typeof name !== 'string' || !name.startsWith(PREFIX)) throw new Error('oggetto fuori dal prefisso Overture');
    const url = new URL('https://storage.googleapis.com/storage/v1/b/' + BUCKET + '/o/' + encodeURIComponent(name));
    url.searchParams.set('alt', 'media');
    if (generation) url.searchParams.set('generation', generation);
    const result = await fetch(url, {
      headers: { authorization: 'Bearer ' + token, 'accept-encoding': 'identity' },
      redirect: 'error',
      signal: AbortSignal.timeout(120_000),
    });
    if (result.status === 404) {
      await result.body?.cancel();
      return null;
    }
    if (!result.ok || !result.body || ![null, 'identity'].includes(result.headers.get('content-encoding'))) {
      await result.body?.cancel();
      throw new Error('lettura oggetto Overture non riuscita');
    }
    return result;
  }
  return {
    async read(name, limit) {
      const response = await get(name);
      return response ? boundedBody(response, limit) : null;
    },
    async stream(name, generation, bytes) {
      const response = await get(name, generation);
      if (!response) return null;
      const length = response.headers.get('content-length');
      if (length !== null && Number(length) !== bytes) {
        await response.body.cancel();
        throw new Error('dimensione GCS diversa dal manifest');
      }
      return response.body;
    },
  };
}

async function main() {
  const [output] = process.argv.slice(2);
  if (process.argv.length !== 3 || !output || !isAbsolute(output)) {
    throw new Error('Uso: node scripts/prospect-prepare-overture.mjs /percorso/assoluto/places.sqlite');
  }
  let token;
  try {
    const credentials = JSON.parse(await readFile(process.env.GOOGLE_APPLICATION_CREDENTIALS, 'utf8'));
    token = await getServiceAccountAccessToken(credentials, 'https://www.googleapis.com/auth/devstorage.read_only');
  } catch {
    console.log(JSON.stringify({ outcome: 'unavailable', reason: 'missing_or_invalid_credentials' }));
    return;
  }
  try {
    await mkdir(dirname(output), { recursive: true, mode: 0o700 });
    const result = await prepareOvertureIndex(storageReader(token), output);
    console.log(JSON.stringify(result));
  } catch {
    console.log(JSON.stringify({ outcome: 'unavailable', reason: 'local_index_failed' }));
  }
}

if (isInvokedDirectly(import.meta.url)) {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
