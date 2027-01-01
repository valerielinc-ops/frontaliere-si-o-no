import { getCantonLabel } from '../../services/cantonList.ts';
import { cleanEventText, hasParsedPrice, parsePriceText, withEventPriceSource } from './events-utils.mjs';
import { normalizeSchemaOrgDateTime, normalizeSchemaOrgItemAvailability } from './schema-org-values.mjs';
import { scanMarkupStartTags } from './html-attr.mjs';
import { hasContactDetails } from './event-people-evidence.mjs';

/**
 * Small normalizers for optional schema.org Event metadata.
 *
 * They preserve source-named event people and usable HTTP(S) URLs. A source
 * or catalog label and an event-page URL are not substitutes for the actual
 * event host or participant.
 */

function absoluteHttpUrl(value, baseUrl) {
  if (typeof value !== 'string' || !value.trim()) return undefined;
  try {
    const url = new URL(value.trim(), baseUrl);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : undefined;
  } catch {
    return undefined;
  }
}

function pageUrlIdentity(value, baseUrl) {
  const absolute = absoluteHttpUrl(value, baseUrl);
  if (!absolute) return undefined;
  const url = new URL(absolute);
  url.search = '';
  url.hash = '';
  const pathname = url.pathname.replace(/\/+$/u, '') || '/';
  return `${url.origin}${pathname}`;
}

function sourceType(value) {
  const values = Array.isArray(value) ? value : [value];
  return values.find((entry) => typeof entry === 'string' && entry.trim())?.trim();
}

const OFFER_METADATA_FIELDS = ['availability', 'validFrom', 'url'];

function offerEntries(value) {
  const entries = Array.isArray(value) ? value : [value];
  return entries.filter((entry) => entry && typeof entry === 'object');
}

function selectedOffer(value, baseUrl) {
  const entries = offerEntries(value);
  if (!entries.length) return undefined;
  const priced = entries
    .map((offer) => ({ offer, amount: eventOfferPriceAmount(offer.price) }))
    .filter(({ amount }) => Number.isFinite(amount));
  if (!priced.length) {
    const candidates = entries.map((offer) => ({
      offer,
      // A usable booking URL takes priority over other unpriced metadata.
      score: OFFER_METADATA_FIELDS.reduce((score, field) => (
        score + (normalizedOfferField(field, offer[field], baseUrl) ? (field === 'url' ? 4 : 1) : 0)
      ), 0),
    }));
    return candidates.reduce((best, candidate) => (candidate.score > best.score ? candidate : best));
  }
  return priced.reduce((best, candidate) => (candidate.amount < best.amount ? candidate : best));
}

/**
 * Price from the structured fields of a schema.org Event JSON-LD node:
 * `isAccessibleForFree: true` first, otherwise the cheapest typed
 * `offers[].price`. The result is stamped with `priceSource` and the field it
 * came from, so `hasConfidentPrice()` can tell it apart from a parsed tariff
 * text. Returns undefined when neither structured field carries a value.
 */
export function extractStructuredEventPrice(ld, baseUrl, priceSource) {
  const offersRaw = ld?.offers;
  const offers = offerEntries(offersRaw);
  if (ld?.isAccessibleForFree === true) {
    const zeroOffer = offers.find((offer) => eventOfferPriceAmount(offer?.price) === 0);
    return withEventPriceSource({
      amount: 0,
      currency: zeroOffer?.priceCurrency || offers.find((o) => typeof o?.priceCurrency === 'string')?.priceCurrency || 'CHF',
      isFree: true,
      ...(zeroOffer ? extractEventOfferMetadata(zeroOffer, baseUrl) || {} : {}),
    }, priceSource, 'isAccessibleForFree');
  }
  const priced = offers
    .map((offer) => ({ offer, amount: eventOfferPriceAmount(offer?.price) }))
    .filter(({ amount }) => Number.isFinite(amount));
  if (!priced.length) return undefined;
  const cheapest = priced.reduce((best, candidate) => (candidate.amount < best.amount ? candidate : best));
  const currency = typeof cheapest.offer?.priceCurrency === 'string'
    ? cheapest.offer.priceCurrency
    : offers.find((o) => typeof o?.priceCurrency === 'string')?.priceCurrency || 'CHF';
  return withEventPriceSource({
    amount: cheapest.amount,
    currency,
    isFree: cheapest.amount === 0,
    ...(extractEventOfferMetadata(cheapest.offer, baseUrl) || {}),
  }, priceSource, 'offers.price');
}

/** Parse a source Offer price without treating blank/null values as zero. */
export function eventOfferPriceAmount(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : NaN;
  if (typeof value !== 'string' || !value.trim()) return NaN;
  const amount = Number(value);
  return Number.isFinite(amount) ? amount : NaN;
}

const TARIFF_NUMBER = String.raw`(?:\d{1,3}(?:['’\u00a0\u202f ]\d{3})+|\d+)(?:[.,]\d{1,2})?`;
const TARIFF_AMOUNT = String.raw`${TARIFF_NUMBER}(?:[.,][-–—]{1,2})?`;
// "30/20/10", "45.00 / 35.00" and "5 / 2.50" are one tariff per audience; "15/3h" is not.
const TARIFF_LIST = String.raw`(?:${TARIFF_NUMBER}(?:\/${TARIFF_NUMBER})+|\d+[.,]\d{2}(?:\s*[/,]\s+\d+[.,]\d{2})+|\d+(?:\s*/\s+\d+[.,]\d{2})+)(?![\p{N}/]|[.,]\d|\s*(?:h|uhr|std|stunden|min|ore|heures?|hours?|pers|jahre|anni|ans|years?|x|mal|volte|fois)(?!\p{L}))`;
const TARIFF_RANGE = String.raw`(?:${TARIFF_LIST}|${TARIFF_AMOUNT}(?:\s*[-–—]\s*${TARIFF_AMOUNT})?)`;
const TARIFF_CURRENCY = String.raw`(?:CHF|EUR|€|S?Fr\.|francs?|franchi|franken)(?!\p{L})`;
const TARIFF_MONEY_RE = new RegExp(
  String.raw`(?<![\p{L}\p{N}.,'’+\-–—])(?:(?<prefix>${TARIFF_CURRENCY})\s*¤?\s*(?<after>${TARIFF_RANGE})|(?<before>${TARIFF_RANGE})\s*(?<suffix>${TARIFF_CURRENCY}))(?![\p{N}'’]|[.,]\d)`,
  'giu',
);
const SWISS_MARKED_TARIFF_RE = new RegExp(
  String.raw`(?<![\p{L}\p{N}.,'’+\-–—])(${TARIFF_NUMBER})[.,][-–—]{1,2}(?!\p{N})`,
  'gu',
);
const TARIFF_CURRENCY_RE = new RegExp(TARIFF_CURRENCY, 'iu');
const BARE_TARIFF_RE = new RegExp(
  String.raw`^${TARIFF_AMOUNT}(?:\s*[-–]\s*${TARIFF_AMOUNT})?(?:\s*(?:pro Person|per person|par personne|per persona))?\s*[.!]?$`,
  'iu',
);

