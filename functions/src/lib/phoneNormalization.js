/**
 * Canonical contact values shared by the portal runner and the owner's
 * browser extension.
 *
 * Phone numbers are stored as international values when the source provides a
 * country prefix. The visible grouping is deliberately applied only at the
 * form boundary: portals with a separate prefix control receive the national
 * part, while a single input receives a readable international value.
 *
 * ITU calling-code, trunk-prefix, and national mobile length specifications
 * incorporate the country catalogue derived from libphonenumber metadata via
 * strelov1/freehire (MIT license, internal/api/atsapply/phone_country.go).
 */

const PHONE_COUNTRIES = [
  { code: 'IT', dial: '39', labels: { it: 'Italia', de: 'Italien', fr: 'Italie', en: 'Italy' } },
  { code: 'CH', dial: '41', labels: { it: 'Svizzera', de: 'Schweiz', fr: 'Suisse', en: 'Switzerland' } },
  { code: 'DE', dial: '49', labels: { it: 'Germania', de: 'Deutschland', fr: 'Allemagne', en: 'Germany' } },
  { code: 'FR', dial: '33', labels: { it: 'Francia', de: 'Frankreich', fr: 'France', en: 'France' } },
  { code: 'AT', dial: '43', labels: { it: 'Austria', de: 'Österreich', fr: 'Autriche', en: 'Austria' } },
  { code: 'BE', dial: '32', labels: { it: 'Belgio', de: 'Belgien', fr: 'Belgique', en: 'Belgium' } },
  { code: 'ES', dial: '34', labels: { it: 'Spagna', de: 'Spanien', fr: 'Espagne', en: 'Spain' } },
  { code: 'GB', dial: '44', labels: { it: 'Regno Unito', de: 'Vereinigtes Königreich', fr: 'Royaume-Uni', en: 'United Kingdom' } },
  { code: 'NL', dial: '31', labels: { it: 'Paesi Bassi', de: 'Niederlande', fr: 'Pays-Bas', en: 'Netherlands' } },
  { code: 'PT', dial: '351', labels: { it: 'Portogallo', de: 'Portugal', fr: 'Portugal', en: 'Portugal' } },
];

/**
 * Full ITU calling codes with domestic trunk prefixes and valid national
 * lengths (libphonenumber metadata via strelov1/freehire, MIT).
 * Primary codes for shared prefixes (+1 -> US, +7 -> RU) are listed first so
 * dial-code-only lookups pick a deterministic representative.
 */
