/**
 * Identita' della sede fra le due fonti ticinesi e registro degli slug ritirati.
 *
 * Il PDF cantonale e la pagina OFCT scrivono la stessa farmacia in due modi
 * («Farmacia Riviera / Via Cantonale» e «Riviera / Via Cantonale 148»). Qui la
 * stessa sede si riconosce solo con prove concordi e univoche da entrambe le
 * parti: un dubbio lascia il telefono assente e lo slug irrisolto, mai il
 * contrario.
 */

import { isTicinoPharmacyPdfUrl, slugifyPharmacy } from './pharmacy-border-parser.mjs';

const PARTICLES = ['di', 'del', 'della', 'delle', 'dei', 'al', 'ai', 'alla', 'alle', 'la', 'il'];
const GENERIC_NAME_TOKENS = new Set(['farmacia', 'farmacie', 'sa', 'sagl', 'snc', 'e', ...PARTICLES]);
// Qui `e` manca apposta: in «Via E. Bossi» e' l'iniziale del nome.
const GENERIC_STREET_TOKENS = new Set(PARTICLES);
const STREET_TYPE = '(via|viale|zona|piazza|piazzale|corso|largo|vicolo|strada|contrada|salita)';
const CIVIC = '(\\d+(?:\\s*[./-]\\s*\\d+)*(?:\\s*[a-z](?![a-z]))?)';
// Il PDF circonda l'indirizzo con il nome dello stabile («Centro Migros via X 33»,
// «Via X 56a Centro Y»): contano la prima via con civico, poi la sola via.
const ADDRESS_PATTERNS = [
  new RegExp(`(?:^|[^a-z])${STREET_TYPE}\\s+(\\D*[a-z]\\D*?)[\\s,]+${CIVIC}`),
  new RegExp(`(?:^|[^a-z])${STREET_TYPE}\\s+(.*)$`),
  new RegExp(`^()(.*[a-z].*?)[\\s,]+${CIVIC}$`),
];
// Le due fonti alternano queste tre parole per la stessa strada. Una piazza e
// una via con lo stesso toponimo restano invece luoghi diversi.
const SAME_STREET_TYPES = new Set(['via', 'viale', 'zona']);
const SWISS_PHONE = /^(?:41|0041|0)\d{9}$/;

function tokens(value) {
  return slugifyPharmacy(value).split('-').filter(Boolean);
}

function nameTokens(value) {
  return new Set(tokens(value).filter((token) => !GENERIC_NAME_TOKENS.has(token)));
}

function parseAddress(value) {
  const address = String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
  const match = ADDRESS_PATTERNS.map((pattern) => address.match(pattern)).find(Boolean) || ['', '', address];
  const [, type, street, civic = ''] = match;
  return {
    type: SAME_STREET_TYPES.has(type) ? 'via' : type,
    words: tokens(street).filter((token) => !GENERIC_STREET_TOKENS.has(token)),
    // `20.3` e `20/3` sono lo stesso civico, `114B` e `114 A` no.
    civic: civic.replace(/\s+/g, '').replace(/[./]/g, '-'),
  };
}

/** Un civico assente, o senza la lettera che l'altra fonte scrive, non contraddice. */
function civicsConflict(left, right) {
  if (!left || !right || left === right) return false;
  const bare = (civic) => civic.replace(/[a-z]$/, '');
  return bare(left) !== bare(right) || (left !== bare(left) && right !== bare(right));
}

/** `exact` ammette le iniziali («E. Bossi»); `omitted` un nome proprio assente. */
function compareStreet(left, right) {
  if (left.type !== right.type || !left.words.length || !right.words.length) return null;
  const [short, long] = left.words.length <= right.words.length
    ? [left.words, right.words]
    : [right.words, left.words];
  if (short.at(-1) !== long.at(-1)) return null;
  const sameWord = (a, b) => a === b || (a.length === 1 && b.startsWith(a)) || (b.length === 1 && a.startsWith(b));
  let next = 0;
  for (const word of long) if (next < short.length && sameWord(short[next], word)) next += 1;
  if (next < short.length) return null;
  return short.length === long.length ? 'exact' : 'omitted';
}

