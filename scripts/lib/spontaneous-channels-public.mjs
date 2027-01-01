/**
 * Copia pubblica dei canali delle candidature spontanee: `public/data/spontaneous-channels.json`.
 *
 * Parte da `data/spontaneous-channels.json` (un record per datore, solo canali `active`, scritto da
 * scripts/verify-spontaneous-channels.mjs) e aggiunge a ogni record l'`id` (`sp-…`) che sito e server usano
 * come `jobId` dell'ordine. Toglie i campi interni (crawler d'origine, prima data di avvistamento).
 *
 * E' un dato SEPARATO dagli annunci: nessun consumatore degli annunci (conteggi, sitemap, feed, alert,
 * Indexing API, JobPosting) lo legge.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spontaneousJobId } from '../../functions/src/lib/spontaneousChannelId.js';
import { listingMark, titleLangOf } from './spontaneous-channels.mjs';

export const PUBLIC_CHANNELS_SCHEMA_VERSION = 1;

const LANGUAGES = new Set(['it', 'en', 'de', 'fr']);
// Cantons whose language is not in doubt. The bilingual and trilingual ones (BE, FR, VS, GR) are left out:
// guessing would write a letter to the employer in the wrong language, so such a channel stays unpublished.
const CANTON_LANGUAGE = Object.freeze({
  TI: 'it', GE: 'fr', VD: 'fr', NE: 'fr', JU: 'fr',
  ZH: 'de', LU: 'de', UR: 'de', SZ: 'de', OW: 'de', NW: 'de', GL: 'de', ZG: 'de', SO: 'de',
  BS: 'de', BL: 'de', SH: 'de', AR: 'de', AI: 'de', SG: 'de', AG: 'de', TG: 'de',
});

/**
 * The language of a channel, always one of it/en/de/fr: the one recorded, else the one the entry's title says
 * (`titleLangOf`), else the canton's when it has only one. '' when none of them is certain: the channel is
 * then left out (never the candidate's language, which says nothing about the employer's).
 */
export function channelLanguage(record) {
  const recorded = String(record?.titleLang || '');
  if (LANGUAGES.has(recorded)) return recorded;
  const fromTitle = titleLangOf(record?.title || '');
  if (LANGUAGES.has(fromTitle)) return fromTitle;
  return CANTON_LANGUAGE[String(record?.canton || '').toUpperCase()] || '';
}

export function publicChannelsPath(root) {
  return path.join(root, 'public', 'data', 'spontaneous-channels.json');
}

/** @param {{channels?: Array<object>}} compact contenuto di data/spontaneous-channels.json */
export function buildPublicChannels(compact) {
  const seen = new Set();
  const channels = [];
  for (const record of Array.isArray(compact?.channels) ? compact.channels : []) {
    if (!record || record.status !== 'active') continue;
    const id = spontaneousJobId(record.employerKey);
    if (!id || seen.has(id) || !record.company || !record.url) continue;
    const titleLang = channelLanguage(record);
    if (!titleLang) continue;
    seen.add(id);
    channels.push({
      id,
      company: String(record.company),
      companyKey: String(record.companyKey || ''),
      url: String(record.url),
      canton: String(record.canton || ''),
      location: String(record.location || ''),
      titleLang,
      ...listingMark(record),
      evidence: record.evidence === 'feed' ? 'feed' : 'page',
      lastSeenAt: record.lastSeenAt || null,
      lastVerifiedAt: record.lastVerifiedAt || null,
    });
  }
  channels.sort((a, b) => a.company.localeCompare(b.company) || a.id.localeCompare(b.id));
  return { version: PUBLIC_CHANNELS_SCHEMA_VERSION, count: channels.length, channels };
}

/**
 * Scrive la copia pubblica solo se cambia. Un file compatto assente o illeggibile non la tocca; un file vuoto
 * non sostituisce una copia piena (un guasto della verifica non svuota il sito).
 * @returns {{written: boolean, count: number, reason?: string}}
 */
export function publishPublicChannels(root) {
  const source = path.join(root, 'data', 'spontaneous-channels.json');
  let compact;
  try {
    compact = JSON.parse(fs.readFileSync(source, 'utf8'));
  } catch {
    return { written: false, count: 0, reason: 'source_unreadable' };
  }
  const next = buildPublicChannels(compact);
  const target = publicChannelsPath(root);
  let current = '';
  try { current = fs.readFileSync(target, 'utf8'); } catch { /* prima pubblicazione */ }
  let currentCount = 0;
  try { currentCount = Number(JSON.parse(current)?.count) || 0; } catch { /* nessuna copia valida */ }
  if (next.count === 0 && currentCount > 0) return { written: false, count: next.count, reason: 'would_empty' };
  const body = `${JSON.stringify(next)}\n`;
  if (body === current) return { written: false, count: next.count, reason: 'unchanged' };
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, body, 'utf8');
  return { written: true, count: next.count };
}