const ITU_PHONE_SPECS = [
  ['IT', '39', '', [9, 10]], ['CH', '41', '0', [9]], ['DE', '49', '0', [10, 11]],
  ['FR', '33', '0', [9]], ['AT', '43', '0', [7, 8, 9, 10, 11, 12, 13]],
  ['BE', '32', '0', [9]], ['ES', '34', '', [9]], ['GB', '44', '0', [10]],
  ['NL', '31', '0', [9, 11]], ['PT', '351', '', [9]],
  ['US', '1', '', [10]], ['CA', '1', '', [10]], ['DO', '1', '', [10]], ['PR', '1', '', [10]],
  ['RU', '7', '', [10]], ['KZ', '7', '', [10]],
  ['AD', '376', '', [6, 9]], ['AE', '971', '0', [9]], ['AL', '355', '0', [9]], ['AM', '374', '0', [8]],
  ['AO', '244', '', [9]], ['AR', '54', '0', [10, 11]], ['AU', '61', '0', [9]], ['AZ', '994', '0', [9]],
  ['BA', '387', '0', [8, 9]], ['BD', '880', '0', [10]], ['BG', '359', '0', [8, 9]], ['BH', '973', '', [8]],
  ['BN', '673', '', [7]], ['BO', '591', '0', [8]], ['BR', '55', '0', [10, 11]], ['BY', '375', '', [9]],
  ['CI', '225', '', [10]], ['CL', '56', '', [9]], ['CM', '237', '', [9]], ['CN', '86', '0', [11]],
  ['CO', '57', '0', [10]], ['CR', '506', '', [8]], ['CY', '357', '', [8]], ['CZ', '420', '', [9]],
  ['DK', '45', '', [8]], ['DZ', '213', '0', [9]], ['EC', '593', '0', [9]], ['EE', '372', '', [7, 8]],
  ['EG', '20', '0', [10]], ['ET', '251', '0', [9]], ['FI', '358', '0', [6, 7, 8, 9, 10]], ['GE', '995', '0', [9]],
  ['GH', '233', '0', [9]], ['GR', '30', '', [10]], ['GT', '502', '', [8]], ['HK', '852', '', [8]],
  ['HN', '504', '', [8]], ['HR', '385', '0', [8, 9]], ['HU', '36', '', [9]], ['ID', '62', '0', [9, 10, 11, 12]],
  ['IE', '353', '0', [9]], ['IL', '972', '0', [9]], ['IN', '91', '0', [10]], ['IQ', '964', '0', [10]],
  ['IR', '98', '0', [10]], ['IS', '354', '', [7, 9]], ['JO', '962', '0', [9]], ['JP', '81', '0', [10]],
  ['KE', '254', '0', [9]], ['KG', '996', '0', [9]], ['KH', '855', '0', [8, 9]], ['KR', '82', '0', [9, 10]],
  ['KW', '965', '', [8]], ['LA', '856', '0', [9, 10]], ['LB', '961', '0', [7, 8]], ['LI', '423', '0', [7, 9]],
  ['LK', '94', '0', [9]], ['LT', '370', '0', [8]], ['LU', '352', '', [9]], ['LV', '371', '', [8]],
  ['LY', '218', '0', [9]], ['MA', '212', '0', [9]], ['MC', '377', '0', [8, 9]], ['MD', '373', '0', [8]],
  ['ME', '382', '0', [8]], ['MK', '389', '0', [8]], ['MM', '95', '0', [7, 8, 9, 10]], ['MN', '976', '0', [8]],
  ['MO', '853', '', [8]], ['MT', '356', '', [8]], ['MU', '230', '', [8]], ['MX', '52', '', [10]],
  ['MY', '60', '0', [9, 10]], ['MZ', '258', '', [9]], ['NG', '234', '0', [10]], ['NI', '505', '', [8]],
  ['NO', '47', '', [8]], ['NP', '977', '0', [10]], ['NZ', '64', '0', [8, 9, 10]], ['OM', '968', '', [8]],
  ['PA', '507', '', [7, 8]], ['PE', '51', '0', [9]], ['PH', '63', '0', [10]], ['PK', '92', '0', [10]],
  ['PL', '48', '', [9]], ['PS', '970', '0', [9]], ['PY', '595', '0', [9]], ['QA', '974', '', [8]],
  ['RO', '40', '0', [9]], ['RS', '381', '0', [8, 9, 10]], ['RW', '250', '0', [9]], ['SA', '966', '0', [9]],
  ['SE', '46', '0', [9]], ['SG', '65', '', [8]], ['SI', '386', '0', [8]], ['SK', '421', '0', [9]],
  ['SM', '378', '', [8]], ['SN', '221', '', [9]], ['SV', '503', '', [8]], ['TH', '66', '0', [9]],
  ['TJ', '992', '', [9]], ['TM', '993', '0', [8]], ['TN', '216', '', [8]], ['TR', '90', '0', [10]],
  ['TW', '886', '0', [9]], ['TZ', '255', '0', [9]], ['UA', '380', '0', [9]], ['UG', '256', '0', [9]],
  ['UY', '598', '0', [8]], ['UZ', '998', '', [9]], ['VE', '58', '0', [10]], ['VN', '84', '0', [9]],
  ['XK', '383', '0', [8]], ['YE', '967', '0', [9]], ['ZA', '27', '0', [5, 6, 7, 8, 9]],
  ['ZM', '260', '0', [9]], ['ZW', '263', '0', [9]],
];

const fold = (value) => String(value ?? '')
  .normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '')
  .replace(/ß/g, 'ss')
  .toLowerCase()
  .replace(/[^a-z0-9+]+/g, ' ')
  .replace(/\s+/g, ' ')
  .trim();