function compareSites(left, right) {
  const leftName = nameTokens(left.name);
  const rightName = nameTokens(right.name);
  const [small, large] = leftName.size <= rightName.size ? [leftName, rightName] : [rightName, leftName];
  const leftAddress = parseAddress(left.address);
  const rightAddress = parseAddress(right.address);
  return {
    name: small.size > 0 && [...small].every((token) => large.has(token)),
    sameName: small.size > 0 && small.size === large.size,
    postalCode: Boolean(left.postalCode) && left.postalCode === right.postalCode,
    street: compareStreet(leftAddress, rightAddress),
    sameCivic: Boolean(leftAddress.civic) && leftAddress.civic === rightAddress.civic,
    civicConflict: civicsConflict(leftAddress.civic, rightAddress.civic),
  };
}

/**
 * Con lo stesso CAP bastano nome compatibile, stessa via e civico non in
 * conflitto. Con un CAP diverso nome, via e civico devono coincidere tutti. Un
 * nome di strada piu' corto conta solo se anche il civico coincide.
 */
export function isSameTicinoSite(left, right) {
  const site = compareSites(left, right);
  if (!site.name || !site.street || site.civicConflict) return false;
  if (site.street === 'omitted' && !site.sameCivic) return false;
  return site.postalCode || (site.sameName && site.sameCivic);
}

/** Copia il telefono OFCT sui record che ne sono privi, con la sua fonte. */
export function restoreTicinoPhones(pharmacies, regionalRows, { checkedAt, sourceUrls }) {
  const rows = regionalRows.filter((row) => sourceUrls.includes(row.sourceUrl));
  const digits = (row) => String(row.phone || '').replace(/\D/g, '');
  const matches = (row, record) => row.postalCode === record.postalCode && isSameTicinoSite(row, record);
  return pharmacies.map((record) => {
    if (record.phone) return record;
    const found = rows.filter((row) => matches(row, record));
    const [row] = found;
    // La stessa riga puo' arrivare due volte: conta una sola sede e un solo numero.
    if (!row || !SWISS_PHONE.test(digits(row))
      || found.some((other) => digits(other) !== digits(row) || !isSameTicinoSite(other, row))
      || pharmacies.filter((other) => matches(row, other)).length !== 1) return record;
    return {
      ...record,
      phone: row.phone,
      fieldSources: { ...record.fieldSources, phone: { url: row.sourceUrl, sourceType: 'official', checkedAt } },
      dataAvailability: { ...record.dataAvailability, phone: 'verified' },
    };
  });
}

function swissAliases(record) {
  return (record.urlAliases || []).filter((alias) => alias.country === 'CH');
}

export function assertRetiredTicinoRegistry(registry) {
  const valid = registry?.schemaVersion === 1 && Array.isArray(registry.retired)
    && registry.retired.every((entry) => ['slug', 'city', 'name', 'address', 'postalCode']
      .every((field) => typeof entry?.[field] === 'string' && entry[field].trim()))
    && new Set(registry.retired.map(({ slug }) => slug)).size === registry.retired.length;
  if (!valid) throw new Error('Retired Ticino pharmacy registry is malformed');
}

function unresolvedReason(entry, pharmacies, candidates) {
  if (candidates.length > 1) return `più record attuali compatibili: ${candidates.map(({ slug }) => slug).join(', ')}`;
  if (candidates.length === 1) return `${candidates[0].slug} è compatibile anche con un'altra sede ritirata`;
  const namesake = pharmacies
    .map((record) => ({ record, site: compareSites(entry, record) }))
    .filter(({ site }) => site.name && site.postalCode)
    .sort((a, b) => Number(Boolean(b.site.street)) - Number(Boolean(a.site.street)))[0];
  if (!namesake) return 'nessun record attuale con nome compatibile e stesso CAP, né con nome, via e civico identici';
  const problem = namesake.site.street && namesake.site.civicConflict ? 'civico in conflitto' : 'indirizzo diverso';
  return `${problem}: «${entry.address}» contro «${namesake.record.address}» (${namesake.record.slug})`;
}

