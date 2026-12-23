/**
 * Private, deterministic CV profile projection.
 *
 * The browser never receives the CV bytes or the extracted text. This module
 * creates the owner-only `user_cv_profiles/{uid}` projection used by the
 * profile page and by the concierge matcher. Parsing is deliberately
 * conservative: a missing or scanned-document text layer produces
 * `needs_review` instead of invented candidate data.
 */

import { APPLICATION_INTENT_ACCOUNT_TOMBSTONES_COLLECTION } from './applicationIntentPrivacy.js';
import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';
import { randomUUID } from 'node:crypto';
import { getAdminDb } from './newsletterResendWebhookCore.js';
import { extractCvText, MAX_CV_SOURCE_BYTES } from './assistedApplicationAiDocuments.js';
import { detectCvFileType, ASSISTED_APPLICATION_STORAGE_BUCKET } from './assistedApplicationCvCheck.js';
import { ASSISTED_APPLICATION_ORDER_ID_RE, ASSISTED_APPLICATIONS_COLLECTION, hasAssistedApplicationConsent, canStartAssistedApplicationWork } from './assistedApplicationConstants.js';
import { CV_PROFILE_PARSER_VERSION } from './candidateCvProfileContract.js';

export { CV_PROFILE_PARSER_VERSION } from './candidateCvProfileContract.js';

const MAX_SEARCH_TEXT = 18_000;
const MAX_SKILLS = 40;
const MAX_EXPERIENCE_LINES = 12;
const MAX_PROFILE_CV_BYTES = 5 * 1024 * 1024;
const PROFILE_CV_PREFIX = 'candidate-cv-profiles';
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const SKILL_HEADING_RE = /^(?:skills?|core skills?|key skills?|digital skills?|technical skills?|technical competencies|core competencies|key competencies|professional competencies|competencies|skills and expertise|areas of expertise|expertise|competenze(?: tecniche| chiave| professionali)?|compétences?(?: techniques| clés| cles| informatiques)?|competences(?: techniques| cles| informatiques)?|kenntnisse|fachkenntnisse|informatikkenntnisse|fähigkeiten|fahigkeiten|kompetenzen)\s*:?$/i;
const EXPERIENCE_HEADING_RE = /^(?:esperienz[ae](?: lavorativ[ae])?(?: e)?(?: professional[ei])?|experience|work experience|professional experience|employment history|work history|professional background|career history|expérience professionnelle|berufserfahrung)\s*:?$/i;
const PROFILE_SECTION_HEADING_RE = /^(?:informazioni personali|dati personali|personal information|personal details|personal data|persönliche daten|donnees personnelles|données personnelles|résidence|residenza|domicilio|wohnort|wohnsitz|family members|family composition|familiari|composizione familiare|familienmitglieder|membres de la famille)\s*:?$/i;
const FAMILY_MEMBER_SECTION_RE = /^(?:family members|family composition|familiari|composizione familiare|familienmitglieder|membres de la famille)\s*:?$/i;
const PROFILE_FIELD_LABEL_RE = /^(?:age|età|âge|alter|date of birth|birth date|dob|data di nascita|nato il|nata il|date de naissance|geburtsdatum|gender|sex|sesso|genere|geschlecht|marital status|family situation|civil status|stato civile|situazione familiare|familienstand|état civil|situation familiale|frontaliere type|border worker permit|work permit|residence permit|permit type|permesso di lavoro|tipo di permesso|bewilligung|permis de travail|permit expiry|permit expiration|expiry date|valid until|scadenza permesso|scadenza del permesso|permesso valido fino al|gültig bis|date d’expiration du permis|expiration du permis|current residence|residential municipality|residence municipality|municipality of residence|comune di residenza|indirizzo di residenza|residential address|home address|residence|residenza|domicilio|wohnort|wohnsitz|adresse|address|number of children|number of kids|children count|children|kids|figli|numero di figli|enfants|kinder|household size|number of household members|number of family members|family members count|componenti del nucleo familiare|numero componenti nucleo familiare|membri della famiglia|household members|annual gross salary|gross annual salary|annual salary|salary per year|salary per annum|gross salary|salary|retribuzione annua lorda|retribuzione annuale lorda|stipendio lordo annuo|stipendio annuo|salario annuo|ral|bruttojahresgehalt|jahresgehalt|preferred language|preferred language for communication|lingua preferita|langue préférée|langue de préférence|bevorzugte sprache|preferred border crossing|preferred customs crossing|preferred frontier crossing|dogana preferita|passaggio di frontiera preferito|grenzübergang bevorzugt|poste-frontière préféré|workplace|work location|office location|luogo di lavoro|sede di lavoro|standort|lieu de travail)\s*[:：=]?\s*$/i;
const SECTION_HEADING_RE = /^(?:curriculum vitae|cv|profilo|profile|summary|professional summary|esperienza|esperienze|experience|work experience|professional experience|employment history|work history|professional background|career history|expérience professionnelle|berufserfahrung|competenze|skills|core skills|key skills|technical competencies|core competencies|key competencies|professional competencies|competencies|skills and expertise|areas of expertise|expertise|competenze tecniche|competenze chiave|competenze professionali|compétences|compétences techniques|compétences clés|compétences cles|compétences informatiques|competences techniques|competences cles|competences informatiques|kenntnisse|fachkenntnisse|informatikkenntnisse|fähigkeiten|fahigkeiten|kompetenzen|lingue|languages|langues|sprachen|formazione|education|éducation|ausbildung|istruzione|references|referenze)\s*:?$/i;
const ADDITIONAL_SECTION_HEADING_RE = /^(?:profilo professionale|capacità e competenze|capacita e competenze|certificazioni|certifications|certificates|zertifikate|certificats|trattamento dati|privacy|data protection|datenschutz|istruzione e formazione|education and training|contatti|contacts?|linkedin|linkedln)\s*:?$/i;
const PRIVACY_DECLARATION_RE = /^(?:autorizzo|acconsento)\b.*\btrattamento\b.*\bdati personali\b/i;
const CONTACT_RE = /(?:@|\+?\d[\d\s()./-]{6,})/;
const YEAR_RE = /(?:19|20)\d{2}/;
const STOP_LINE_RE = /^(?:curriculum vitae|cv|profilo|profile|esperienza|esperienze|experience|work experience|employment history|work history|competenze|skills|lingue|languages|langues|sprachen|formazione|education|éducation|ausbildung|istruzione|references|referenze)\s*:?[\s]*$/i;

