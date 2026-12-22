import { isAmbiguousSocialPublishResponse } from '../lib/social-publish-outcome.mjs';

const PHASES = new Map([
  ['Apri sessione Reel Facebook', 'fb-start'],
  ['ID Reel Facebook mancante', 'fb-media-id'],
  ['Endpoint di upload Reel Facebook inatteso', 'fb-upload-endpoint'],
  ['Carica Reel Facebook', 'fb-upload'],
  ['Upload Reel Facebook non confermato', 'fb-upload'],
  ['Completa Reel Facebook', 'fb-finish'],
  ['Completamento Reel Facebook non confermato', 'fb-finish'],
  ['Leggi bozza Facebook', 'fb-read'],
  ['Apri sessione video LinkedIn', 'li-start'],
  ['URN video LinkedIn mancante', 'li-media-id'],
  ['Intervalli LinkedIn mancanti', 'li-parts'],
  ['Intervalli LinkedIn discontinui o fuori dal file', 'li-parts'],
  ['Intervalli LinkedIn incompleti', 'li-parts'],
  ['Endpoint di upload LinkedIn inatteso', 'li-upload-endpoint'],
  ['Carica parte video LinkedIn', 'li-upload'],
  ['ETag della parte LinkedIn mancante', 'li-etag'],
  ['Completa upload LinkedIn', 'li-finalize'],
  ['Leggi video LinkedIn', 'li-read'],
  ['LinkedIn non ha confermato il completamento del media', 'li-read'],
]);

// Solo le parti fisse di un percorso di upload, e quelle di al massimo tre lettere: ogni altro segmento è un identificativo.
const KNOWN_SEGMENT = /^(?:dms-uploads|uploadedVideo|video-upload|v\d{1,3}(?:\.\d{1,3})?|[a-z]{0,3})$/u;

/** Forma di un URL di upload per la diagnostica: niente query, niente identificativi. */
export function urlShape(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    return 'assente o non è un URL';
  }
  const path = url.pathname.split('/').map((part) => (KNOWN_SEGMENT.test(part) ? part : '…')).join('/');
  return `${url.protocol}//${url.host}${path}`;
}

export class VideoApiError extends Error {
  constructor(operation, response, reason = 'validation') {
    super(`${operation}: risposta API non conclusiva o negativa${response ? ` (HTTP ${response.status})` : ''}`);
    this.phase = PHASES.get(operation);
    this.reason = reason;
    this.status = response?.status ?? null;
    this.ambiguous = !response || response.ok || isAmbiguousSocialPublishResponse(response);
  }
}

// 4xx che dicono «questo contenuto no»: ripetere lo stesso video non serve. Gli altri 4xx sì, 400 compreso:
// Graph lo usa anche per un token scaduto e per il limite di richieste.
const CONTENT_REFUSALS = new Set([409, 413, 415, 422]);

/**
 * Da usare sul solo POST pubblico: se il rifiuto è certo il post non è nato, quindi la prenotazione si può
 * liberare. Un esito ambiguo resta senza marchio e continua ad aspettare la riconciliazione.
 */
export function markRefusal(error) {
  if (error instanceof VideoApiError && !error.ambiguous) error.refused = CONTENT_REFUSALS.has(error.status) ? 'content' : 'access';
  return error;
}

export async function apiRequest(fetchImpl, operation, url, options = {}) {
  let response;
  try {
    response = await fetchImpl(url, {
      ...options,
      redirect: 'error',
      signal: AbortSignal.timeout(60_000),
    });
  } catch {
    throw new VideoApiError(operation, undefined, 'transport');
  }
  if (!response.ok) throw new VideoApiError(operation, response, 'status');
  return response;
}

export async function apiJson(fetchImpl, operation, url, options) {
  const response = await apiRequest(fetchImpl, operation, url, options);
  const result = await response.json().catch(() => null);
  if (!result || result.error) throw new VideoApiError(operation, response, 'json');
  return result;
}

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
