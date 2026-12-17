import { createHash } from 'node:crypto';

/**
 * Id di un canale spontaneo: `sp-` e 24 cifre esadecimali dell'hash della chiave del datore
 * (`employerKey` di data/spontaneous-channels.json). Un id per datore: e' anche il `jobId` dell'ordine, quindi
 * «già candidato» confronta lo stesso id. Lo calcola chi pubblica il file (scripts/lib/spontaneous-channels-public.mjs):
 * il browser e il server lo leggono, non lo ricalcolano.
 */
export function spontaneousJobId(employerKey) {
  const key = String(employerKey ?? '').trim();
  if (!key) return '';
  return `sp-${createHash('sha256').update(`spontaneous-channel:${key}`).digest('hex').slice(0, 24)}`;
}