function clean(value, max = 400) {
  return String(value || '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}
function linesOf(text) {
  return String(text || '')
    .split(/\r?\n|•|·|\|/)
    .map((line) => clean(line, 500))
    .filter(Boolean);
}
function unique(values, max = MAX_SKILLS) {
  const result = [];
  const seen = new Set();
  for (const value of values || []) {
    const item = clean(value, 100);
    const key = item.toLocaleLowerCase();
    if (!item || seen.has(key)) continue;
    seen.add(key);
    result.push(item);
    if (result.length >= max) break;
  }
  return result;
}

function isSectionBoundary(line) {
  return STOP_LINE_RE.test(line) || SECTION_HEADING_RE.test(line)
    || PROFILE_SECTION_HEADING_RE.test(line) || SKILL_HEADING_RE.test(line)
    || EXPERIENCE_HEADING_RE.test(line) || ADDITIONAL_SECTION_HEADING_RE.test(line) || PRIVACY_DECLARATION_RE.test(line);
}

function sectionLines(lines, headingPattern) {
  const start = lines.findIndex((line) => headingPattern.test(line));
  if (start < 0) return [];
  const result = [];
  for (let index = start + 1; index < lines.length; index += 1) {
    if (isSectionBoundary(lines[index])) break;
    result.push(lines[index]);
  }
  return result;
}

function emailFromText(text) {
  return String(text || '').match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i)?.[0]?.toLowerCase() || '';
}

function phoneFromText(text) {
  const candidate = String(text || '').match(/(?:\+|00)?\d[\d\s()./-]{7,}\d/);
  return clean(candidate?.[0] || '', 80);
}

function likelyName(lines) {
  for (const line of lines.slice(0, 8)) {
    if (CONTACT_RE.test(line) || STOP_LINE_RE.test(line) || SECTION_HEADING_RE.test(line) || SKILL_HEADING_RE.test(line)) continue;
    if (line.length < 3 || line.length > 90 || /\d/.test(line)) continue;
    const words = line.split(/\s+/);
    if (words.length >= 2 && words.length <= 5) return line;
  }
  return '';
}

function likelyHeadline(lines, name) {
  const rolePattern = /\b(?:developer|engineer|manager|analyst|designer|nurse|infermiere|infermiera|medico|accountant|contabile|technician|tecnico|operator|operaio|sales|marketing|recruiter|project|chef|cuoco|cameriere|driver|autista|warehouse|magazzin|architect|architetto|lawyer|avvoc|teacher|insegn|consultant|consulente|specialist|responsabile|assistant|assistente)\b/i;
  return lines.find((line) => line !== name && rolePattern.test(line) && line.length <= 140) || '';
}

function languageValues(lines) {
  const languageLines = sectionLines(lines, /^(?:lingue|languages|langues|sprachen)\s*:?$/i);
  const candidates = [
    [/\bdeutschkenntnis(?:se|sen)?\b/gi, 'deutsch'],
    [/\benglischkenntnis(?:se|sen)?\b/gi, 'englisch'],
    [/\bfranzösischkenntnis(?:se|sen)?\b/gi, 'französisch'],
    [/\bitalienischkenntnis(?:se|sen)?\b/gi, 'italienisch'],
    ...[
      'italiano', 'italian', 'italien', 'italienisch',
      'inglese', 'english', 'englisch', 'anglais',
      'tedesco', 'german', 'deutsch', 'allemand',
      'francese', 'french', 'français', 'französisch',
      'spagnolo', 'spanish', 'español', 'spanisch', 'espagnol',
      'portoghese', 'portuguese', 'português', 'portugiesisch',
    ].map((value) => [new RegExp('\\b' + value + '\\b', 'gi'), value]),
  ];
  // A PDF often keeps the heading and first entries on the same line.
  const inline = lines.findIndex((line) => /^(?:lingue|languages|langues|sprachen)\s*:\s*\S/i.test(line));
  if (!languageLines.length && inline >= 0) {
    languageLines.push(lines[inline].replace(/^[^:]+:\s*/, ''));
    const entryStart = new RegExp('^(?:' + candidates.map(([pattern]) => pattern.source).join('|') + ')', 'i');
    for (let index = inline + 1; index < lines.length; index += 1) {
      if (isSectionBoundary(lines[index]) || !entryStart.test(lines[index])) break;
      languageLines.push(lines[index]);
    }
  }
  const languageText = languageLines.join(' ');
  const found = [];
  for (const [pattern, language] of candidates) {
    for (const match of languageText.matchAll(pattern)) found.push({ index: match.index ?? 0, language });
  }
  found.sort((left, right) => left.index - right.index);
  const entries = languageLines.flatMap((line) => line.split(/[;,]/))
    .map((line) => clean(line, 120))
    .filter(Boolean);
  const entryHasKnownLanguage = (entry) => {
    let rest = entry;
    let foundLanguage = false;
    for (const [pattern] of candidates) {
      const matcher = new RegExp(pattern.source, 'gi');
      if (matcher.test(rest)) foundLanguage = true;
      rest = rest.replace(matcher, ' ');
    }
    rest = rest
      .replace(/\b(?:a1|a2|b1|b2|c1|c2|native|mother\s+tongue|fluent|fluency|fluente|fliessend|verhandlungssicher|courant|spoken|written|language|languages|level|livello|niveau|kenntnisse|conoscenza)\b/gi, ' ')
      .replace(/[\s()[\]{}:;,|/+\-–—.&]+/g, ' ')
      .trim();
    return foundLanguage && !rest;
  };
  return {
    values: unique(found.map((item) => item.language), 12),
    // Only claim a complete list when every readable entry names a language
    // from the parser's allowlist. Unknown entries keep absence unverified.
    explicitList: entries.length > 0 && entries.every(entryHasKnownLanguage),
  };
}

/** Read a value only when the CV labels it as that specific fact. */
function labelledValue(lines, labels) {
  const inline = new RegExp('^\\s*(?:' + labels + ')\\s*[:：=]\\s*(.+?)\\s*$', 'i');
  const spaced = new RegExp('^\\s*(?:' + labels + ')\\s+(.+?)\\s*$', 'i');
  const labelOnly = new RegExp('^\\s*(?:' + labels + ')\\s*[:：=]?\\s*$', 'i');

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const match = line.match(inline) || line.match(spaced);
    if (match?.[1]) return clean(match[1], 240);
    if (!labelOnly.test(line)) continue;
    const next = lines[index + 1] || '';
    if (!next || PROFILE_FIELD_LABEL_RE.test(next) || SECTION_HEADING_RE.test(next) || PROFILE_SECTION_HEADING_RE.test(next)) continue;
    return clean(next, 240);
  }
  return '';
}

function localeForLanguage(value) {
  const text = clean(value, 120).toLocaleLowerCase();
  if (/italian|italiano|italien|italienisch/.test(text)) return 'it';
  if (/english|inglese|englisch|anglais/.test(text)) return 'en';
  if (/german|tedesco|deutsch|allemand|tedesca/.test(text)) return 'de';
  if (/french|francese|français|französisch|francais/.test(text)) return 'fr';
  return '';
}

function preferredLanguageValue(lines) {
  const explicit = labelledValue(lines, 'preferred language|preferred language for communication|lingua preferita|langue préférée|langue de préférence|bevorzugte sprache');
  return explicit ? localeForLanguage(explicit) : '';
}

function utcDateFromParts(year, month, day) {
  const parsed = new Date(Date.UTC(year, month - 1, day));
  if (parsed.getUTCFullYear() !== year || parsed.getUTCMonth() !== month - 1 || parsed.getUTCDate() !== day) return null;
  return parsed;
}

function birthDateFromValue(value) {
  const text = clean(value, 120);
  const iso = text.match(/\b((?:19|20)\d{2})[-/.](\d{1,2})[-/.](\d{1,2})\b/);
  if (iso) return utcDateFromParts(Number(iso[1]), Number(iso[2]), Number(iso[3]));
  const european = text.match(/\b(\d{1,2})[./-](\d{1,2})[./-]((?:19|20)\d{2})\b/);
  if (european) return utcDateFromParts(Number(european[3]), Number(european[2]), Number(european[1]));
  return null;
}

function ageBracket(age) {
  if (!Number.isInteger(age) || age < 18 || age > 120) return '';
  if (age <= 25) return '18-25';
  if (age <= 35) return '26-35';
  if (age <= 45) return '36-45';
  if (age <= 55) return '46-55';
  if (age <= 65) return '56-65';
  return '65+';
}

function ageValue(lines, nowMs) {
  const explicitAge = labelledValue(lines, 'age|età|âge|alter');
  const explicitNumber = explicitAge.match(/^\s*(\d{1,3})(?:\s*(?:years?|yrs?|anni|ans|jahre)(?:\s+old)?)?\s*$/i);
  if (explicitNumber) return ageBracket(Number(explicitNumber[1]));

  const birthValue = explicitAge || labelledValue(lines, 'date of birth|birth date|dob|data di nascita|nato il|nata il|date de naissance|geburtsdatum');
  const birthDate = birthDateFromValue(birthValue);
  if (!birthDate || Number.isNaN(birthDate.getTime())) return '';
  const now = new Date(nowMs);
  let age = now.getUTCFullYear() - birthDate.getUTCFullYear();
  const beforeBirthday = now.getUTCMonth() < birthDate.getUTCMonth()
    || (now.getUTCMonth() === birthDate.getUTCMonth() && now.getUTCDate() < birthDate.getUTCDate());
  if (beforeBirthday) age -= 1;
  return ageBracket(age);
}

function genderValue(lines) {
  const value = labelledValue(lines, 'gender|sex|sesso|genere|geschlecht');
  const text = clean(value, 120).toLocaleLowerCase();
  if (/^(?:male|man|masculine|maschile|uomo|männlich|masculin|m)$/.test(text)) return 'male';
  if (/^(?:female|woman|feminine|femminile|donna|weiblich|féminin|f)$/.test(text)) return 'female';
  if (/^(?:other|altro|altra|non[- ]?binary|nonbinary|diverse|divers|non-binaire)$/.test(text)) return 'other';
  return '';
}