// "Eintritt frei, Essen CHF 25": the amount pays for something else than the
// admission. A condition before or after it ("Kinder: Eintritt frei", "free
// admission for children", "frei bis 16 Jahre") makes the free part partial.
const FREE_ADMISSION_RE = /(?<![\p{L}\p{N}])(?:(?:eintritt|einlass|zutritt)\s*(?::|ist)?\s*(?:frei|gratis|kostenlos)|(?:freier|gratis|kostenloser)\s+(?:eintritt|einlass|zutritt)|(?:entr[ée]e|acc[èe]s)\s*:?\s*(?:libre|gratuite?|gratis)|(?:entrata|ingresso|accesso)\s*:?\s*(?:liber[oa]|gratuit[oa]|gratis)|(?:evento|manifestazione|partecipazione)\s+(?:è\s+)?(?:completamente\s+)?gratuit[oa]|free\s+(?:admission|entry|entrance)|(?:admission|entry|entrance)\s*(?::|is)?\s*free)(?!\p{L})/iu;
const TARIFF_AUDIENCE_RE = /(?<!\p{L})(?:kind(?:er)?|jugendliche?|sch[üu]ler|student(?:en|innen|i|esse)?|lehrlinge|mitglieder|begleitperson(?:en)?|enfants?|jeunes?|[ée]tudiants?|[ée]l[èe]ves?|membres?|bambin[io]|ragazz[io]|soci|children|kids|child|students?|members?|jahren?|ans|anni|years?|(?:unter|bis|jusqu['’][àa]|fino\s+a[i]?|under|below|up\s+to|moins\s+de)\s+\d{1,2}(?![.\d])|(?:mit|avec|con|with)\s+(?:\S+\s+)?\S*(?:legi|ausweis|pass|abo|abbonamento|carte|tessera|card)|(?:f[üu]r|pour|per|for)(?!\s+(?:alle|tous|toutes|tutti|all|everyone)(?!\p{L})))(?!\p{L})/iu;

/** Whether the text says that the admission is free for everybody. */
function saysFreeAdmission(tariff) {
  return tariff.split(/[\n;|•]|,\s|\.\s/u).some((clause) => FREE_ADMISSION_RE.test(clause) && !TARIFF_AUDIENCE_RE.test(clause));
}

/** Whether a description says that the admission is free for everybody and names no amount. */
export function statesFreeAdmission(text) {
  return typeof text === 'string' && saysFreeAdmission(text) && text.search(TARIFF_MONEY_RE) < 0;
}

// "30.00, 40.00 | erm. 20.00": an amount to the cent without its own currency.
// Opening hours look the same, so they are left out only when they say so.
const BARE_CENTS_RE = /(?<![\p{L}\p{N}.,:'’/+\-–—])(?<!(?:um|ab|at|alle|ore|[àa]|d[èe]s|dalle|t[üu]r[öo]ffnung|beginn|start)\s*:?\s*)(\d{1,4}[.,]\d{2})(?![\p{N}.,/]|\s*(?:uhr|h|ore|heures?|[-–—]\s*\d)(?!\p{L}))/giu;

// An amount for something else than the admission, named right before or after it.
const OTHER_AMOUNT_BEFORE_RE = /(?<!\p{L})(?:plus|zzgl\.?|zuz[üu]glich|zuschlag|aufpreis|pi[ùu]|suppl[ée]mento?|en\s+sus|extra|parkplatz|parkgeb[üu]hr|parken|parking|parcheggio|depot|kaution|caution|deposito|cauzione|rabatt|sconto|rabais|r[ée]duction\s+de|discount)\s*(?:von|di|de|of|à|da)?\s*[:(]?\s*$/iu;
const OTHER_AMOUNT_AFTER_RE = /^\s*(?:(?:de|di)\s+)?(?:rabatt|erm[äa]ssigung|verg[üu]nstigung|sconto|di\s+sconto|rabais|r[ée]duction|discount|off|zuschlag|aufpreis|supplemento?|depot|kaution)(?!\p{L})/iu;
// A suggested contribution is not a price anybody has to pay.
const VOLUNTARY_RE = /(?<!\p{L})(?:kollekte|collecte|colletta|offerta\s+(?:libera|consapevole)|chapeau|freiwillig\p{L}*|spende\p{L}*|donation|prix\s+libre|pay\s+what|(?:tarif|prix|prezzo|contribut(?:ion|o))\s+(?:sugg[ée]r\p{L}*|consigliat[oa]|recommand[ée]e?|conseill[ée]e?)|(?:suggested|recommended)\s+(?:price|contribution)|empfohlene[rn]?\s+(?:preis|beitrag)|richtpreis)(?!\p{L})/iu;
// Guidle's own template: «minimum price: Free / maximum price: CHF 40».
const FREE_MINIMUM_RE = /(?:minimum\s+price|mindestpreis|prix\s+minimum|prezzo\s+minimo)\s*:\s*(?:free|gratis|kostenlos|gratuit\p{L}?)(?!\p{L})/iu;

/**
 * Parse an admission tariff without treating categories, quantities or contact
 * numbers as prices. The result is the lowest admission price of the text. It is
 * free only when nothing in the text costs money, and unknown when a lower price
 * than the one found may be there.
 */
export function parseEventPriceText(value) {
  if (typeof value !== 'string') return undefined;
  const tariff = value
    .replace(/\b(?:t[ée]l(?:efon|ephone|[ée]phone|efono)?\.?|phone|au|al|at)\s*:?\s*\+?\d[\d\s().-]{5,}/gi, ' ')
    .replace(/(?<![\p{L}\p{N}])(?:ab|under|below|over|from|(?:a partire )?da[il]?|fino a|d[èe]s|[àa] partir de|jusqu['’][àa])\s*\d+(?:\s*[-–]\s*\d+)?\s*(?:jahren?|years?|anni|ans)\b/giu, ' ')
    .replace(/\bgratuita\b/gi, 'gratuito');
  const amountFromText = text => Number.parseFloat(text.replace(/['’\s]/g, '').replace(',', '.'));
  const money = [...tariff.matchAll(TARIFF_MONEY_RE)].filter(({ 0: written, index }) => (
    !OTHER_AMOUNT_BEFORE_RE.test(tariff.slice(Math.max(0, index - 40), index))
    && !OTHER_AMOUNT_AFTER_RE.test(tariff.slice(index + written.length))
  )).map(({ groups }) => ({
    amount: Math.min(...[...(groups.after || groups.before).matchAll(new RegExp(TARIFF_NUMBER, 'gu'))]
      .map(match => amountFromText(match[0]))),
    currency: /EUR|€/iu.test(groups.prefix || groups.suffix) ? 'EUR' : 'CHF',
  })).filter(({ amount }) => Number.isFinite(amount));
  const unknown = { amount: null, currency: 'CHF', isFree: false };
  // Swiss trailing-dash prices are monetary markers too, unlike a category or
  // quantity. A standalone marker means CHF; an explicitly labelled amount
  // such as EUR 15.– was already parsed with its own currency above.
  const marked = [...tariff.replace(TARIFF_MONEY_RE, ' ').matchAll(SWISS_MARKED_TARIFF_RE)]
    .map(match => amountFromText(match[1])).filter(Number.isFinite);
  if (!money.length && TARIFF_CURRENCY_RE.test(tariff)) return unknown;
  for (const amount of marked) money.push({ amount, currency: 'CHF' });
  const currencies = new Set(money.map(({ currency }) => currency));
  if (currencies.size > 1) return unknown;
  if (money.length) {
    // Different currencies are not comparable without an exchange rate.
    const paid = money.filter(({ amount }) => amount > 0);
    // "CHF 0 bis 20": the second end of the range has no currency of its own.
    const opensRange = /^\s*(?:bis|[àa]|al|to|until|jusqu['’][àa]|fino\s+a)\s+(?:CHF\s*)?[1-9]/iu;
    if (!paid.length && [...tariff.matchAll(TARIFF_MONEY_RE)].some(({ 0: written, index }) => opensRange.test(tariff.slice(index + written.length)))) return unknown;
    if (!paid.length) return { ...money[0], isFree: true };
    const cheapest = paid.reduce((best, candidate) => candidate.amount < best.amount ? candidate : best);
    // "CHF 0.- à CHF 30.-" is neither free nor from CHF 30.
    if (paid.length < money.length && !TARIFF_AUDIENCE_RE.test(tariff)) return unknown;
    if (saysFreeAdmission(tariff) || VOLUNTARY_RE.test(tariff) || FREE_MINIMUM_RE.test(tariff)) return unknown;
    const unread = tariff.replace(TARIFF_MONEY_RE, ' ').replace(SWISS_MARKED_TARIFF_RE, ' ');
    if ([...unread.matchAll(BARE_CENTS_RE)].some((match) => amountFromText(match[1]) < cheapest.amount)) return unknown;
    return { ...cheapest, isFree: false };
  }
  // A currency marker with an invalid amount must not fall through to the
  // legacy numeric parser (e.g. a partial match inside "CHF 1,000").
  if (TARIFF_CURRENCY_RE.test(tariff)) return unknown;
  // A leading free tariff is authoritative even when dates or opening hours
  // follow it. Do not promote a conditional "Children free, adults 20".
  if (/\b(?:free|gratuit[oa]?|gratis|kostenlos|frei|libre)(?:\s+(?:entrance|entry|admission))?\s+(?:for|pour|per|für|nur|solo|soltanto|seulement|under|below|children|kids|bambini|enfants|kinder)\b/iu.test(tariff)) return unknown;
  const leadingWords = tariff.trim().match(/^([\p{L}]+)(?:[\s:]+([\p{L}]+))?/u);
  if (leadingWords) {
    const freeWord = parsePriceText(leadingWords[1]);
    const admissionLabel = /^(?:admission|entry|entrance|eintritt|entr[ée]e|ingresso|entrata|prices?|preis|prix|prezzo)$/iu;
    const freeAdmission = admissionLabel.test(leadingWords[1]) && leadingWords[2]
      ? parsePriceText(`${leadingWords[1]} ${leadingWords[2]}`) : undefined;
    if (freeWord?.isFree || freeAdmission?.isFree) return { amount: 0, currency: 'CHF', isFree: true };
  }
  if (/\d/u.test(tariff) && !BARE_TARIFF_RE.test(tariff.trim())) return unknown;
  if (BARE_TARIFF_RE.test(tariff.trim())) {
    return parsePriceText(tariff.replace(/['’\u00a0\u202f]/g, '').replace(/(?<=\d) (?=\d)/g, ''));
  }
  return parsePriceText(tariff);
}

const CHF_AMOUNT = String.raw`((?:[1-9]\d{0,2}(?:['’]\d{3})+|[1-9]\d{0,3})(?:[.,]\d{2})?)(?:[.,][–—-]{1,2})?`;
const EXACT_PRICE_RE = new RegExp(
  String.raw`^(?:(?:Eintritt|Eintrittspreis|Entrata|Ingresso|Entrée|Entry|Admission|Preis|Prezzo|Prix|Price)\s*:?\s*)?`
    + String.raw`(?:CHF\s*${CHF_AMOUNT}|${CHF_AMOUNT}\s*CHF)$`,
  'iu',
);

/**
 * The amount of a text that is one price and nothing else: one number, CHF
 * written out, at most a neutral label before it. A second number, "from", an
 * age group, a discount or any other word leaves the text to the parser.
 */
export function exactChfPrice(value) {
  const match = EXACT_PRICE_RE.exec(cleanEventText(value));
  return match ? Number((match[1] || match[2]).replace(/['’]/gu, '').replace(',', '.')) : undefined;
}

/**
 * OpenAgenda `conditions` (free text by language) → the price it says, or
 * undefined. The texts are translations of one: the French one, the language of
 * the three agendas, comes first.
 */
export function openAgendaConditionsPrice(event) {
  const conditions = event?.conditions;
  const texts = typeof conditions === 'string' ? [conditions] : conditions && typeof conditions === 'object'
    ? [conditions.fr, ...Object.values(conditions)] : [];
  return texts.filter((text) => typeof text === 'string' && text.trim())
    .map((text) => eventTariffPrice(text, 'openagenda', 'conditions'))
    .find(hasParsedPrice);
}

/** Text of a tariff box, one line per block: two lines never run into one number. */
function tariffLines(html) {
  return String(html ?? '')
    .split(/<br\b[^>]*>|<\/?(?:p|div|li|ul|ol|tr|td|th|table|tbody|h[1-6]|dt|dd|dl|section)\b[^>]*>|[\r\n]+/iu)
    .map((line) => cleanEventText(line))
    .filter(Boolean)
    .join('\n');
}

/**
 * The price an organizer wrote as text, stamped with the field it comes from:
 * `<field>-exact` when the text is one CHF price and nothing else, otherwise
 * `<field>-tariff`, the lowest price of the text (shown as «from CHF X», or as
 * free). A text without a readable price gives `{ amount: null }`, unstamped.
 *
 * @param {string} markup the tariff box, HTML or plain text
 */
export function eventTariffPrice(markup, priceSource, field) {
  const amount = exactChfPrice(markup);
  if (amount) return withEventPriceSource({ amount, currency: 'CHF', isFree: false }, priceSource, `${field}-exact`);
  const text = tariffLines(markup);
  // Alone in a tariff box, «frei» can only mean the admission.
  const price = parseEventPriceText(/^(?:frei|libre|libero)[.!]?$/iu.test(text) ? 'gratis' : text);
  return hasParsedPrice(price) ? withEventPriceSource(price, priceSource, `${field}-tariff`) : price;
}

function normalizedOfferField(field, value, baseUrl) {
  if (typeof value !== 'string' || !value.trim()) return undefined;
  const raw = value.trim();
  if (field === 'url') return absoluteHttpUrl(raw, baseUrl);
  if (field === 'availability') {
    return normalizeSchemaOrgItemAvailability(raw);
  }
  if (field === 'validFrom') return normalizeSchemaOrgDateTime(raw);
  return raw;
}

/**
 * Preserve only source-published optional Offer fields. Ticket availability,
 * sale start and purchase URLs are facts about the source ticketing flow; the
 * event information page or the event date is not a safe substitute.
 */
export function extractEventOfferMetadata(value, baseUrl) {
  const selected = selectedOffer(value, baseUrl);
  if (!selected) return undefined;
  const metadata = {};
  for (const field of OFFER_METADATA_FIELDS) {
    const normalized = normalizedOfferField(field, selected.offer[field], baseUrl);
    if (normalized) metadata[field] = normalized;
  }
  return Object.keys(metadata).length ? metadata : undefined;
}

/** Fill missing source Offer fields from a later localized JSON-LD variant. */
export function mergeEventOfferMetadata(primaryValue, candidateValue, primaryUrl, candidateUrl) {
  const primaryEntries = offerEntries(primaryValue);
  if (!primaryEntries.length) {
    const candidateEntries = offerEntries(candidateValue);
    const selectedCandidate = selectedOffer(candidateValue, candidateUrl);
    if (!selectedCandidate) return candidateValue || primaryValue;
    const normalizedCandidate = { ...selectedCandidate.offer };
    for (const field of OFFER_METADATA_FIELDS) {
      const normalized = normalizedOfferField(field, normalizedCandidate[field], candidateUrl);
      if (normalized) normalizedCandidate[field] = normalized;
    }
    const normalizedEntries = candidateEntries.map((entry) => (
      entry === selectedCandidate.offer ? normalizedCandidate : entry
    ));
    return Array.isArray(candidateValue) ? normalizedEntries : normalizedEntries[0];
  }
  if (!candidateValue) return primaryValue;
  const candidateMetadata = extractEventOfferMetadata(candidateValue, candidateUrl);
  if (!candidateMetadata) return primaryValue;
  const selected = selectedOffer(primaryValue, primaryUrl);
  const selectedCandidate = selectedOffer(candidateValue, candidateUrl);
  const primaryAmount = eventOfferPriceAmount(selected?.offer?.price);
  const candidateAmount = eventOfferPriceAmount(selectedCandidate?.offer?.price);
  if (!selected || !selectedCandidate || !Number.isFinite(primaryAmount)
    || !Number.isFinite(candidateAmount) || primaryAmount !== candidateAmount) {
    return primaryValue;
  }

  const mergedOffer = { ...selected.offer };
  let changed = false;
  for (const field of OFFER_METADATA_FIELDS) {
    if (normalizedOfferField(field, mergedOffer[field], primaryUrl)) continue;
    if (!candidateMetadata[field]) continue;
    mergedOffer[field] = candidateMetadata[field];
    changed = true;
  }
  if (!changed) return primaryValue;
  const mergedEntries = primaryEntries.map((entry) => (entry === selected.offer ? mergedOffer : entry));
  return Array.isArray(primaryValue) ? mergedEntries : mergedEntries[0];
}

/** Return the first usable image URL from schema.org Image/Object/array forms. */
export function firstEventImageUrl(value, baseUrl) {
  const entries = Array.isArray(value) ? value : [value];
  for (const entry of entries) {
    const raw = typeof entry === 'string'
      ? entry
      : entry?.url || entry?.contentUrl || entry?.thumbnailUrl || entry?.src || entry?.imageUrl || entry?.href;
    const url = absoluteHttpUrl(raw, baseUrl);
    if (url) return url;
  }
  return undefined;
}

/**
 * Normalize schema.org organizer/performer values while preserving the source
 * entity type and URL when present. A singular source value stays singular;
 * arrays stay arrays so the dataset does not invent cardinality. The event
 * page URL is discarded when an older crawl persisted it as an entity URL. An
 * entry with an email address or a phone number is a contact, not a name.
 */
export function normalizeEventPeople(value, baseUrl, eventPageUrl) {
  if (value === undefined || value === null) return undefined;
  const inputWasArray = Array.isArray(value);
  const entries = inputWasArray ? value : [value];
  const eventPageIdentity = pageUrlIdentity(eventPageUrl, baseUrl);
  const seen = new Set();
  const people = [];

  for (const entry of entries) {
    const rawName = typeof entry === 'string' ? entry : entry?.name;
    const name = typeof rawName === 'string' ? rawName.replace(/\s+/g, ' ').trim() : '';
    if (!name || hasContactDetails(name)) continue;
    const sourceUrl = absoluteHttpUrl(typeof entry === 'object' ? entry?.url : undefined, baseUrl);
    const url = sourceUrl && pageUrlIdentity(sourceUrl, baseUrl) !== eventPageIdentity ? sourceUrl : undefined;
    const key = `${name.toLowerCase()}|${url || ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const type = typeof entry === 'object' ? sourceType(entry?.['@type']) : undefined;
    people.push({
      ...(type ? { '@type': type } : {}),
      name,
      ...(url ? { url } : {}),
      ...(entry?.credited === true ? { credited: true } : {}),
    });
  }

  if (!people.length) return undefined;
  return inputWasArray ? people : people[0];
}

/** Normalize only source-named event people; a catalog is not the event host. */
export function fillEventPeopleDefaults(event, source = {}) {
  const baseUrl = absoluteHttpUrl(event?.url, source?.homepage)
    || absoluteHttpUrl(source?.homepage)
    || 'https://frontaliereticino.ch';
  const organizer = normalizeEventPeople(event?.organizer, baseUrl, event?.url);
  const performer = normalizeEventPeople(event?.performer, baseUrl, event?.url);
  const { organizer: _organizer, performer: _performer, ...rest } = event;
  return {
    ...rest,
    ...(organizer ? { organizer } : {}),
    ...(performer ? { performer } : {}),
  };
}

const ADDRESS_NAME_STOPWORDS = new Set(['de', 'du', 'des', 'la', 'le', 'les', 'd', 'l']);
const ADDRESS_TOKEN_ALIASES = Object.freeze({
  av: 'avenue',
  ave: 'avenue',
  bd: 'boulevard',
  rte: 'route',
  ch: 'chemin',
  pl: 'place',
  str: 'strasse',
  strasse: 'strasse',
});

function comparisonToken(value) {
  const token = String(value).normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
  return ADDRESS_TOKEN_ALIASES[token] || token;
}

function nameTokens(value) {
  const text = String(value ?? '');
  const tokens = [];
  for (const match of text.matchAll(/[\p{L}\p{N}]+/gu)) {
    const key = comparisonToken(match[0]);
    if (key && !ADDRESS_NAME_STOPWORDS.has(key)) tokens.push({ key, start: match.index });
  }
  return tokens;
}

const foldName = (value) => nameTokens(value).map(({ key }) => key).join(' ');

function nameWithoutAddress(name, addressParts) {
  const nameText = String(name ?? '');
  const tokens = nameTokens(nameText);
  const folded = tokens.map(({ key }) => key);
  for (const part of addressParts) {
    const addressTokens = nameTokens(part).map(({ key }) => key);
    if (!addressTokens.length || addressTokens.length > folded.length) continue;
    const suffixStart = folded.length - addressTokens.length;
    if (!addressTokens.every((token, index) => folded[suffixStart + index] === token)) continue;
    if (suffixStart === 0) return '';
    return nameText.slice(0, tokens[suffixStart].start).replace(/[\s,;:–—-]+$/u, '').trim();
  }
  return nameText;
}

function cleanEntities(value, addressParts, droppedNames = []) {
  if (value === undefined || value === null) return undefined;
  const wasArray = Array.isArray(value);
  const cleaned = (wasArray ? value : [value]).flatMap((entity) => {
    const name = nameWithoutAddress(entity?.name, addressParts);
    if (!name || droppedNames.includes(foldName(name))) return [];
    return [name === entity.name ? entity : { ...entity, name }];
  });
  if (!cleaned.length) return undefined;
  return wasArray ? cleaned : cleaned[0];
}

/**
 * Remove addresses from the people of an event. Records already carry them:
 * the crawlers stamped the venue as performer ("Fiescheralp 4") and agendas
 * concatenate the address to the organizer ("Schweizer Skischule Fiesch
 * Fiescheralp 4"). Only the address the event itself states counts: a name
 * like "Maroon 5" reads as one but has no such evidence. A venue without
 * digits is a place name, so it may organize its own show, not perform in it.
 */
export function withoutAddressPeople(event, source = {}) {
  const venue = foldName(event?.venue);
  const street = foldName(event?.address?.street);
  const locality = foldName(event?.address?.locality);
  const addressParts = [
    street && locality ? `${street} ${locality}` : '',
    street,
    /\d/.test(venue) ? venue : '',
  ].filter(Boolean);
  const organizer = cleanEntities(event?.organizer, addressParts);
  const performer = cleanEntities(event?.performer, addressParts, [
    venue,
    foldName(source?.label),
    foldName(event?.sourceName),
  ].filter(Boolean));
  const { organizer: _organizer, performer: _performer, ...rest } = event;
  return {
    ...rest,
    ...(organizer ? { organizer } : {}),
    ...(performer ? { performer } : {}),
  };
}

const CATALOG_ORGANIZERS = ['guidle', 'myswitzerland', 'my switzerland', 'ticketcorner', 'ticket corner'];

function performerPlaceNames(event) {
  return [event?.comune, event?.placeName, event?.venue, event?.address?.locality];
}

/** Keep source performer entries that do not match the event's own location or catalogue. */
export function withoutFalseEventPerformers(event, source = {}) {
  const { performer, ...rest } = event;
  if (performer == null) return rest;
  const canton = String(event.canton || event.address?.region || '').trim().toUpperCase();
  const cantonNames = canton ? ['it', 'en', 'de', 'fr'].map((locale) => getCantonLabel(canton, locale)) : [];
  const excludedNames = new Set([
    ...performerPlaceNames(event),
    event.address?.street,
    canton,
    ...cantonNames,
    source.label,
    event.sourceName,
    event.sourceKey,
  ].map(foldName).filter(Boolean));
  const isArray = Array.isArray(performer);
  const performers = (isArray ? performer : [performer]).filter((entry) => {
    const name = typeof entry === 'string' ? entry : entry?.name;
    return typeof name === 'string'
      && (name.match(/\p{L}/gu)?.length ?? 0) >= 4
      && name !== name.toLowerCase()
      && !excludedNames.has(foldName(name));
  });
  return performers.length ? { ...rest, performer: isArray ? performers : performers[0] } : rest;
}

/** Remove catalogue brands and place names from public event people. */
export function withoutPlaceholderEventPeople(event, source, cantonNames = []) {
  const cleaned = withoutAddressPeople(event, source);
  const { organizer, performer, ...rest } = cleaned;
  // Older records carry the agenda we read ("Tio.ch Agenda") as the host.
  const publicOrganizer = cleanEntities(organizer, [], [...CATALOG_ORGANIZERS, foldName(source?.label)]);
  const publicPerformer = cleanEntities(performer, [], [
    ...performerPlaceNames(event), ...cantonNames,
  ].map(foldName).filter(Boolean));
  return {
    ...rest,
    ...(publicOrganizer ? { organizer: publicOrganizer } : {}),
    ...(publicPerformer ? { performer: publicPerformer } : {}),
  };
}


/** Return true only when every normalized named entity has a usable URL. */
export function hasCompleteEventPeopleUrls(value) {
  if (value === undefined || value === null) return false;
  const entries = Array.isArray(value) ? value : [value];
  return entries.length > 0 && entries.every((entry) => typeof entry?.url === 'string' && /^https?:\/\//i.test(entry.url));
}

function eventPersonNameKey(value) {
  return typeof value?.name === 'string' ? value.name.replace(/\s+/g, ' ').trim().toLowerCase() : '';
}

/** Merge source-backed URLs into matching primary people without dropping entries. */
export function mergeEventPeopleUrls(primary, candidate) {
  if (primary === undefined || primary === null) return candidate;
  if (candidate === undefined || candidate === null) return primary;
  const primaryWasArray = Array.isArray(primary);
  const primaryEntries = primaryWasArray ? primary : [primary];
  const candidateEntries = Array.isArray(candidate) ? candidate : [candidate];
  const merged = primaryEntries.map((entry) => (
    entry && typeof entry === 'object' ? { ...entry } : entry
  ));

  for (const candidateEntry of candidateEntries) {
    const candidateName = eventPersonNameKey(candidateEntry);
    if (!candidateName || typeof candidateEntry?.url !== 'string') continue;
    const index = merged.findIndex((entry) => eventPersonNameKey(entry) === candidateName);
    if (index < 0) continue;
    const current = merged[index];
    if (current && typeof current === 'object' && !current.url) {
      merged[index] = { ...current, url: candidateEntry.url };
    }
  }

  return primaryWasArray ? merged : merged[0];
}

function sourceText(value) {
  return cleanEventText(value);
}

function sourceEntityName(value) {
  const name = sourceText(value)
    .replace(/^[\s:;,.()\[\]{}"“”„«»'‘’-]+|[\s,;:.()\[\]{}"“”„«»'‘’-]+$/g, '')
    .trim();
  if (!name || name.length > 160) return undefined;
  // The broad "Mit/Con/With/Avec" patterns below are deliberately limited to
  // proper-looking names. Never turn a sentence fragment into a performer.
  if (/^(?:der|die|das|dem|den|des|ein|eine|einem|einer|eines|il|la|le|les|un|une|des|du|the|a|an|this|that|elementen|elementi|éléments?)\b/i.test(name)) {
    return undefined;
  }
  if (!/^[A-ZÀ-ÖØ-Þ]/u.test(name)) return undefined;
  return name;
}

function firstCaptured(text, patterns) {
  for (const pattern of patterns) {
    const match = pattern.exec(text);
    if (!match) continue;
    const name = sourceEntityName(match[1]);
    if (name) return name;
  }
  return undefined;
}

/** "Main act Nora Muster": the billing before the name is not part of it. */
const BILLING_RE = /^(?:main\s?act|special\s+guests?|ospit[ei]\s+special[ei]|invitée?s?\s+spéciale?s?)\s*:?\s+(?=\p{Lu})/iu;

function splitPerformerNames(value) {
  const raw = sourceEntityName(value)?.replace(BILLING_RE, '');
  if (!raw) return [];
  const parts = raw
    .split(/\s*,\s*|\s+(?:und|and|e|et)\s+|\s*&\s*/iu)
    .map((part) => sourceEntityName(part))
    .filter(Boolean);
  return parts.length > 1 ? parts : [raw];
}

// With the initials before it: "B. Muster" in "Anna B. Muster", "S.K.Muster".
const PERFORMER_NAME_TOKEN = String.raw`(?:\p{Lu}\.\s?)*\p{Lu}[\p{L}\p{M}'’\-]*`;
const PERFORMER_NAME = String.raw`${PERFORMER_NAME_TOKEN}(?:\s+${PERFORMER_NAME_TOKEN}){0,2}`;
const PERFORMER_PERSON_NAME = String.raw`${PERFORMER_NAME_TOKEN}(?:\s+${PERFORMER_NAME_TOKEN}){1,3}`;
const PERFORMER_GROUP_NAME_RE = /\b(?:string\s+quartet|trio|quartet|quartett|quartetto|ensemble|orchestra|orchester|band|duo)\s*$/iu;
const PERFORMANCE_CATEGORY_RE = /\b(?:music[\s-]?event|music(?:al)?|musik|musique|musica|pop|jazz|rock|rap|hip[\s-]?hop|cantautor[ei]|singer[\s-]?songwriter|liedermacher|chanson|concert|konzert|cabaret|kabarett)\b/iu;
const SOLO_PERFORMER_CATEGORY_RE = /\b(?:music[\s-]?event|altri\s+musica(?:le)?|altre?\s+musiche?|other\s+music|autres?\s+musiques?|(?:andere|sonstige)\s+musik)\b/iu;
const PERFORMER_TITLE_RESERVED_PHRASE_RE = /\bopen\s+air\b/iu;
const PERFORMER_TITLE_RESERVED_WORD_RE = /^(?:music(?:al)?|musik|musique|musica|concert|konzert|concerto|festival|fest|gala|show|event|evento|veranstaltung|abend|evening|soiree|soirée|serata|party|opera|oper|operette|cabaret|kabarett|jazz|pop|rock|rap|hip[\s-]?hop|cantautor[ei]|singer[\s-]?songwriter|liedermacher|chanson|dance|tanz|ballet|ballett|theater|theatre|fair|fiera|foire|messe|exhibition|ausstellung|exposition|conference|konferenz|summit|award(?:s)?|prize|preis)$/iu;

function isCapitalizedPerformerName(value) {
  const name = sourceEntityName(value);
  if (!name) return false;
  return name.split(/\s+/u).every((token) => (
    /^(?:and|und|e|et|de|del|della|di|da|du|der|den|van|von|la|le|al|bin|ibn|of)$/iu.test(token)
    || /^\p{Lu}/u.test(token)
  ));
}

function isSpecificPerformerTitle(value) {
  const name = sourceEntityName(value);
  return Boolean(name)
    && isCapitalizedPerformerName(name)
    && !PERFORMER_TITLE_RESERVED_PHRASE_RE.test(name)
    && !name.split(/\s+/u).some((token) => PERFORMER_TITLE_RESERVED_WORD_RE.test(token));
}

function collectCapturedNames(text, patterns) {
  const names = [];
  for (const pattern of patterns) {
    const flags = pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`;
    const expression = new RegExp(pattern.source, flags);
    let match;
    while ((match = expression.exec(text))) {
      const captured = sourceEntityName(match[1]?.replace(/\s+(?:und|and|e|et)$/iu, ''));
      if (captured) {
        for (const name of splitPerformerNames(captured)) {
          if (isCapitalizedPerformerName(name)) names.push(name);
        }
      }
      if (match[0].length === 0) expression.lastIndex += 1;
    }
  }
  const unique = new Map();
  for (const name of names) {
    const key = name.toLocaleLowerCase();
    if (!unique.has(key)) unique.set(key, name);
  }
  return [...unique.values()];
}

function performerEntities(names, forceGroup = false, credited = new Set()) {
  return names.map((name) => ({
    ...((forceGroup || PERFORMER_GROUP_NAME_RE.test(name)) ? { '@type': 'PerformingGroup' } : {}),
    name,
    ...(credited.has(name) ? { credited: true } : {}),
  }));
}

function performerValue(names, forceGroup = false, credited = undefined) {
  const entities = performerEntities(names, forceGroup, credited);
  if (!entities.length) return undefined;
  return entities.length === 1 ? entities[0] : entities;
}

/** Stands for a line break of the source: a name never continues on the next line. */
const LINE_MARK = '\uE000';
const LINE_BREAK_TAG_RE = /<(?:br|\/?(?:p|div|li|ul|ol|h[1-6]|table|tr|td|th|dl|dt|dd|section|article|header|footer|blockquote))\b[^>]*>/giu;
const ORGANIZER_NAME = String.raw`([^${LINE_MARK}]+?)(?=Mitwirkende(?:\s+und\s+Zusatzinformationen)?\s*:|[.!?](?:\s|$)|${LINE_MARK}|$)`;
const ORGANIZER_NAME_WORD = String.raw`(?:St\.|\p{Lu}[\p{L}\p{M}\p{N}'’&-]*)`;
/** After an article a name needs two capitalized words: "dal Comune" alone names nobody. */
const ORGANIZER_NAME_AFTER_ARTICLE = String.raw`(${ORGANIZER_NAME_WORD}(?:\s+(?:(?:di|del|dello|della|dei|degli|delle|de|du|des|für|zu|zur|zum|e|et|und|&)\s+|(?:dell|d|l)['’])?${ORGANIZER_NAME_WORD})+)`;

const ORGANIZER_PATTERNS = [
  // The explicit label wins over "presented by", which may name a brand.
  new RegExp(String.raw`(?<!\p{L})(?:veranstalter(?:in)?|organisator(?:in)?|organizzat(?:ore|rice)|organisat(?:eur|rice)|organi[sz]er)\s*:\s*(?:${LINE_MARK}\s*)*${ORGANIZER_NAME}`, 'iu'),
  new RegExp(String.raw`(?<!\p{L})(?:präsentiert|presentiert)\s+von\s+${ORGANIZER_NAME}`, 'iu'),
  new RegExp(String.raw`(?<!\p{L})(?:presentat[oaie]|présent(?:é|ée|és|ées))\s+(?:da|par)\s+${ORGANIZER_NAME}`, 'iu'),
  new RegExp(String.raw`(?<!\p{L})(?:presented|organ(?:ized|ised)|organizzat[oaie]|organis(?:iert|é|ée|és|ées))\s+(?:by|da|par|von)\s+${ORGANIZER_NAME}`, 'iu'),
  new RegExp(String.raw`(?<!\p{L})[Oo]rganizzat[oaie]\s+(?:da(?:l|llo|lla|i|gli|lle)\s+|dall['’])${ORGANIZER_NAME_AFTER_ARTICLE}`, 'u'),
  new RegExp(String.raw`(?<!\p{L})(?:[Oo]rganisiert|[Vv]eranstaltet)\s+(?:von\s+(?:der|dem|den)|vom|durch(?:\s+(?:die|den|das))?)\s+${ORGANIZER_NAME_AFTER_ARTICLE}`, 'u'),
  new RegExp(String.raw`(?<!\p{L})[Oo]rganis(?:é|ée|és|ées)\s+par\s+(?:l[ae]s?\s+|l['’])${ORGANIZER_NAME_AFTER_ARTICLE}`, 'u'),
];

/** What a source prints after the organizer on the same line, when the line breaks were lost. */
const ORGANIZER_TRAILER_RE = /\s*(?:(?:Links?|Note|Mitwirkende)\s*:|https?:\/\/|www\.|(?<=\p{Ll}{3})\.(?=\p{Lu}\p{Ll}|$)).*$/u;
/** The name ran into the programme of the evening: where it ended is unknown. */
const SHOW_DETAILS_RE = /(?:Türöffnung|Einlass|Beginn|Doors|Support(?:s|\s?Act)?|Altersbeschränkung)\s*:/u;
/** Cut in the middle of a sentence, or the contact person of the organizer. */
const NOT_AN_ORGANIZER_RE = /\s(?:des|der|die|das|den|dem|du|de|im|in|am|und|et|e|mit|con|avec)$|^(?:Herr|Frau|Mme|Madame|Monsieur|Signora|Signor|Sig\.(?:ra)?)\s/u;
/** Texts of the source's own page that ended up in the field. */
const PAGE_TEXT_ORGANIZERS = ['modifications pour le site', 'klicken sie hier'];

/** The organizer's name without what follows it, or undefined when it is not one. */
export function cleanOrganizerName(value) {
  const name = String(value ?? '').replace(ORGANIZER_TRAILER_RE, '').replace(/[\s,;:/]+$/u, '').replace(/\s+statt$/u, '');
  if (!name || SHOW_DETAILS_RE.test(name) || NOT_AN_ORGANIZER_RE.test(name)) return undefined;
  const folded = foldName(name);
  return CATALOG_ORGANIZERS.includes(folded) || PAGE_TEXT_ORGANIZERS.some((text) => folded.startsWith(foldName(text)))
    ? undefined
    : name;
}

/**
 * MySwitzerland rows of 2026 took the contact block of the page for the
 * organizer and gave it the address of that same page: street names, ticket
 * desks and contact persons. The source never called any of them an organizer.
 */
function isPageContact(event, entry) {
  return event.sourceKey === 'myswitzerland' && /^https:\/\/www\.myswitzerland\.com\//u.test(entry?.url || '');
}

/** Drop from a record the organizers that are not one, and what is glued to the others. */
export function withCleanOrganizer(event) {
  if (event?.organizer == null) return event;
  const { organizer, ...rest } = event;
  const isArray = Array.isArray(organizer);
  const kept = (isArray ? organizer : [organizer]).flatMap((entry) => {
    const isText = typeof entry === 'string';
    const name = cleanOrganizerName(isText ? entry : entry?.name);
    if (!name || isPageContact(event, entry)) return [];
    return [isText ? name : name === entry.name ? entry : { ...entry, name }];
  });
  return kept.length ? { ...rest, organizer: isArray ? kept : kept[0] } : rest;
}

/** The source introduces these names itself, so they need no other evidence. */
const CREDITED_PERFORMER_PATTERNS = [
  /(?:Mitwirkende(?:\s+und\s+Zusatzinformationen)?|\bInterpreti)\s*:\s*([^.!?]+?)(?=$|[.!?](?:\s|$)|\b(?:Treffpunkt|Ort|Location|Lieu|Luogo)\s*:)/iu,
  /\bGestaltet\s+wird\s+(?:der|die|das)\s+.+?\s+von\s+([^.!?]+?)(?=[.!?](?:\s|$)|$)/iu,
  /\bvon\s+und\s+mit\s+([^.!?]+?)(?=[.!?](?:\s|$)|$)/iu,
  /\b(?:di\s+e\s+con|de\s+et\s+avec)\s+([A-ZÀ-ÖØ-Þ][^.!?]{1,120}?)(?=[.!?](?:\s|$)|$)/iu,
];

const PERFORMER_PATTERNS = [
  /\b(?:mit|con|avec|with|featuring|feat\.?)\s+[«“„"']([^.!?«„"']{1,120}?)(?:[»”"']|(?=[.!?](?:\s|$)|$))/iu,
  ...CREDITED_PERFORMER_PATTERNS,
  new RegExp(String.raw`\b(${PERFORMER_NAME}(?:\s+(?:und|and|e|et)\s+${PERFORMER_NAME}){1,3})\s+(?:greifen|spielen|musizieren|singen|performen|adattano|adapts?|play(?:s|ed|ing)?|perform(?:s|ed|ing)?|sing(?:s|ing)?|joue(?:nt)?|suon(?:a|ano)|interpret(?:a|ano|an))\b`, 'gu'),
  new RegExp(String.raw`\b(?:[Tt]rio|[Qq]uartet|[Qq]uartett|[Qq]uartetto|[Ee]nsemble|[Bb]and|[Oo]rchestra|[Oo]rchester)\b[^.!?]{0,80}?\b(?:[Bb]rings\s+together|[Ii]s\s+made\s+up\s+of|[Cc]onsists\s+of|[Cc]omprises|[Ii]ncludes|[Gg]athers|[Bb]esteht\s+aus|[Bb]ringt\s+.+?\s+zusammen|[Rr]éunit|[Rr]eunit|[Rr]iunisce|[Cc]omprend|[Cc]omprende)\s+(${PERFORMER_NAME}(?:\s*,\s*${PERFORMER_NAME})*(?:\s+(?:and|und|e|et)\s+${PERFORMER_NAME}){0,3})`, 'gu'),
  new RegExp(String.raw`\b(?:[Mm]usic(?:al)?|[Mm]usik|[Mm]usique|[Mm]usica|[Pp]op|[Jj]azz|[Rr]ock|[Cc]oncert|[Kk]onzert|[Cc]abaret|[Kk]abarett|[Ee]vent|[Ee]vento|[Aa]ppuntamento|[Vv]eranstaltung|[Éé]vénement|[Ee]venement|[Rr]endez-vous)[\p{L}\p{M}\s-]{0,48}?\b(?:[Pp]resents|[Pp]resented|[Ff]eatures|[Pp]räsentiert|[Pp]resentiert|[Pp]resenta|[Pp]résente)\s+(${PERFORMER_NAME})\b`, 'gu'),
  new RegExp(String.raw`\b(?:[Cc]antante|[Cc]hitarrista|[Ff]licornista|[Ff]licorniste|[Ff]lugelhorn|[Ff]lügelhorn|[Ff]lugelhornist|[Pp]ianista|[Mm]usicista|[Vv]iolinista|[Ss]inger|[Vv]ocalist|[Gg]uitarist|[Pp]ianist|[Mm]usician|[Aa]ctor|[Aa]ctress|[Pp]erformer|[Cc]hanteur|[Cc]hanteuse|[Gg]uitariste|[Mm]usicien|[Mm]usicienne|[Ss]änger(?:in)?|[Gg]itarrist(?:in)?|[Mm]usiker(?:in)?|[Kk]ünstler(?:in)?)[^,;.!?]{0,80}?\b(${PERFORMER_NAME})\b`, 'gu'),
  new RegExp(String.raw`\b(${PERFORMER_NAME}\s+(?:[Ss]tring\s+[Qq]uartet|[Tt]rio|[Qq]uartet|[Qq]uartett|[Qq]uartetto|[Ee]nsemble|[Oo]rchestra|[Oo]rchester|[Bb]and|[Dd]uo))\b`, 'gu'),
  /\b(?:mit|con|avec|with|featuring|feat\.?)\s+([A-ZÀ-ÖØ-Þ][^.!?]{1,120}?)(?=[.!?](?:\s|$)|$)/iu,
];

const TITLE_PERFORMER_PATTERNS = [
  /\b(?:präsentiert|presentiert|presented|presenta|présente)\s*:\s*(\p{Lu}[\p{L}\p{M}'’\-]*(?:\s+\p{Lu}[\p{L}\p{M}'’\-]*){1,4}(?:\s*(?:&|und|and|e|et)\s*\p{Lu}[\p{L}\p{M}'’\-]*(?:\s+\p{Lu}[\p{L}\p{M}'’\-]*){1,4})*)/iu,
  /\b(?:mit|con|avec|with|featuring|feat\.?)\s+[«“„"']([^.!?«„"']{1,120}?)(?:[»”"']|(?=[.!?](?:\s|$)|$))/iu,
  new RegExp(String.raw`\b(?:[Mm]it|[Cc]on|[Aa]vec|[Ww]ith|[Ff]eaturing|[Ff]eat\.?)\s+(${PERFORMER_NAME_TOKEN}(?:\s+${PERFORMER_NAME_TOKEN}){1,4}(?:\s*(?:&|und|and|e|et)\s*${PERFORMER_NAME_TOKEN}(?:\s+${PERFORMER_NAME_TOKEN}){1,4})*)`, 'u'),
];

/**
 * Extract only explicit source-language attribution phrases from event copy.
 * This is intentionally narrower than a generic named-entity recognizer:
 * venue, title and prose must never be promoted to organizer/performer just
 * because they contain a capitalized word.
 */
export function extractEventPeopleFromText(value, options = {}) {
  const text = sourceText(value);
  if (!text) return {};

  const lines = sourceText(String(value).replace(LINE_BREAK_TAG_RE, LINE_MARK));
  const organizerName = cleanOrganizerName(firstCaptured(lines, ORGANIZER_PATTERNS));
  const performerPatterns = options.includePerformer === false
    ? []
    : options.includePerformer === 'explicit'
      ? PERFORMER_PATTERNS.slice(0, -1)
      : PERFORMER_PATTERNS;
  const performerNames = collectCapturedNames(text, performerPatterns);
  const credited = new Set(performerPatterns.length ? collectCapturedNames(text, CREDITED_PERFORMER_PATTERNS) : []);
  return {
    ...(organizerName ? { organizer: { '@type': 'Organization', name: organizerName } } : {}),
    ...(performerNames.length ? { performer: performerValue(performerNames, false, credited) } : {}),
  };
}

/** Partners of the organizer: "… – In Kooperation mit Jazzclub Musterstadt". */
const PARTNER_CREDIT_RE = /(?:\b(?:in|en)\s+)?\b(?:Kooperation|Zusammenarbeit|Partnerschaft|collaborat?ion|collaborazione|cooperation|cooperazione|partnership|partenariat)\s+(?:mit|avec|con|with)\s+[^–—|:;(]*/giu;
/** "Trio con Brio Musterstadt": with a tempo marking, "con" belongs to the name of the group. */
const GROUP_CON_TEMPO_RE = new RegExp(String.raw`^\s*((?:Trio|Duo|Quartett?o?|Quintett?o?|Ensemble)\s+[Cc]on\s+(?:Anima|Brio|Fuoco|Grazia|Moto|Passione|Spirito)(?:\s+${PERFORMER_NAME})?)\s*(?:[–—-]\s+.+)?$`, 'u');
/** "Neustädter Lach- & Singgesellschaft": one word split by a suspended hyphen. */
const SUSPENDED_NAME = String.raw`${PERFORMER_NAME_TOKEN}(?:\s+${PERFORMER_NAME_TOKEN})+(?<=-)\s*(?:&|und)\s+${PERFORMER_NAME_TOKEN}`;

/**
 * Extract the deliberately stronger performer signal used by event titles.
 * Unquoted titles require at least two capitalized name tokens, so phrases
 * such as "Menschen mit Demenz" or "Klangmeditation mit Bergkristall" do
 * not become false performers merely because they contain "mit".
 */
export function extractEventPeopleFromTitle(value, options = {}) {
  const text = sourceText(value)?.replace(PARTNER_CREDIT_RE, ' ').trim();
  if (!text) return {};
  const groupConTempo = GROUP_CON_TEMPO_RE.exec(text)?.[1];
  if (groupConTempo) return { performer: performerValue([groupConTempo], true) };
  const explicitName = firstCaptured(text, TITLE_PERFORMER_PATTERNS);
  if (explicitName) return { performer: performerValue(splitPerformerNames(explicitName)) };
  const category = sourceText(options.category);
  if (!PERFORMANCE_CATEGORY_RE.test(category)) return {};

  const groupMatch = new RegExp(String.raw`^\s*(${PERFORMER_NAME}(?:\s+${PERFORMER_NAME_TOKEN}){0,1}\s+(?:[Ss]tring\s+[Qq]uartet|[Tt]rio|[Qq]uartet|[Qq]uartett|[Qq]uartetto|[Ee]nsemble|[Oo]rchestra|[Oo]rchester|[Bb]and|[Dd]uo))\s*$`, 'u').exec(text);
  if (groupMatch && isSpecificPerformerTitle(groupMatch[1])) return { performer: performerValue([groupMatch[1]], true) };

  const nameBeforeShow = new RegExp(String.raw`^\s*(${PERFORMER_PERSON_NAME})\s+[«“„"'][^.!?«„"']+[»”„"']\s*$`, 'u').exec(text)?.[1];
  if (nameBeforeShow && isSpecificPerformerTitle(nameBeforeShow)) return { performer: performerValue([nameBeforeShow]) };

  const suspendedName = new RegExp(String.raw`^\s*(${SUSPENDED_NAME})\s*(?:[–—-]\s+.+)?$`, 'u').exec(text)?.[1];
  if (suspendedName) return { performer: performerValue([suspendedName], true) };

  const nameBeforeSubtitle = new RegExp(String.raw`^\s*(${PERFORMER_PERSON_NAME})(?:\s+[–—-]\s+|[–—-]\s+(?!(?:&|und|and|et|e)\s)).+$`, 'u').exec(text)?.[1];
  if (nameBeforeSubtitle && isSpecificPerformerTitle(nameBeforeSubtitle)) return { performer: performerValue([nameBeforeSubtitle]) };

  const duoName = new RegExp(String.raw`^\s*(${PERFORMER_NAME}(?:\s+${PERFORMER_NAME_TOKEN}){0,1}\s*&\s*${PERFORMER_NAME}(?:\s+${PERFORMER_NAME_TOKEN}){0,1})\s*$`, 'u').exec(text)?.[1];
  if (duoName) {
    const names = splitPerformerNames(duoName);
    if (names.length === 2 && names.every(isSpecificPerformerTitle)) return { performer: performerValue(names) };
  }

  const personName = new RegExp(String.raw`^\s*(${PERFORMER_PERSON_NAME})\s*$`, 'u').exec(text)?.[1];
  // Standalone names need a source category that identifies a music act;
  // broad labels like "Music" also classify events titled "Open Air".
  return personName && SOLO_PERFORMER_CATEGORY_RE.test(category) && isSpecificPerformerTitle(personName)
    ? { performer: performerValue([personName]) }
    : {};
}

function htmlAttribute(tag, name) {
  const match = new RegExp(`\\b${name}\\s*=\\s*(["'])([\\s\\S]*?)\\1`, 'i').exec(tag);
  return match ? cleanEventText(match[2]) : undefined;
}

/** Read a source page's event image without trusting arbitrary body images. */
export function firstEventImageUrlFromHtml(html, baseUrl) {
  if (typeof html !== 'string' || !html) return undefined;
  for (const { raw: tag } of scanMarkupStartTags(html, 'meta')) {
    const property = htmlAttribute(tag, 'property') || htmlAttribute(tag, 'name');
    if (!/^(?:og:image|twitter:image(?::src)?)$/i.test(property || '')) continue;
    const image = firstEventImageUrl(htmlAttribute(tag, 'content'), baseUrl);
    if (image) return image;
  }

  // Some localized pages expose only an itemprop image rather than OpenGraph
  // metadata. It is still an event-scoped signal, unlike the first arbitrary
  // <img> on the page (which is often the site logo).
  const imageTags = html.match(/<(?:img|link)\b[^>]*>/gi) || [];
  for (const tag of imageTags) {
    if (!/\bitemprop\s*=\s*["']image["']/i.test(tag)) continue;
    const image = firstEventImageUrl(htmlAttribute(tag, 'content') || htmlAttribute(tag, 'src') || htmlAttribute(tag, 'href'), baseUrl);
    if (image) return image;
  }
  return undefined;
}

/** Return a value from a localized HTML key/value table or definition list. */
export function extractDetailTableValue(html, labels) {
  if (typeof html !== 'string' || !html || !Array.isArray(labels) || !labels.length) return undefined;
  const normalizedLabels = new Set(labels.map((label) => sourceText(label).toLowerCase()).filter(Boolean));
  if (!normalizedLabels.size) return undefined;

  const rowRe = /<tr\b[\s\S]*?<\/tr>/gi;
  let rowMatch;
  while ((rowMatch = rowRe.exec(html))) {
    const row = rowMatch[0];
    const labelMatch = /<th\b[^>]*>([\s\S]*?)<\/th>/i.exec(row);
    const valueMatch = /<td\b[^>]*>([\s\S]*?)<\/td>/i.exec(row);
    if (!labelMatch || !valueMatch) continue;
    if (!normalizedLabels.has(sourceText(labelMatch[1]).toLowerCase())) continue;
    return sourceText(valueMatch[1]) || undefined;
  }

  const definitionRe = /<dt\b[^>]*>([\s\S]*?)<\/dt>\s*<dd\b[^>]*>([\s\S]*?)<\/dd>/gi;
  let definitionMatch;
  while ((definitionMatch = definitionRe.exec(html))) {
    if (normalizedLabels.has(sourceText(definitionMatch[1]).toLowerCase())) {
      return sourceText(definitionMatch[2]) || undefined;
    }
  }
  return undefined;
}

function contactOrganizationName(value) {
  let name = sourceText(value);
  if (!name) return undefined;
  name = name.split(/\b(?:e-?mail|email|telefono|telefon|phone|tél|tel\.?|website|web)\b/i)[0].trim();
  const postal = /\b(?:CH[- ]?)?\d{4}\b/i.exec(name);
  if (postal) name = name.slice(0, postal.index).trim();
  // Contact blocks often continue with "Street 12" after the organization.
  name = name.replace(/\s+\S*[\p{L}]?(?:strasse|straße|street|weg|gasse|platz|via|route|rue|rue)\s+\d+[A-Za-z]?$/iu, '').trim();
  return sourceEntityName(name);
}

const CONTACT_LABELS = [
  'Contact address',
  'Kontaktadresse',
  'Indirizzo di contatto',
  'Adresse de contact',
  'Contatto',
  'Kontakt',
  'Contact',
];

/** Extract the named organization from a source page's dedicated contact block. */
export function extractDetailContactName(html) {
  if (typeof html !== 'string' || !html) return undefined;
  const tableValue = extractDetailTableValue(html, CONTACT_LABELS);
  const fromTable = contactOrganizationName(tableValue);
  if (fromTable) return fromTable;

  const headingRe = /<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi;
  let heading;
  while ((heading = headingRe.exec(html))) {
    const label = sourceText(heading[2]).toLowerCase();
    if (!/^(?:contatto|kontakt|contact|contact address|kontaktadresse|indirizzo di contatto|adresse de contact)\s*:?[.!]?$/i.test(label)) continue;
    const rest = html.slice(heading.index + heading[0].length);
    const nextHeading = /<h[1-6]\b/i.exec(rest);
    const block = nextHeading ? rest.slice(0, nextHeading.index) : rest.slice(0, 2400);
    if (!/\b\d{4}\b|@|\b(?:tel\.?|telefon|phone|website|web)\b|https?:\/\/|www\./i.test(sourceText(block))) continue;
    const name = contactOrganizationName(block);
    if (name) return name;
  }
  return undefined;
}