const DISPLAY_NAMES = Object.fromEntries(
  ['it', 'de', 'fr', 'en'].map((locale) => [
    locale,
    typeof Intl !== 'undefined' && typeof Intl.DisplayNames === 'function'
      ? new Intl.DisplayNames([locale], { type: 'region' })
      : null,
  ]),
);

function intlLabelsFor(code, explicitLabels = null) {
  if (explicitLabels) return explicitLabels;
  const labels = {};
  for (const locale of ['it', 'de', 'fr', 'en']) {
    try {
      const name = DISPLAY_NAMES[locale]?.of(code);
      if (name && name !== code) labels[locale] = name;
    } catch {
      // Unsupported region tag in host ICU data: keep falling back to next locale/code.
    }
  }
  return labels;
}

const coreCountryByCode = new Map(PHONE_COUNTRIES.map((country) => [country.code, country]));
const ALL_PHONE_COUNTRIES = ITU_PHONE_COUNTRIES();

function ITU_PHONE_COUNTRIES() {
  return ITU_PHONE_SPECS.map(([code, dial, trunk, national]) => {
    const core = coreCountryByCode.get(code);
    const labels = intlLabelsFor(code, core?.labels || null);
    return { code, dial, trunk, national, labels, foldedNames: [...new Set(Object.values(labels).map(fold).filter(Boolean))] };
  });
}

const countryByCode = new Map(ALL_PHONE_COUNTRIES.map((country) => [country.code, country]));
const countryByDial = new Map();
for (const country of ALL_PHONE_COUNTRIES) {
  if (!countryByDial.has(country.dial)) countryByDial.set(country.dial, country);
}
const countriesByDialDesc = [...countryByDial.entries()].sort(([left], [right]) => right.length - left.length);

function countryFromDial(value) {
  const digits = String(value || '').replace(/\D/g, '');
  // Longest first prevents a short prefix from winning over a more specific
  // one (for example +351 versus +3, or +358 versus +35).
  return countriesByDialDesc.find(([dial]) => digits.startsWith(dial))?.[1] || null;
}