function familySituationValue(lines) {
  const value = labelledValue(lines, 'marital status|family situation|civil status|stato civile|situazione familiare|familienstand|état civil|situation familiale');
  const text = clean(value, 160).toLocaleLowerCase();
  if (/\b(?:not|never) (?:legally )?(?:married|divorced)\b|\bnot legally married\b|\bnon (?:sposat[oa]|coniugat[oa])\b/.test(text)) return '';
  if (/\b(?:single|unmarried|celibe|nubile|ledig|célibataire)\b/.test(text)) return 'single';
  if (/\b(?:married|sposat[oa]|coniugat[oa]|verheiratet|marié[ea])\b/.test(text)) return 'married';
  if (/\b(?:divorced|divorziat[oa]|geschieden|divorcé[ea])\b/.test(text)) return 'divorced';
  if (/\b(?:cohabiting|cohabitant|convivent[ei]|convivente|partenariat|eingetragene partnerschaft|union libre)\b/.test(text)) return 'cohabiting';
  return '';
}

function frontaliereTypeValue(lines) {
  const value = labelledValue(lines, 'frontaliere type|border worker permit|work permit|residence permit|permit type|permesso di lavoro|tipo di permesso|bewilligung|permis de travail');
  const text = clean(value, 160).toLocaleLowerCase();
  if (/\b(?:permit|permesso|bewilligung|permis)?\s*(?:type\s*)?g\b|grenzgängerbewilligung|permesso g/.test(text)) return 'permit-g';
  if (/\b(?:permit|permesso|bewilligung|permis)?\s*(?:type\s*)?b\b|permesso b/.test(text)) return 'permit-b';
  if (/\b(?:considering|in valutazione|sto valutando|à l'étude|noch unentschieden)\b/.test(text)) return 'considering';
  return '';
}

function isoDateValue(value) {
  const parsed = birthDateFromValue(value);
  if (!parsed || Number.isNaN(parsed.getTime())) return '';
  return parsed.toISOString().slice(0, 10);
}

function permitExpiryValue(lines) {
  const value = labelledValue(lines, 'permit expiry|permit expiration|expiry date|valid until|scadenza permesso|scadenza del permesso|permesso valido fino al|gültig bis|date d’expiration du permis|expiration du permis');
  return isoDateValue(value);
}

function municipalityValue(lines) {
  const address = labelledValue(lines, 'current residence|residential municipality|residence municipality|municipality of residence|comune di residenza|indirizzo di residenza|residential address|home address|residence|residenza|domicilio|wohnort|wohnsitz');
  if (!address) return '';
  const postal = address.match(/\b\d{4,5}\s+([^,;]+)/);
  if (postal?.[1]) return clean(postal[1].replace(/\s*\([A-Z]{1,3}\)\s*$/, ''), 120);
  const country = /^(?:italy|italia|switzerland|schweiz|suisse|svizzera|germany|deutschland|france|francia|austria)$/i;
  const parts = address.split(/[;,]/).map((part) => clean(part, 120)).filter(Boolean).reverse();
  for (const part of parts) {
    if (country.test(part)) continue;
    const candidate = part.replace(/\s*\([A-Z]{1,3}\)\s*$/, '').trim();
    if (!candidate || /\d/.test(candidate) || /\b(?:via|viale|piazza|strasse|straße|rue|route|street|road)\b/i.test(candidate)) continue;
    if (candidate.split(/\s+/).length <= 4) return candidate;
  }
  return '';
}

function countValue(lines, labels, maximum) {
  const value = labelledValue(lines, labels).toLocaleLowerCase();
  if (!value) return '';
  const numberWords = {
    one: 1, uno: 1, una: 1, ein: 1, eine: 1, un: 1, une: 1,
    two: 2, due: 2, zwei: 2, deux: 2,
    three: 3, tre: 3, drei: 3, trois: 3,
    four: 4, quattro: 4, vier: 4, quatre: 4,
    five: 5, cinque: 5, fünf: 5, cinq: 5,
    six: 6, sei: 6, sechs: 6, sixième: 6,
  };
  const nouns = '(?:children|child|kids|kid|figli|figlio|figlia|enfants|enfant|kinder|members|people|persons|household members|family members|componenti|membri|familiari|membres)';
  const noCount = new RegExp('^(?:none|no|zero|0|nessuno|nessuna|kein(?:e|en)?|aucun|aucune)(?:\\s+' + nouns + ')?$', 'i');
  if (noCount.test(value.trim())) return '0';
  const numeric = value.trim().match(new RegExp('^(\\d{1,2})(?:\\s+' + nouns + ')?$', 'i'));
  const word = value.trim().match(new RegExp('^(' + Object.keys(numberWords).join('|') + ')(?:\\s+' + nouns + ')?$', 'i'));
  const amount = numeric ? Number(numeric[1]) : (word ? numberWords[word[1].toLocaleLowerCase()] : NaN);
  if (!Number.isInteger(amount) || amount < 0) return '';
  return amount >= maximum ? maximum + '+' : String(amount);
}

function salaryValue(lines) {
  const annualLabels = 'annual gross salary|gross annual salary|annual salary|salary per year|salary per annum|retribuzione annua lorda|retribuzione annuale lorda|stipendio lordo annuo|stipendio annuo|salario annuo|ral|bruttojahresgehalt|jahresgehalt';
  const annualValue = labelledValue(lines, annualLabels);
  const value = annualValue || labelledValue(lines, 'gross salary|salary|retribuzione|stipendio|salario');
  if (!value || !/\b(?:chf|sfr\.?|franchi svizzeri|swiss francs)\b/i.test(value)) return '';
  if (!annualValue && !/\b(?:annual|annually|yearly|per year|per annum|p\.?a\.?|annua|annuo|annuale|all'anno|l'anno|jahr|pro jahr|ral)\b/i.test(value)) return '';
  const groupedAmount = "(?:\\d{1,3}(?:[\\s'’.,]\\d{3})+|\\d{4,})";
  if (new RegExp(groupedAmount + '\\s*(?:-|–|—|to|bis|a)\\s*' + groupedAmount, 'i').test(value)) return '';
  const currency = '(?:chf|sfr\\.?|franchi svizzeri|swiss francs)';
  const amount = '(' + groupedAmount + ')';
  const amounts = [...value.matchAll(new RegExp('(?:' + currency + ')\\s*' + amount + '(?!\\d)|' + amount + '\\s*(?:' + currency + ')(?!\\w)', 'gi'))];
  if (amounts.length !== 1) return '';
  const amountText = amounts[0][1] || amounts[0][2] || '';
  if (!amountText || /[kKmM]\b/.test(value.slice(amounts[0].index + amounts[0][0].length))) return '';
  const digits = amountText.replace(/\D/g, '');
  const parsedAmount = Number(digits);
  return Number.isSafeInteger(parsedAmount) && parsedAmount > 0 ? String(parsedAmount) : '';
}

function preferredDoganaValue(lines) {
  return labelledValue(lines, 'preferred border crossing|preferred customs crossing|preferred frontier crossing|dogana preferita|passaggio di frontiera preferito|grenzübergang bevorzugt|poste-frontière préféré');
}

function yesNoValue(value) {
  const text = clean(value, 80).toLocaleLowerCase();
  if (/^(?:yes|y|true|si|sì|ja|oui)$/.test(text)) return true;
  if (/^(?:no|n|false|nein|non)$/.test(text)) return false;
  return null;
}

function familyMemberValues(lines) {
  const section = sectionLines(lines, FAMILY_MEMBER_SECTION_RE);
  const members = [];
  for (const line of section) {
    const relationshipMatch = line.match(/^(spouse|wife|husband|partner|coniuge|moglie|marito|partner|child|son|daughter|figlio|figlia|parent|mother|father|genitore|madre|padre|sibling|brother|sister|fratello|sorella|other|altro|altra)\b/i);
    if (!relationshipMatch) continue;
    const word = relationshipMatch[1].toLocaleLowerCase();
    const relationship = /^(?:spouse|wife|husband|partner|coniuge|moglie|marito)$/.test(word) ? 'spouse'
      : /^(?:child|son|daughter|figlio|figlia)$/.test(word) ? 'child'
        : /^(?:parent|mother|father|genitore|madre|padre)$/.test(word) ? 'parent'
          : /^(?:sibling|brother|sister|fratello|sorella)$/.test(word) ? 'sibling' : 'other';
    const dependentMatch = line.match(/\b(?:dependent|dependant|a carico|à charge)\s*[:=]\s*(yes|no|y|n|true|false|sì|si|ja|oui|nein|non)\b/i);
    const liveTogetherMatch = line.match(/\b(?:lives? with me|living together|live together|convive con me|vive con me|same household|coabitazione)\s*[:=]\s*(yes|no|y|n|true|false|sì|si|ja|oui|nein|non)\b/i);
    const dependent = dependentMatch ? yesNoValue(dependentMatch[1]) : null;
    const liveTogether = liveTogetherMatch ? yesNoValue(liveTogetherMatch[1]) : null;
    if (dependent === null || liveTogether === null) continue;
    const birthYear = line.match(/\b(?:birth year|born|nato nel|nata nel|geburtsjahr|année de naissance)\s*[:=]?\s*((?:19|20)\d{2})\b/i)?.[1] || undefined;
    members.push({ id: 'cv-family-' + members.length, relationship, ...(birthYear ? { birthYear } : {}), liveTogether, dependent });
  }
  return members;
}

function skillValues(lines) {
  // Two-column PDFs may put the contact sidebar immediately after this heading.
  // Stop there rather than promote contact fields or everything below them to skills.
  const section = sectionLines(lines, SKILL_HEADING_RE);
  const contactStart = section.findIndex((line) => CONTACT_RE.test(line) || PROFILE_FIELD_LABEL_RE.test(line));
  const skillLines = contactStart < 0 ? section : section.slice(0, contactStart);
  const inlineSkills = lines.flatMap((line) => {
    const inline = /^([^:]{1,80}):\s*(.+)$/.exec(line);
    return inline && SKILL_HEADING_RE.test(inline[1].trim()) && !CONTACT_RE.test(inline[2]) ? [inline[2]] : [];
  });
  const values = [...skillLines, ...inlineSkills].flatMap((line) => line.split(/[,;:]\s*|\s+\/\s+/));
  return unique(values.filter((value) => value.length >= 2 && value.length <= 80));
}

function previousPositions(lines) {
  const section = sectionLines(lines, EXPERIENCE_HEADING_RE);
  const roles = [];
  for (let index = 1; index < section.length; index += 1) {
    if (!YEAR_RE.test(section[index - 1])) continue;
    // Only the role immediately following a dated employment entry, never arbitrary prose.
    const role = likelyHeadline([section[index]], '');
    if (role) roles.push(role);
  }
  return unique(roles, 12);
}

function experienceValues(lines) {
  const isDated = (line) => YEAR_RE.test(line) || /\b(?:oggi|present|current|actuel|heute)\b/i.test(line);
  const section = sectionLines(lines, EXPERIENCE_HEADING_RE);
  if (!section.length) return lines.filter(isDated).slice(0, MAX_EXPERIENCE_LINES);

  const datedLines = section.filter(isDated).slice(0, Math.floor(MAX_EXPERIENCE_LINES / 2));
  const segments = [];
  let currentSegment = [];
  for (const line of section) {
    if (isDated(line) && currentSegment.length) {
      segments.push(currentSegment);
      currentSegment = [];
    }
    currentSegment.push(line);
  }
  if (currentSegment.length) segments.push(currentSegment);

  const descriptionGroups = segments.map((segment) => segment.filter((line) => !isDated(line)
    && line.length >= 36
    && !CONTACT_RE.test(line)
    && !SECTION_HEADING_RE.test(line)
    && !SKILL_HEADING_RE.test(line)));
  const descriptionSlots = Math.max(0, MAX_EXPERIENCE_LINES - datedLines.length);
  const descriptions = [];
  for (let depth = 0; descriptions.length < descriptionSlots; depth += 1) {
    let foundAtDepth = false;
    for (const group of descriptionGroups) {
      if (!group[depth]) continue;
      descriptions.push(group[depth]);
      foundAtDepth = true;
      if (descriptions.length >= descriptionSlots) break;
    }
    if (!foundAtDepth) break;
  }

  const result = [];
  const seen = new Set();
  for (const value of [...datedLines, ...descriptions]) {
    const item = clean(value, 240);
    const key = item.toLocaleLowerCase();
    if (!item || seen.has(key)) continue;
    seen.add(key);
    result.push(item);
    if (result.length >= MAX_EXPERIENCE_LINES) break;
  }
  return result;
}

function normalizedSearchText(profile) {
  return clean([
    profile.headline,
    profile.workPosition,
    ...(profile.skills || []),
    ...(profile.languages || []),
    ...(profile.experienceSummary || []),
    ...(profile.previousPositions || []),
  ].filter(Boolean).join(' '), MAX_SEARCH_TEXT);
}

const EXTRACTED_TEXT_FIELDS = new Set([
  'fullName', 'email', 'phone', 'headline', 'workPosition', 'workplace', 'age', 'gender', 'familySituation',
  'frontaliereType', 'municipality', 'children', 'familyMembers', 'preferredDogana', 'preferredLanguage',
  'grossSalary', 'permitExpiry',
]);
const EXTRACTED_LIST_FIELDS = new Set(['skills', 'languages', 'experienceSummary', 'previousPositions']);

function applyCandidateCvFieldControls(parsed, current) {
  if (current?.cvDataDeletedAt != null) return null;
  const next = { ...parsed };
  for (const [field, entry] of Object.entries(current?.cvFieldDecisions || {})) {
    if (entry.deleted) delete next[field];
    else if (Object.hasOwn(current.profile || {}, field)) next[field] = current.profile[field];
  }
  if (current?.cvFieldDecisions?.languages) delete next.languagesExplicitList;
  return { ...next, searchText: normalizedSearchText(next) };
}

export async function editCandidateCvFields({ db, userId, action, field, value, memberId, nowMs = Date.now() }) {
  if (!userId || !['edit', 'delete', 'delete_all'].includes(action)) return { updated: false };
  const isList = EXTRACTED_LIST_FIELDS.has(field);
  const isText = EXTRACTED_TEXT_FIELDS.has(field);
  const familyField = field === 'familyMembersList';
  const memberAction = familyField && typeof memberId === 'string' && /^cv-family-\d{1,5}$/.test(memberId);
  if (memberId !== undefined && !memberAction) return { updated: false };
  if (action === 'edit' && memberAction) {
    if (!value || typeof value !== 'object' || !['spouse', 'child', 'parent', 'sibling', 'other'].includes(value.relationship)
      || typeof value.liveTogether !== 'boolean' || typeof value.dependent !== 'boolean'
      || value.birthYear && (typeof value.birthYear !== 'string' || !/^(?:19|20)\d{2}$/.test(value.birthYear)
        || Number(value.birthYear) > new Date(nowMs).getUTCFullYear())) return { updated: false };
  }
  if (action !== 'delete_all' && !isList && !isText && !(familyField && (action === 'delete' || memberAction))) return { updated: false };
  if (action === 'edit' && !memberAction && (isList
    ? !Array.isArray(value) || value.length > 40 || !value.length || value.some(item => typeof item !== 'string' || !item.trim() || item.length > 400)
    : typeof value !== 'string' || !value.trim() || value.length > 400)) return { updated: false };
  const ref = db.collection('user_cv_profiles').doc(userId);
  return db.runTransaction(async tx => {
    const current = (await tx.get(ref)).data();
    if (current?.userId !== userId || !current.profile) return { updated: false };
    if (action === 'delete_all') {
      tx.update(ref, { profile: FieldValue.delete(), cvFieldDecisions: FieldValue.delete(), cvFamilyMemberDecisions: FieldValue.delete(), candidateLinks: FieldValue.delete(), cvDataDeletedAt: nowMs, status: 'needs_review' });
      return { updated: true };
    }
    if (!Object.hasOwn(current.profile, field)) return { updated: false };
    const profile = { ...current.profile };
    const decisions = { ...current.cvFieldDecisions, [field]: {
      source: 'candidate_profile', confirmedAt: nowMs, deleted: action === 'delete' && !memberAction,
    } };
    const patch = {};
    if (memberAction) {
      if (!Array.isArray(profile[field]) || !profile[field].some(member => member.id === memberId)) return { updated: false };
      const replacement = action === 'edit' ? {
        id: memberId, relationship: value.relationship, liveTogether: value.liveTogether, dependent: value.dependent,
        ...(value.birthYear ? { birthYear: value.birthYear } : {}),
      } : null;
      profile[field] = profile[field].flatMap(member => member.id !== memberId ? [member] : replacement ? [replacement] : []);
      patch.cvFamilyMemberDecisions = {
        ...current.cvFamilyMemberDecisions, [memberId]: { confirmedAt: nowMs, deleted: !replacement },
      };
    } else if (action === 'delete') {
      delete profile[field];
      if (familyField) patch.cvFamilyMemberDecisions = FieldValue.delete();
    } else profile[field] = isList ? value.map(item => item.trim()) : value.trim();
    if (field === 'languages') delete profile.languagesExplicitList;
    profile.searchText = normalizedSearchText(profile);
    tx.update(ref, { ...patch, profile, cvFieldDecisions: decisions, updatedAt: FieldValue.serverTimestamp() });
    return { updated: true };
  });
}

/** Parse only facts that can be traced to an explicit CV statement. */
export function parseCandidateCvText(text, { nowMs = Date.now() } = {}) {
  const normalizedText = clean(text, MAX_SEARCH_TEXT);
  const lines = linesOf(text);
  const email = emailFromText(text);
  const phone = phoneFromText(text);
  const fullName = likelyName(lines);
  const headline = likelyHeadline(lines, fullName);
  const skills = skillValues(lines);
  const languageFacts = languageValues(lines);
  const languages = languageFacts.values;
  const familyMembersList = familyMemberValues(lines);
  const experienceSummary = experienceValues(lines);
  const workPosition = headline;
  const workplace = labelledValue(lines, 'workplace|work location|office location|luogo di lavoro|sede di lavoro|standort|lieu de travail');
  const profile = {
    fullName: clean(fullName, 200),
    email: EMAIL_RE.test(email) ? email : '',
    phone,
    headline: clean(headline, 200),
    workPosition: clean(workPosition, 200),
    workplace: clean(workplace, 160),
    age: ageValue(lines, nowMs),
    gender: genderValue(lines),
    familySituation: familySituationValue(lines),
    frontaliereType: frontaliereTypeValue(lines),
    municipality: municipalityValue(lines),
    children: countValue(lines, 'number of children|children count|children|figli|numero di figli|enfants|kinder', 4),
    familyMembers: countValue(lines, 'household size|number of household members|number of family members|family members count|componenti del nucleo familiare|numero componenti nucleo familiare|membri della famiglia|household members', 6),
    familyMembersList,
    preferredDogana: preferredDoganaValue(lines),
    preferredLanguage: preferredLanguageValue(lines),
    grossSalary: salaryValue(lines),
    permitExpiry: permitExpiryValue(lines),
    skills,
    languages,
    languagesExplicitList: languageFacts.explicitList,
    experienceSummary,
    previousPositions: previousPositions(lines),
    extractedTextAvailable: Boolean(normalizedText),
  };
  return { ...profile, searchText: normalizedSearchText(profile) };
}

function sourceFileName(storageKey) {
  return clean(String(storageKey || '').split('/').pop() || 'CV', 160);
}

function safeSourceType(value) {
  return ['application_concierge', 'assisted_application', 'candidate_profile'].includes(value) ? value : 'unknown';
}

function sourceRefFor(db, sourceType, sourceId) {
  if (!db || !sourceId) return null;
  if (sourceType === 'application_concierge') return db.collection('application_concierge_services').doc(sourceId);
  if (sourceType === 'assisted_application') return db.collection('assisted_applications').doc(sourceId);
  if (sourceType === 'candidate_profile') return db.collection('candidate_cv_sources').doc(sourceId);
  return null;
}

function isProfileCvKey(userId, key) {
  return String(key || '').startsWith(`${PROFILE_CV_PREFIX}/${userId}/`)
    && /^[A-Za-z0-9_-]{16,80}$/.test(String(key || '').slice(`${PROFILE_CV_PREFIX}/${userId}/`.length));
}

/**
 * Extract fresh professional evidence from the private file for this pass. Keep
 * candidate edits authoritative and let the saved data survive a file change.
 */
export async function readCandidateProposalCvEvidence({
  userId, profileRecord, bucket = null, extractText = extractCvText,
}) {
  if (profileRecord?.userId !== userId || profileRecord.profileDeletedAt != null
    || profileRecord.cvDataDeletedAt != null) return null;
  const saved = profileRecord.savedCv;
  const stored = profileRecord.profile;
  if (saved?.deleting === true) return null;
  if (!saved) return profileRecord.status === 'ready' && stored?.extractedTextAvailable !== false ? stored || null : null;
  if (!isProfileCvKey(userId, saved.storageKey)) return null;
  const storage = bucket || getStorage().bucket(ASSISTED_APPLICATION_STORAGE_BUCKET);
  const file = storage.file(saved.storageKey);
  const [metadata] = await file.getMetadata();
  const size = Number(metadata.size);
  if (!Number.isSafeInteger(size) || size < 1 || size > MAX_PROFILE_CV_BYTES) return null;
  const [bytes] = await file.download();
  const type = detectCvFileType(bytes.subarray(0, 8));
  if (!type || bytes.length !== size) return null;
  const text = await extractText(bytes, type);
  const extracted = parseCandidateCvText(text);
  if (!extracted.extractedTextAvailable) return null;
  const selected = applyCandidateCvFieldControls(extracted, profileRecord);
  if (!selected) return null;
  const professionalFields = ['headline', 'workPosition', 'workplace', 'municipality', 'skills',
    'languages', 'experienceSummary', 'previousPositions'];
  const evidence = Object.fromEntries(professionalFields.filter(key => Object.hasOwn(selected, key))
    .map(key => [key, selected[key]]));
  return { ...evidence, extractedTextAvailable: true, searchText: normalizedSearchText(evidence) };
}

function profileCvFileName(value) {
  const name = String(value || '').replace(/[\\/]/g, '').replace(/[\u0000-\u001f\u007f]/g, '').trim();
  const extension = name.match(/\.(pdf|docx?)$/i)?.[0] || '';
  if (!extension) return '';
  const base = clean(name.slice(0, -extension.length), 140);
  return `${base}${extension}`.slice(0, 160);
}

function assistedApplicationAcceptsCv(order) {
  return order?.submissionStatus === 'awaiting_upload'
    && !order.automationState
    && order.retentionPurgingAt == null
    && order.retentionPurgedAt == null;
}

async function cleanupCopiedAssistedApplicationCv({ db, orderRef, targetFile, preserveForRetention = false } = {}) {
  let cleanupError = null;
  if (!preserveForRetention) {
    try {
      await targetFile.delete({ ignoreNotFound: true });
      return;
    } catch (error) {
      cleanupError = error;
    }
  }

  try {
    await db.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(orderRef);
      if (!snapshot.exists) return;
      transaction.set(orderRef, {
        // The retention sweep deletes the whole order folder, including
        // unreferenced copies that Storage could not remove immediately.
        cvReuseOrphanAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      }, { merge: true });
    });
  } catch (recordError) {
    console.error('[reuseCandidateProfileCvForAssistedApplication] orphan tracking failed', recordError instanceof Error ? recordError.name : 'unknown_error');
  }
  if (cleanupError) {
    console.error('[reuseCandidateProfileCvForAssistedApplication] cleanup failed', cleanupError instanceof Error ? cleanupError.name : 'unknown_error');
  }
}