/**
 * Applica il registro degli slug ritirati al catalogo appena costruito.
 *
 * 1. Ogni slug pubblicato che non e' piu' ne' canonico ne' alias entra nel registro.
 * 2. Una scheda ritirata che rientra dallo snapshot storico (giro senza PDF, o
 *    turno che cita il vecchio ID) si fonde nel record del PDF della stessa
 *    sede, cosi' l'URL non oscilla fra pagina e ponte.
 * 3. Ogni slug ritirato diventa alias del record canonico della stessa sede,
 *    oppure resta irrisolto con il motivo scritto.
 */
export function reconcileRetiredTicinoSlugs({ pharmacies: input, duties = [], published = [], registry, retiredAt }) {
  assertRetiredTicinoRegistry(registry);
  let pharmacies = [...input];
  const entries = registry.retired.map(({ unresolved: _previous, ...entry }) => entry);
  const isCovered = (slug) => pharmacies.some((record) => record.slug === slug
    || swissAliases(record).some((alias) => alias.slug === slug));
  const known = new Set(entries.map(({ slug }) => slug));
  for (const record of published) {
    for (const { slug, city } of [record, ...swissAliases(record)]) {
      if (known.has(slug) || isCovered(slug)) continue;
      known.add(slug);
      entries.push({
        slug, city, name: record.name, address: record.address, postalCode: record.postalCode, retiredAt,
      });
    }
  }
  entries.sort((a, b) => (a.slug < b.slug ? -1 : 1));

  const candidatesFor = (site, pool) => pool.filter((record) => isSameTicinoSite(site, record));
  const isContended = (entry, target) => entries.some((other) => other !== entry
    && isSameTicinoSite(other, target) && !isSameTicinoSite(other, entry));
  const newIds = new Map();
  for (const entry of entries) {
    const owner = pharmacies.find(({ slug }) => slug === entry.slug);
    if (!owner || isTicinoPharmacyPdfUrl(owner.sourceUrl)) continue;
    const candidates = candidatesFor(owner, pharmacies.filter((record) => record !== owner));
    if (candidates.length !== 1 || !isTicinoPharmacyPdfUrl(candidates[0].sourceUrl)
      || isContended(entry, candidates[0])) continue;
    newIds.set(owner.id, candidates[0].id);
    pharmacies = pharmacies.filter((record) => record !== owner);
  }

  const retired = entries.map((entry) => {
    if (isCovered(entry.slug)) return entry;
    const candidates = candidatesFor(entry, pharmacies);
    if (candidates.length !== 1 || isContended(entry, candidates[0])) {
      return { ...entry, unresolved: unresolvedReason(entry, pharmacies, candidates) };
    }
    const [target] = candidates;
    const alias = { country: 'CH', city: entry.city, slug: entry.slug };
    pharmacies = pharmacies.map((record) => (record === target
      ? { ...record, urlAliases: [...(record.urlAliases || []), alias] }
      : record));
    return entry;
  });

  // Uno slug tornato canonico su un altro record non puo' restare un ponte.
  const owners = new Map(pharmacies.map((record) => [record.slug, record.id]));
  pharmacies = pharmacies.map((record) => {
    const urlAliases = (record.urlAliases || []).filter((alias) => alias.country !== 'CH'
      || !owners.has(alias.slug) || owners.get(alias.slug) === record.id);
    if (urlAliases.length === (record.urlAliases || []).length) return record;
    const { urlAliases: _dropped, ...rest } = record;
    return urlAliases.length ? { ...rest, urlAliases } : rest;
  });
  return {
    pharmacies,
    duties: duties.map((duty) => (newIds.has(duty.pharmacyId)
      ? { ...duty, pharmacyId: newIds.get(duty.pharmacyId) }
      : duty)),
    registry: { ...registry, retired },
  };
}