/** Return a compact international phone value, or a cleaned national value. */
export function normalizePhone(value) {
  const raw = String(value ?? '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
  if (!raw) return '';
  const international = raw.startsWith('+') || /^00(?:\s|[.(\-]?\d)/.test(raw);
  const digits = raw.replace(/\D/g, '');
  if (!digits) return '';
  if (international) return `+${raw.startsWith('+') ? digits : digits.replace(/^00/, '')}`;
  // A national number must not be assigned a country by guesswork. Keep its
  // separators readable; the country is supplied by a separate form control
  // when the portal has one.
  return raw.replace(/[^\d()./ +\-]/g, '').replace(/\s+/g, ' ').trim();
}

export function phoneCountryCode(value) {
  const normalized = normalizePhone(value);
  if (!normalized.startsWith('+')) return '';
  return countryFromDial(normalized.slice(1))?.code || '';
}

export function phoneDialCode(value) {
  const normalized = normalizePhone(value);
  if (!normalized.startsWith('+')) return '';
  return countryFromDial(normalized.slice(1))?.dial || '';
}

/** Match a country option or a location suffix against the core and full ITU catalogue. */
export function countryCodeOfLabel(value) {
  const raw = String(value ?? '').replace(/\s+/g, ' ').trim();
  const text = fold(raw);
  if (!text) return '';
  const hasToken = (name) => Boolean(name && (text === name || text.includes(` ${name} `) || text.startsWith(`${name} `) || text.endsWith(` ${name}`)));
  for (const country of PHONE_COUNTRIES) {
    const names = Object.values(country.labels).map(fold).filter((name) => name.length > 2);
    if (names.some(hasToken)) return country.code;
  }
  const isoToken = raw.match(/(?:^|\(|\[)\s*([A-Z]{2})(?:\s*(?:\)|\]|$)|\s*\(?\s*\+?\d{1,4}\s*\)?\s*$)/)?.[1]
    || (/^[a-z]{2}$/.test(text) ? text.toUpperCase() : '');
  if (isoToken && countryByCode.has(isoToken)) return isoToken;
  for (const country of ALL_PHONE_COUNTRIES) {
    if (coreCountryByCode.has(country.code)) continue;
    if (country.foldedNames.some((name) => name.length > 2 && hasToken(name))) {
      return country.code;
    }
  }
  for (const country of PHONE_COUNTRIES) {
    if (text === country.dial) return country.code;
    if (new RegExp(`(?:^|[ (\\[{: /\\-–—])\\+\\s*${country.dial}(?=$|[ )\\]}: /\\-–—])`).test(raw)) return country.code;
  }
  for (const [dial, country] of countriesByDialDesc) {
    if (coreCountryByCode.has(country.code)) continue;
    if (new RegExp(`(?:^|[ (\\[{: /\\-–—])\\+\\s*${dial}(?=$|[ )\\]}: /\\-–—])`).test(raw)) return country.code;
  }
  return '';
}

export function phoneCountryLabel(value, locale = 'it') {
  const country = countryByCode.get(phoneCountryCode(value));
  if (!country) return '';
  const language = String(locale || '').slice(0, 2).toLowerCase();
  return country.labels[language] || country.labels.it || country.labels.en || country.code;
}

export function countryLabelForCode(code, locale = 'it') {
  const country = countryByCode.get(String(code || '').trim().toUpperCase());
  if (!country) return '';
  const language = String(locale || '').slice(0, 2).toLowerCase();
  return country.labels[language] || country.labels.it || country.labels.en || country.code;
}

export function phoneNationalPart(value, prefix = '') {
  const normalized = normalizePhone(value);
  const dial = String(prefix || '').replace(/\D/g, '') || (normalized.startsWith('+') ? phoneDialCode(normalized) : '');
  const country = (dial && countryByDial.get(dial)) || (normalized.startsWith('+') ? countryByCode.get(phoneCountryCode(normalized)) : null);
  let digits = normalized.startsWith('+')
    ? normalized.slice(1).replace(/\D/g, '')
    : normalized.replace(/\D/g, '');
  if (normalized.startsWith('+') && dial && digits.startsWith(dial)) {
    digits = digits.slice(dial.length);
  }
  if (country?.trunk && digits.startsWith(country.trunk)
    && country.national.includes(digits.length - country.trunk.length)) {
    digits = digits.slice(country.trunk.length);
  }
  return digits;
}

function formatNationalPart(value, countryCode = '') {
  const digits = String(value || '').replace(/\D/g, '');
  if (!digits) return '';
  if (countryCode === 'IT' && digits.length === 10 && digits.startsWith('3')) return `${digits.slice(0, 3)} ${digits.slice(3)}`;
  if (countryCode === 'CH' && digits.length === 9) return `${digits.slice(0, 2)} ${digits.slice(2, 5)} ${digits.slice(5, 7)} ${digits.slice(7)}`;
  return digits;
}

/** Readable value for one input that contains both country prefix and number. */
export function formatInternationalPhone(value) {
  const normalized = normalizePhone(value);
  if (!normalized.startsWith('+')) return normalized;
  const country = countryFromDial(normalized.slice(1));
  if (!country) return normalized;
  const national = phoneNationalPart(normalized, country.dial);
  return `+${country.dial} ${formatNationalPart(national, country.code)}`.trim();
}

const DIGITS_ONLY_PATTERN_RE = /^(?:\^)?(?:\(\?:)?(?:(?:\[0-9\]|\\d)(?:\{\d+(?:,\d*)?\}|[*+?])?)+(?:\))?(?:\$)?$/;
const NUMERIC_ONLY_ERROR_RE = /\b(?:numeric(?:al)?(?:\s+(?:only|values?))?|only\s+(?:digits|numbers)|digits?\s+only|must\s+be\s+(?:numeric|digits|a\s+number)|enter\s+(?:only\s+)?(?:digits|numbers|numeric)|valori?\s+numerici|solo\s+(?:valori\s+numerici|cifre|numeri)|inserisc[ia]\s+solo\s+(?:valori\s+numerici|cifre|numeri)|nur\s+(?:ziffern|zahlen)|bitte\s+nur\s+(?:ziffern|zahlen)|numerisch(?:e\s+werte)?|uniquement\s+(?:des\s+)?chiffres|chiffres\s+uniquement|valeurs?\s+num[eé]riques?)\b/i;
const BARE_NUMERIC_ONLY_ERROR_RE = /^[*•\s]*(?:please\s+|per\s+favore\s+|bitte\s+|veuillez\s+)?(?:enter\s+|inserisc[ia]\s+|saisir\s+|eingeben\s+)?(?:only\s+|solo\s+|nur\s+|uniquement\s+(?:des\s+)?)?(?:(?:numeric(?:al)?(?:\s+(?:only|values?))?|digits?(?:\s+only)?|numbers?|valori?\s+numerici|cifre|numeri|ziffern|zahlen|numerisch(?:e\s+werte)?|chiffres(?:\s+uniquement)?|valeurs?\s+num[eé]riques?)|must\s+be\s+(?:numeric|digits|a\s+number)|(?:bitte\s+)?nur\s+(?:ziffern|zahlen)(?:\s+(?:eingeben|erlaubt))?)[.!\s]*$/i;
const PHONE_ERROR_TARGET_RE = /\b(?:phone|telephone|tel|telefon|t[ée]l[ée]phone|telefono|cellulare|mobile|natel|handy|n[°o]?\s*di\s*telefono|phone\s*number)\b/i;

/** Whether DOM hints or page validation errors require bare digits without spaces/formatting in a phone field. */
export function phoneFieldRequiresDigitsOnly(field = {}, errors = []) {
  const inputType = String(field?.inputType || '').trim().toLowerCase();
  if (inputType === 'number') return true;
  const inputMode = String(field?.inputMode || '').trim().toLowerCase();
  if (inputMode === 'numeric' || inputMode === 'decimal') return true;
  const pattern = String(field?.pattern || '').trim();
  if (pattern && DIGITS_ONLY_PATTERN_RE.test(pattern)) return true;

  const fieldError = String(field?.error || '').replace(/\s+/g, ' ').trim();
  const candidates = [
    ...(Array.isArray(errors) ? errors : []),
    ...(fieldError ? [fieldError] : []),
  ]
    .map((entry) => String(entry?.message || entry?.text || entry || '').replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  if (!candidates.length) return false;

  const labelTokens = String(field?.label || '')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((token) => token.length >= 4);
  const currentValue = String(field?.value || '').trim();
  const currentHasSpacing = /\s/.test(currentValue);

  return candidates.some((message) => {
    if (!NUMERIC_ONLY_ERROR_RE.test(message)) return false;
    if (fieldError && message === fieldError) return true;
    if (field?.invalid === true) return true;
    if (PHONE_ERROR_TARGET_RE.test(message)) return true;
    const lowered = message.toLowerCase();
    if (labelTokens.some((token) => lowered.includes(token))) return true;
    return currentHasSpacing && BARE_NUMERIC_ONLY_ERROR_RE.test(message);
  });
}

/** Value to type into a specific form control. */
export function formatPhoneForField(value, { countryPrefix = '', separateCountryCode = false, maxLength = 0, digitsOnly = false } = {}) {
  const normalized = normalizePhone(value);
  if (!normalized) return '';
  const prefix = String(countryPrefix || '').trim();
  if (separateCountryCode || prefix) {
    const code = countryByDial.get(prefix.replace(/\D/g, ''))?.code || phoneCountryCode(normalized);
    const nationalDigits = phoneNationalPart(normalized, prefix);
    if (digitsOnly) return nationalDigits;
    const national = formatNationalPart(nationalDigits, code);
    return maxLength > 0 && national.length > maxLength ? nationalDigits : national;
  }
  if (digitsOnly) return normalized.replace(/\D/g, '');
  const formatted = formatInternationalPhone(normalized);
  return maxLength > 0 && formatted.length > maxLength ? normalized : formatted;
}

export const PHONE_COUNTRY_CATALOGUE = PHONE_COUNTRIES.map((country) => ({
  code: country.code,
  dial: country.dial,
  labels: { ...country.labels },
}));