/**
 * Finalize a signed-in candidate's private profile CV upload. The caller must
 * pass the authenticated UID; the storage key is checked against it here and
 * the private source record is never returned to the browser.
 */
export async function processCandidateProfileCvUpload({
  db = getAdminDb(),
  bucket = null,
  userId,
  storageKey,
  sourceId,
  fileName,
  uploadedAt = null,
} = {}) {
  const uid = String(userId || '').trim();
  const id = String(sourceId || '').trim();
  const name = profileCvFileName(fileName);
  if (!uid || !/^[A-Za-z0-9_-]{16,80}$/.test(id) || !name || storageKey !== `${PROFILE_CV_PREFIX}/${uid}/${id}`) {
    throw new Error('invalid_candidate_cv_upload');
  }

  const storageBucket = bucket || getStorage().bucket(ASSISTED_APPLICATION_STORAGE_BUCKET);
  const file = storageBucket.file(storageKey);
  let metadata;
  try {
    [metadata] = await file.getMetadata();
  } catch (error) {
    await file.delete({ ignoreNotFound: true });
    throw error;
  }
  const size = Number(metadata?.size);
  if (!Number.isSafeInteger(size) || size <= 0 || size > MAX_PROFILE_CV_BYTES) {
    await file.delete({ ignoreNotFound: true });
    throw new Error('candidate_cv_file_too_large');
  }
  const declaredType = String(metadata?.contentType || '').toLowerCase();
  const allowedTypes = new Set([
    'application/pdf',
    'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  ]);
  if (!allowedTypes.has(declaredType)) {
    await file.delete({ ignoreNotFound: true });
    throw new Error('candidate_cv_unsupported_type');
  }

  let buffer;
  try {
    [buffer] = await file.download();
  } catch (error) {
    await file.delete({ ignoreNotFound: true });
    throw error;
  }
  const detectedType = detectCvFileType(buffer.subarray(0, 8));
  const extension = name.split('.').pop().toLowerCase();
  if (!detectedType || (extension === 'pdf' && detectedType !== 'pdf')
    || (extension === 'doc' && detectedType !== 'doc')
    || (extension === 'docx' && detectedType !== 'docx')) {
    await file.delete({ ignoreNotFound: true });
    throw new Error('candidate_cv_file_type_mismatch');
  }

  const profileRef = db.collection('user_cv_profiles').doc(uid);
  const sourceRef = db.collection('candidate_cv_sources').doc(uid);
  const deletedAccountRef = db.collection(APPLICATION_INTENT_ACCOUNT_TOMBSTONES_COLLECTION).doc(uid);
  const [oldProfileSnapshot, oldSourceSnapshot, deletedAccount] = await Promise.all([
    profileRef.get(), sourceRef.get(), deletedAccountRef.get(),
  ]);
  const oldProfile = oldProfileSnapshot.exists ? oldProfileSnapshot.data() || {} : null;
  const oldSource = oldSourceSnapshot.exists ? oldSourceSnapshot.data() || {} : null;
  if (deletedAccount.exists || oldProfile?.profileDeletedAt != null) {
    await file.delete({ ignoreNotFound: true });
    throw new Error('candidate_cv_profile_unavailable');
  }
  const oldProfileSourceType = safeSourceType(oldProfile?.cvDocument?.sourceType || oldProfile?.sourceType);
  const oldStorageKey = oldProfileSourceType === 'candidate_profile'
    && oldSource?.userId === uid && isProfileCvKey(uid, oldSource.cvStorageKey)
    ? oldSource.cvStorageKey
    : '';
  const stampedAt = uploadedAt || Timestamp.now();
  await sourceRef.set({
    userId: uid,
    sourceType: 'candidate_profile',
    sourceId: uid,
    cvStorageKey: storageKey,
    cvFileName: name,
    cvUploadedAt: stampedAt,
    updatedAt: FieldValue.serverTimestamp(),
  }, { merge: true });

  try {
    const result = await enrichCandidateProfileFromCv({
      db,
      bucket: storageBucket,
      userId: uid,
      sourceId: uid,
      sourceType: 'candidate_profile',
      cvStorageKey: storageKey,
      fileNameOverride: name,
      uploadedAt: stampedAt,
    });
    // A scanned document with no text layer is a valid upload and returns
    // needs_review without an error. Extraction or Firestore failures also
    // return needs_review, but include `error`; those must roll back to the
    // previous profile and keep its file available.
    if (result.error || !['ready', 'needs_review'].includes(String(result.status || ''))) {
      throw new Error('candidate_cv_profile_save_failed');
    }
    if (oldStorageKey && oldStorageKey !== storageKey) {
      await storageBucket.file(oldStorageKey).delete({ ignoreNotFound: true });
    }
    return { status: result.status, parserVersion: result.parserVersion || null };
  } catch (error) {
    await db.runTransaction(async tx => {
      const [latestSource, latestProfile, deletion] = await Promise.all([
        tx.get(sourceRef), tx.get(profileRef), tx.get(deletedAccountRef),
      ]);
      if (latestSource.data()?.cvStorageKey !== storageKey) return;
      if (deletion.exists || latestProfile.data()?.profileDeletedAt != null) {
        tx.delete(sourceRef);
        return;
      }
      if (oldSource) tx.set(sourceRef, oldSource);
      else tx.delete(sourceRef);
      if (oldProfile) tx.set(profileRef, oldProfile);
      else tx.delete(profileRef);
    });
    await file.delete({ ignoreNotFound: true });
    throw error;
  }
}

/**
 * Copy the owner's saved CV into one paid, consented one-off application order.
 * The client supplies only the order ID: source lookup, ownership checks and
 * the Storage copy stay server-side because profile CV objects are unreadable
 * to browser clients.
 */
export async function reuseCandidateProfileCvForAssistedApplication({
  db = getAdminDb(),
  bucket = null,
  userId,
  orderId,
} = {}) {
  const uid = String(userId || '').trim();
  const id = String(orderId || '').trim();
  if (!uid || !ASSISTED_APPLICATION_ORDER_ID_RE.test(id)) {
    throw new Error('invalid_assisted_application_order_id');
  }

  const orderRef = db.collection(ASSISTED_APPLICATIONS_COLLECTION).doc(id);
  const profileRef = db.collection('user_cv_profiles').doc(uid);
  const [orderSnapshot, profileSnapshot] = await Promise.all([orderRef.get(), profileRef.get()]);
  if (!orderSnapshot.exists) throw new Error('assisted_application_order_not_found');
  const order = orderSnapshot.data() || {};
  if (String(order.userId || '') !== uid) throw new Error('assisted_application_not_owned');
  if (!canStartAssistedApplicationWork(order)) throw new Error('assisted_application_payment_required');
  if (!hasAssistedApplicationConsent(order)) throw new Error('assisted_application_consent_required');
  if (!assistedApplicationAcceptsCv(order)) {
    throw new Error('assisted_application_intake_closed');
  }
  if (order.cvStorageKey) {
    return {
      status: 'already_uploaded',
      cvStorageKey: String(order.cvStorageKey),
      cvFileName: clean(order.cvFileName || sourceFileName(order.cvStorageKey), 160),
    };
  }
  if (!profileSnapshot.exists) throw new Error('candidate_cv_profile_unavailable');

  const profileRecord = profileSnapshot.data() || {};
  const cvDocument = profileRecord.cvDocument || {};
  const sourceType = safeSourceType(cvDocument.sourceType || profileRecord.sourceType);
  const sourceId = String(cvDocument.sourceId || profileRecord.sourceId || '').trim();
  const savedCv = profileRecord.savedCv;
  if (profileRecord.userId !== uid) throw new Error('candidate_cv_profile_unavailable');
  let sourceRef = null;
  let sourceKey;
  let fileName;
  if (savedCv) {
    sourceKey = savedCv.storageKey;
    fileName = profileCvFileName(savedCv.fileName);
    if (!isProfileCvKey(uid, sourceKey) || !fileName || savedCv.deleting === true) {
      throw new Error('candidate_cv_source_unavailable');
    }
  } else {
    if ((profileRecord.savedCv === null && sourceType !== 'candidate_profile')
      || !['ready', 'needs_review'].includes(String(profileRecord.status || ''))
      || !sourceId) {
      throw new Error('candidate_cv_profile_unavailable');
    }
    sourceRef = sourceRefFor(db, sourceType, sourceId);
    if (!sourceRef) throw new Error('candidate_cv_source_unavailable');
    const sourceSnapshot = await sourceRef.get();
    if (!sourceSnapshot.exists) throw new Error('candidate_cv_source_unavailable');
    const source = sourceSnapshot.data() || {};
    sourceKey = String(source.cvStorageKey || '');
    if (String(source.userId || '') !== uid) throw new Error('candidate_cv_source_unavailable');

    let allowedSourceKey = false;
    if (sourceType === 'candidate_profile') {
      allowedSourceKey = sourceId === uid && isProfileCvKey(uid, sourceKey);
    } else if (['assisted_application', 'application_concierge'].includes(sourceType)) {
      const prefix = sourceType === 'assisted_application'
        ? `assisted-application-uploads/${sourceId}/`
        : `application-concierge-uploads/${sourceId}/`;
      const fileName = sourceKey.startsWith(prefix) ? sourceKey.slice(prefix.length) : '';
      allowedSourceKey = /^[A-Za-z0-9_-]{6,128}$/.test(sourceId)
        && Boolean(fileName)
        && !fileName.includes('/')
        && !fileName.includes('\\');
    }
    fileName = profileCvFileName(source.cvFileName || cvDocument.fileName || sourceFileName(sourceKey));
    if (!allowedSourceKey || !fileName) throw new Error('candidate_cv_source_unavailable');

  }

  const storageBucket = bucket || getStorage().bucket(ASSISTED_APPLICATION_STORAGE_BUCKET);
  const sourceFile = storageBucket.file(sourceKey);
  let metadata;
  let buffer;
  try {
    [metadata] = await sourceFile.getMetadata();
    const size = Number(metadata?.size);
    if (!Number.isSafeInteger(size) || size <= 0 || size > MAX_PROFILE_CV_BYTES) {
      throw new Error('candidate_cv_source_invalid');
    }
    [buffer] = await sourceFile.download();
  } catch (error) {
    if (error instanceof Error && error.message === 'candidate_cv_source_invalid') throw error;
    throw new Error('candidate_cv_source_unavailable');
  }

  const contentType = String(metadata?.contentType || '').toLowerCase();
  const detectedType = detectCvFileType(buffer.subarray(0, 8));
  const extension = fileName.split('.').pop()?.toLowerCase() || '';
  const allowedTypes = new Set([
    'application/pdf',
    'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  ]);
  if (!allowedTypes.has(contentType) || !detectedType
    || (extension === 'pdf' && detectedType !== 'pdf')
    || (extension === 'doc' && detectedType !== 'doc')
    || (extension === 'docx' && detectedType !== 'docx')) {
    throw new Error('candidate_cv_source_invalid');
  }

  const destinationName = fileName.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 100) || `cv.${extension}`;
  const targetKey = `assisted-application-uploads/${id}/${Date.now()}-${randomUUID()}-${destinationName}`;
  const targetFile = storageBucket.file(targetKey);
  try {
    await sourceFile.copy(targetFile);
    const result = await db.runTransaction(async (transaction) => {
      const [latestOrderSnapshot, latestProfileSnapshot, latestSourceSnapshot] = await Promise.all([
        transaction.get(orderRef),
        transaction.get(profileRef),
        sourceRef ? transaction.get(sourceRef) : null,
      ]);
      if (!latestOrderSnapshot.exists) throw new Error('assisted_application_order_not_found');
      const latestOrder = latestOrderSnapshot.data() || {};
      if (String(latestOrder.userId || '') !== uid) throw new Error('assisted_application_not_owned');
      if (!canStartAssistedApplicationWork(latestOrder)) throw new Error('assisted_application_payment_required');
      if (!hasAssistedApplicationConsent(latestOrder)) throw new Error('assisted_application_consent_required');
      if (!assistedApplicationAcceptsCv(latestOrder)) {
        throw new Error('assisted_application_intake_closed');
      }
      if (latestOrder.cvStorageKey) {
        return {
          status: 'already_uploaded',
          cvStorageKey: String(latestOrder.cvStorageKey),
          cvFileName: clean(latestOrder.cvFileName || sourceFileName(latestOrder.cvStorageKey), 160),
        };
      }

      const latestProfile = latestProfileSnapshot.exists ? latestProfileSnapshot.data() || {} : {};
      if (savedCv) {
        if (latestProfile.userId !== uid || latestProfile.savedCv?.storageKey !== sourceKey
          || latestProfile.savedCv?.deleting === true) throw new Error('candidate_cv_profile_changed');
      } else {
        const latestCvDocument = latestProfile.cvDocument || {};
        if (latestProfile.savedCv || (latestProfile.savedCv === null && sourceType !== 'candidate_profile')
          || String(latestProfile.userId || '') !== uid
          || !['ready', 'needs_review'].includes(String(latestProfile.status || ''))
          || safeSourceType(latestCvDocument.sourceType || latestProfile.sourceType) !== sourceType
          || String(latestCvDocument.sourceId || latestProfile.sourceId || '') !== sourceId) {
          throw new Error('candidate_cv_profile_changed');
        }
        const latestSource = latestSourceSnapshot.exists ? latestSourceSnapshot.data() || {} : {};
        if (String(latestSource.userId || '') !== uid || String(latestSource.cvStorageKey || '') !== sourceKey) {
          throw new Error('candidate_cv_profile_changed');
        }
      }

      const patch = {
        cvStorageKey: targetKey,
        cvFileName: destinationName,
        cvUploadedAt: FieldValue.serverTimestamp(),
        cvReuseOrphanAt: FieldValue.delete(),
        updatedAt: FieldValue.serverTimestamp(),
        // Reuse must not replace the profile's canonical source with this
        // application-scoped copy, regardless of which service supplied it.
        cvProfileSourcePreserved: true,
      };
      transaction.set(orderRef, patch, { merge: true });
      return { status: 'reused', cvStorageKey: targetKey, cvFileName: destinationName };
    });

    if (result.status !== 'reused') {
      await cleanupCopiedAssistedApplicationCv({ db, orderRef, targetFile });
    }
    return result;
  } catch (error) {
    // A Firestore transaction can commit while its acknowledgement is lost.
    // Confirm the reference before deleting the object, or leave it for the
    // order's retention sweep if Firestore cannot answer.
    try {
      const latestOrderSnapshot = await orderRef.get();
      const latestOrder = latestOrderSnapshot.exists ? latestOrderSnapshot.data() || {} : {};
      if (String(latestOrder.cvStorageKey || '') === targetKey) {
        return { status: 'reused', cvStorageKey: targetKey, cvFileName: destinationName };
      }
      await cleanupCopiedAssistedApplicationCv({ db, orderRef, targetFile });
    } catch (verificationError) {
      console.error('[reuseCandidateProfileCvForAssistedApplication] commit verification failed', verificationError instanceof Error ? verificationError.name : 'unknown_error');
      await cleanupCopiedAssistedApplicationCv({ db, orderRef, targetFile, preserveForRetention: true });
    }
    throw error;
  }
}

/** Delete a CV uploaded through the candidate's own profile matcher. */
export async function deleteCandidateProfileCv({ db = getAdminDb(), bucket = null, userId } = {}) {
  const uid = String(userId || '').trim();
  if (!uid) return { deleted: false, reason: 'missing_user' };
  const profileRef = db.collection('user_cv_profiles').doc(uid);
  const profileSnapshot = await profileRef.get();
  if (!profileSnapshot.exists) return { deleted: false, reason: 'missing_profile' };
  const profile = profileSnapshot.data() || {};
  const cvDocument = profile.cvDocument || {};
  if (safeSourceType(cvDocument.sourceType || profile.sourceType) !== 'candidate_profile') {
    return { deleted: false, reason: 'managed_by_another_service' };
  }

  const sourceRef = db.collection('candidate_cv_sources').doc(uid);
  const sourceSnapshot = await sourceRef.get();
  if (sourceSnapshot.exists) {
    const source = sourceSnapshot.data() || {};
    const key = source.userId === uid && isProfileCvKey(uid, source.cvStorageKey) ? source.cvStorageKey : '';
    if (key) {
      const storageBucket = bucket || getStorage().bucket(ASSISTED_APPLICATION_STORAGE_BUCKET);
      await storageBucket.file(key).delete({ ignoreNotFound: true });
    }
    await sourceRef.delete();
  }
  await db.collection('candidate_job_profiles').doc(uid).delete();
  await profileRef.delete();
  return { deleted: true };
}

/** Clean an uploaded object if the browser lost the finalize response. */
export async function discardCandidateProfileCvUpload({ db = getAdminDb(), bucket = null, userId, sourceId } = {}) {
  const uid = String(userId || '').trim();
  const id = String(sourceId || '').trim();
  if (!uid || !/^[A-Za-z0-9_-]{16,80}$/.test(id)) return { deleted: false };
  const key = `${PROFILE_CV_PREFIX}/${uid}/${id}`;
  const sourceSnapshot = await db.collection('candidate_cv_sources').doc(uid).get();
  if (sourceSnapshot.exists && sourceSnapshot.data()?.cvStorageKey === key) return { deleted: false };
  const profile = (await db.collection('user_cv_profiles').doc(uid).get()).data();
  if (profile?.savedCv?.storageKey === key) return { deleted: false };
  const storageBucket = bucket || getStorage().bucket(ASSISTED_APPLICATION_STORAGE_BUCKET);
  await storageBucket.file(key).delete({ ignoreNotFound: true });
  return { deleted: true };
}

/**
 * Read, parse and persist a candidate CV. The caller owns trigger idempotency;
 * this function is safe to retry because the profile document is merged.
 */
export async function enrichCandidateProfileFromCv({
  db = getAdminDb(),
  bucket = null,
  userId,
  sourceId,
  sourceType,
  cvStorageKey,
  fileNameOverride = '',
  uploadedAt = null,
  updateSource = true,
} = {}) {
  if (!userId || !sourceId || !cvStorageKey) return { status: 'skipped', reason: 'missing_input' };
  const profileRef = db.collection('user_cv_profiles').doc(String(userId));
  const sourceRef = updateSource ? sourceRefFor(db, safeSourceType(sourceType), sourceId) : null;
  const fileName = clean(fileNameOverride || sourceFileName(cvStorageKey), 160);
  const source = safeSourceType(sourceType);
  const now = Timestamp.now();
  const accountDeletionRef = db.collection(APPLICATION_INTENT_ACCOUNT_TOMBSTONES_COLLECTION).doc(String(userId));
  const started = await db.runTransaction(async tx => {
    const [snapshot, deletedAccount] = await Promise.all([tx.get(profileRef), tx.get(accountDeletionRef)]);
    const current = snapshot.data();
    if (deletedAccount.exists || current?.profileDeletedAt != null || current?.cvDataDeletedAt != null) return false;
    tx.set(profileRef, {
      userId: String(userId),
      status: 'processing',
      cvDocument: { fileName, sourceType: source, sourceId: String(sourceId), uploadedAt: uploadedAt || now },
      updatedAt: FieldValue.serverTimestamp(),
    }, { merge: true });
    return true;
  });
  if (!started) return { status: 'skipped', reason: 'profile_data_unavailable' };

  if (sourceRef) await sourceRef.set({ cvFileName: fileName, cvProfileStatus: 'processing', cvProfileUpdatedAt: FieldValue.serverTimestamp() }, { merge: true });

  try {
    const storageBucket = bucket || getStorage().bucket(ASSISTED_APPLICATION_STORAGE_BUCKET);
    const file = storageBucket.file(cvStorageKey);
    const [metadata] = await file.getMetadata();
    const size = Number(metadata.size);
    if (!Number.isSafeInteger(size) || size < 0 || size > MAX_CV_SOURCE_BYTES) throw new Error('cv_file_too_large');
    const [buffer] = await file.download();
    const detectedType = detectCvFileType(buffer.subarray(0, 8));
    const text = detectedType ? await extractCvText(buffer, detectedType) : '';
    const extracted = parseCandidateCvText(text);
    const parsed = await db.runTransaction(async tx => {
      const [snapshot, deletedAccount] = await Promise.all([tx.get(profileRef), tx.get(accountDeletionRef)]);
      const latest = snapshot.data();
      if (deletedAccount.exists || latest?.profileDeletedAt != null || latest?.cvDocument?.sourceId !== String(sourceId)) return null;
      const parsed = applyCandidateCvFieldControls(extracted, latest);
      if (!parsed) return null;
      const status = parsed.extractedTextAvailable ? 'ready' : 'needs_review';
      tx.set(profileRef, {
        userId: String(userId),
        status,
        parserVersion: CV_PROFILE_PARSER_VERSION,
        sourceType: source,
        sourceId: String(sourceId),
        cvDocument: {
          fileName,
          sourceType: source,
          sourceId: String(sourceId),
          uploadedAt: uploadedAt || now,
          detectedType: detectedType || null,
          extractedTextAvailable: parsed.extractedTextAvailable,
        },
        profile: parsed,
        updatedAt: FieldValue.serverTimestamp(),
      }, { mergeFields: ['userId', 'status', 'parserVersion', 'sourceType', 'sourceId', 'cvDocument', 'profile', 'updatedAt'] });
      return parsed;
    });
    const status = parsed?.extractedTextAvailable ? 'ready' : 'needs_review';
    if (sourceRef) await sourceRef.set({
      cvFileName: fileName,
      cvProfileStatus: status,
      cvProfileUpdatedAt: FieldValue.serverTimestamp(),
      ...(source === 'application_concierge' ? { matchingStatus: status === 'ready' ? 'queued' : 'needs_review' } : {}),
    }, { merge: true });
    return { status, parserVersion: CV_PROFILE_PARSER_VERSION, detectedType, profile: parsed };
  } catch (error) {
    await db.runTransaction(async tx => {
      const [snapshot, deletedAccount] = await Promise.all([tx.get(profileRef), tx.get(accountDeletionRef)]);
      const latest = snapshot.data();
      if (!deletedAccount.exists && latest?.profileDeletedAt == null && latest?.cvDocument?.sourceId === String(sourceId)) {
        tx.update(profileRef, { status: 'needs_review', cvProcessingError: 'cv_processing_failed', updatedAt: FieldValue.serverTimestamp() });
      }
    });
    if (sourceRef) await sourceRef.set({ cvProfileStatus: 'needs_review', cvProfileUpdatedAt: FieldValue.serverTimestamp() }, { merge: true });
    return { status: 'needs_review', error: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * Rebuild an older CV projection for its authenticated owner without touching
 * concierge matching or the application order's state.
 */
export async function refreshCandidateCvProfile({ db = getAdminDb(), userId } = {}) {
  if (!db || !userId) return { status: 'unavailable' };
  const profileSnapshot = await db.collection('user_cv_profiles').doc(String(userId)).get();
  if (!profileSnapshot.exists) return { status: 'unavailable' };
  const profileRecord = profileSnapshot.data() || {};
  if (profileRecord.cvDataDeletedAt != null) return { status: 'unavailable' };
  if (Number(profileRecord.parserVersion) >= CV_PROFILE_PARSER_VERSION) {
    return { status: 'current', parserVersion: Number(profileRecord.parserVersion) };
  }
  if (profileRecord.status === 'processing') {
    return { status: 'processing', parserVersion: Number(profileRecord.parserVersion) || null };
  }

  const cvDocument = profileRecord.cvDocument || {};
  const sourceType = safeSourceType(cvDocument.sourceType || profileRecord.sourceType);
  const sourceId = String(cvDocument.sourceId || profileRecord.sourceId || '');
  const sourceCollection = sourceType === 'application_concierge'
    ? 'application_concierge_services'
    : sourceType === 'assisted_application' ? 'assisted_applications'
      : sourceType === 'candidate_profile' ? 'candidate_cv_sources' : '';
  if (!sourceCollection || !sourceId) return { status: 'unavailable' };

  const sourceSnapshot = await db.collection(sourceCollection).doc(sourceId).get();
  if (!sourceSnapshot.exists) return { status: 'unavailable' };
  const source = sourceSnapshot.data() || {};
  if (String(source.userId || '') !== String(userId) || !source.cvStorageKey) return { status: 'unavailable' };
  if (sourceType === 'candidate_profile' && !isProfileCvKey(userId, source.cvStorageKey)) return { status: 'unavailable' };

  const result = await enrichCandidateProfileFromCv({
    db,
    userId,
    sourceId,
    sourceType,
    cvStorageKey: source.cvStorageKey,
    fileNameOverride: source.cvFileName || cvDocument.fileName || '',
    uploadedAt: source.cvUploadedAt || cvDocument.uploadedAt || null,
    updateSource: false,
  });
  return { status: result.status, parserVersion: result.parserVersion || null };
}
// End of the private CV profile projection module.
