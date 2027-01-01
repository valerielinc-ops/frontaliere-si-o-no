/**
 * Language names in CVs and application questions. Only a complete list of
 * individually recognized CV entries supports inferring that an unlisted
 * language is absent; ambiguous entries remain unknown. This does not infer
 * proficiency levels.
 */

const LANGUAGE_NAMES = {
  de: ['deutsch', 'tedesco', 'allemand', 'german'],
  en: ['englisch', 'inglese', 'anglais', 'english'],
  fr: ['französisch', 'franzoesisch', 'francese', 'français', 'francais', 'french'],
  tlh: ['klingon'],
  it: ['italienisch', 'italiano', 'italien', 'italian'],
  es: ['español', 'espanol', 'spagnolo', 'spanisch', 'espagnol', 'spanish', 'castilian'],
  pt: ['português', 'portugues', 'portoghese', 'portugiesisch', 'portuguese'],
  rm: ['romansh', 'romancio', 'romanche', 'rätoromanisch', 'raetoromanisch'],
  sq: ['shqip', 'albanese', 'albanisch', 'albanais', 'albanian'],
  ar: ['arabic', 'arabo', 'arabisch', 'arabe'],
  bs: ['bosnian', 'bosniaco', 'bosniakisch', 'bosniaque'],
  hr: ['croatian', 'croato', 'kroatisch', 'croate'],
  sr: ['serbian', 'serbo', 'serbisch', 'serbe'],
  ru: ['russian', 'russo', 'russisch', 'russe'],
  ro: ['romanian', 'rumeno', 'rumänisch', 'rumaenisch', 'roumain'],
  tr: ['turkish', 'turco', 'türkisch', 'turkisch', 'turc'],
  zh: ['chinese', 'cinese', 'chinesisch', 'chinois', 'mandarin', 'putonghua'],
  ja: ['japanese', 'giapponese', 'japanisch', 'japonais'],
  nl: ['dutch', 'olandese', 'niederländisch', 'niederlaendisch', 'néerlandais', 'neerlandais'],
  el: ['greek', 'greco', 'griechisch', 'grec'],
  pl: ['polish', 'polacco', 'polnisch', 'polonais'],
  sv: ['swedish', 'svedese', 'schwedisch', 'suédois', 'suedois'],
  da: ['danish', 'danese', 'dänisch', 'daenisch', 'danois'],
  no: ['norwegian', 'norvegese', 'norwegisch', 'norvégien', 'norvegien'],
  fi: ['finnish', 'finlandese', 'finnisch', 'finnois'],
  hu: ['hungarian', 'ungherese', 'ungarisch', 'hongrois'],
  cs: ['czech', 'ceco', 'tschechisch', 'tchèque', 'tcheque'],
  sk: ['slovak', 'slovacco', 'slowakisch', 'slovaque'],
  uk: ['ukrainian', 'ucraino', 'ukrainisch', 'ukrainien'],
  he: ['hebrew', 'ebraico', 'hebräisch', 'hebraeisch', 'hébreu'],
  hi: ['hindi'],
  fa: ['persian', 'farsi', 'persiano', 'persisch', 'perse'],
  ur: ['urdu'],
  vi: ['vietnamese', 'vietnamita', 'vietnamesisch', 'vietnamien'],
  ko: ['korean', 'coreano', 'koreanisch', 'coréen'],
  th: ['thai', 'tailandese', 'thailändisch', 'thailandais'],
  id: ['indonesian', 'indonesiano', 'indonesisch', 'indonésien'],
  sw: ['swahili', 'kiswahili'],
};

const LANGUAGE_CANONICAL_NAMES = {
  de: 'German', en: 'English', fr: 'French', it: 'Italian', es: 'Spanish', pt: 'Portuguese', rm: 'Romansh',
  sq: 'Albanian', ar: 'Arabic', bs: 'Bosnian', hr: 'Croatian', sr: 'Serbian', ru: 'Russian', ro: 'Romanian',
  tr: 'Turkish', zh: 'Chinese', ja: 'Japanese', nl: 'Dutch', el: 'Greek', pl: 'Polish', sv: 'Swedish',
  da: 'Danish', no: 'Norwegian', fi: 'Finnish', hu: 'Hungarian', cs: 'Czech', sk: 'Slovak', uk: 'Ukrainian',
  he: 'Hebrew', hi: 'Hindi', fa: 'Persian', ur: 'Urdu', vi: 'Vietnamese', ko: 'Korean', th: 'Thai',
  id: 'Indonesian', sw: 'Swahili',
};

export const CANDIDATE_LANGUAGE_OPTIONS = Object.freeze(Object.entries(LANGUAGE_CANONICAL_NAMES)
  .map(([code, label]) => Object.freeze({ code, label }))
  .sort((left, right) => left.label.localeCompare(right.label)));
export const CANDIDATE_LANGUAGE_LEVELS = Object.freeze(['A1', 'A2', 'B1', 'B2', 'C1', 'C2', 'native', 'unknown']);

const LANGUAGE_SECTION_TITLE_RE = /^(?:languages?|spoken languages?|foreign languages?|language skills?|language proficiency|lingue?|lingue? parlate|lingue? straniere|conoscenze linguistiche|langues?|langues? parlees|langues? etrangeres|competences linguistiques|sprachen?|sprachkenntnisse|fremdsprachen)$/i;
const LANGUAGE_PREFERENCE_RE = /\b(?:enjoy\w*|like\w*|love\w*|dislike\w*|fond\s+of|gern(?:e)?|lieb\w*|mog\w*|aim\w*|ador\w*|plais\w*|piac\w*|aimer\w*|gust\w*|gost\w*)\b/i;
const STRONG_LANGUAGE_INTENT_RE = /\b(?:willing(?:ness)?|learn\w*|study\w*|prefer\w*|interested|interest|want|plan\w*|hope|bereit|mocht\w*|woll\w*|soll\w*|lern\w*|apprend\w*|impar\w*|studier\w*|etudier\w*|dispos\w*|interess\w*|desir\w*|esper\w*|sper\w*|souhait\w*|vuoi|vuol\w*|vogli\w*|vorrei|vorrest\w*|voler\w*|voul\w*|voudr\w*|veu(?:x|t|lent)|pret\w*)\b/i;
const MODAL_LANGUAGE_INTENT_RE = /\b(?:would|will\w*|wurd\w*)\b/i;
const LANGUAGE_CAPABILITY_AUX_RE = /\b(?:be\s+able(?:\s+to)?|able\s+to|can|could|kann\w*|konn\w*|pouv\w*|peux|peut|pode\w*|pued\w*|podr\w*|puoi|puo|posso|potete|consegue\w*)\b/i;
const LANGUAGE_LEVEL_DESCRIPTION_RE = /\b(?:how|what)\s+(?:would|could)\s+you\s+(?:describe|rate|assess)\b[\s\S]{0,120}\b(?:proficiency|fluency|level|niveau|livello|kenntnis|kenntnisse)\b/i;
const LANGUAGE_ABILITY_QUESTION_RE = /\b(?:speak(?:ing)?|spoken|understand\w*|use\w*|sprech\w*|parl\w*|conosc\w*|connaiss\w*|kenntnis\w*|know(?:ledge)?|skill\w*|proficien(?:cy|t)|fluenc\w*|fluent|level|niveau|livello|ability|able|communicat\w*|written|writ\w*|oral|mundlich|schriftlich|ecrit|native|mother tongue|muttersprache|sprachkenntnis\w*|[abc][12])\b/i;
const LANGUAGE_CONTEXT_RE = /\b(?:language|languages|lingua|lingue|langue|langues|sprache|sprachen|fremdsprache|fremdsprachen|idioma|idiomas|linguagem|linguagens)\b/i;
const UNKNOWN_LANGUAGE_TARGET_RE = /\b(?:learn\w*|study\w*|speak\w*|understand\w*|use\w*|sprech\w*|parl\w*|appr\w*|impar\w*|lern\w*|etudier\w*|habl\w*|estudi\w*)\s+(?:(?:the|a|an|le|la|les|der|die|das|un|une|el|los|las)\s+)?\p{Lu}[\p{L}]{2,}\b/u;

const fold = (value) => String(value ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .replace(/ß/gi, 'ss').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const LANGUAGE_NAME_LABELS = Object.values(LANGUAGE_NAMES).flat().map(fold).sort((a, b) => b.length - a.length);
const LANGUAGE_CONTEXT_LABEL_SUFFIXES = [
  'spoken languages', 'foreign languages', 'language proficiency', 'language skills', 'languages', 'language',
  'lingue parlate', 'lingue straniere', 'conoscenze linguistiche', 'lingua parlata', 'lingua straniera',
  'competences linguistiques', 'langues parlees', 'langues etrangeres', 'langue', 'langues',
  'sprachkenntnisse', 'fremdsprachen', 'sprachen', 'fremdsprache', 'sprache',
  'idiomas', 'idioma', 'linguagens', 'linguagem', 'lingue', 'lingua',
].map(fold).sort((a, b) => b.length - a.length);

function includesName(text, name) {
  const normalizedName = fold(name).replace(/\s+/g, ' ');
  const escaped = normalizedName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
  return new RegExp(`(?:^|[^\\p{L}])${escaped}(?![\\p{L}])`, 'u').test(text);
}

/** Language codes named in a question or CV entry. */
export function languageCodesIn(value) {
  const text = fold(value);
  if (!text) return [];
  return Object.entries(LANGUAGE_NAMES)
    .filter(([, names]) => names.some((name) => includesName(text, name)))
    .map(([code]) => code);
}

// A language a question names only to leave it out: «oltre all’italiano», "besides Italian", «neben Italienisch»,
// «en plus de l’italien». Read on folded text.
const LANGUAGE_NAME_SOURCE = LANGUAGE_NAME_LABELS.map((name) => name.replace(/\s+/g, '\\s+')).join('|');
const EXCLUSION_FILLER_SOURCE = '(?:\\s+(?:a|al|all|alla|allo|ad|il|l|la|lo|le|di|de|del|dell|della|du|d|da|dal|dall|dalla|the|to|for|from|der|die|das|dem|den|zu|zum|zur|von|vom|als|que|your|tua|lingua|langue|language|sprache))*';
const LANGUAGE_EXCLUSION_RE = new RegExp(`\\b(?:oltre|in\\s+aggiunta|divers[aeio]|eccetto|tranne|salvo|esclus[aeio]|a\\s+parte|besides|other\\s+than|apart\\s+from|aside\\s+from|except|excluding|in\\s+addition\\s+to|beyond|different\\s+from|neben|ausser|zusatzlich|abgesehen|ander\\w*\\s+als|en\\s+plus|outre|hormis|excepte|sauf|en\\s+dehors|autres?\\s+que|differentes?)${EXCLUSION_FILLER_SOURCE}\\s+(?:${LANGUAGE_NAME_SOURCE})(?:(?:\\s+(?:and|or|e|ed|o|und|oder|et|ou))?${EXCLUSION_FILLER_SOURCE}\\s+(?:${LANGUAGE_NAME_SOURCE}))*(?![\\p{L}])`, 'gu');
const OTHER_LANGUAGE_RE = /\b(?:altr[aeio]|ulterior[ei]|another|other|additional|further|any|weiter\w*|ander\w*|zusatzlich\w*|autres?|supplementaires?|quali|quale|which|what|welche\w*|quelles?|nessun\w*|none)\b/;
const SPOKEN_LANGUAGE_RE = /\b(?:lingu[ae]|languages?|langues?|\w*sprachen?|idiomas?)\b/;
const NATIONAL_LANGUAGE_RE = /\b(?:nazional\w*|national\w*|landessprachen?|amtssprachen?|ufficial\w*|official|offiziell\w*|officielles?)\b/;
// A group of languages the CV's list cannot tell apart from the others.
const LANGUAGE_GROUP_RE = /\b(?:program\w*|ue|eu|europ\w*|asia\w*|asie|slav\w*|slaw\w*|balcan\w*|balkan\w*|scandinav\w*|skandinav\w*|segni|sign|signes|gebarden\w*|dialett\w*|dialect\w*|dialekt\w*)\b/;
const SWISS_NATIONAL_LANGUAGES = Object.freeze(['de', 'fr', 'it', 'rm']);

/** The languages a question leaves out («oltre all’italiano»): their level is not what it asks. */
export function excludedLanguageCodes(question) {
  const text = fold(question).replace(/\s+/g, ' ');
  return [...new Set([...text.matchAll(LANGUAGE_EXCLUSION_RE)].flatMap((match) => languageCodesIn(match[0])))];
}

/** The languages a question asks about: none when the only ones it names are left out. */
export function askedLanguageCodes(question) {
  const codes = languageCodesIn(question);
  if (!codes.length) return codes;
  const excluded = excludedLanguageCodes(question);
  return codes.every((code) => excluded.includes(code)) ? [] : codes;
}

/**
 * A question on the languages the candidate speaks beside the ones it names («Parli un’altra lingua nazionale oltre
 * all’italiano?»), or null. `only` lists the languages it accepts when it limits them to the Swiss national ones.
 * @returns {{excluded:string[], only:readonly string[]|null}|null}
 */
export function otherLanguagesAsked(question) {
  const text = fold(question).replace(/\s+/g, ' ');
  if (!text || askedLanguageCodes(text).length || !OTHER_LANGUAGE_RE.test(text) || !SPOKEN_LANGUAGE_RE.test(text)
    || LANGUAGE_GROUP_RE.test(text) || !isLanguageAbilityQuestion(text)) return null;
  const excluded = excludedLanguageCodes(text);
  return excluded.length ? { excluded, only: NATIONAL_LANGUAGE_RE.test(text) ? SWISS_NATIONAL_LANGUAGES : null } : null;
}

/** The language code of a profile entry such as "Deutsch B2" or "de-CH". */
export function languageCodeOf(value) {
  const text = String(value ?? '').trim();
  const exact = /^([a-z]{2})(?:[-_]\w+)?$/i.exec(text)?.[1]?.toLowerCase();
  if (exact && Object.hasOwn(LANGUAGE_NAMES, exact)) return exact;
  const codes = languageCodesIn(text);
  return codes.length === 1 ? codes[0] : '';
}

/** Whether the entire value is a recognized language name or language code. */
export function isLanguageNameOnly(value) {
  const text = fold(value).replace(/\s+/g, ' ').trim();
  if (!text) return false;
  const exactCode = /^([a-z]{2})(?:[-_]\w+)?$/i.exec(String(value ?? '').trim())?.[1]?.toLowerCase();
  if (exactCode && Object.hasOwn(LANGUAGE_NAMES, exactCode)) return true;
  return Object.values(LANGUAGE_NAMES).some((names) => names.some((name) => fold(name) === text));
}

/** Whether the value mentions a language-context term. */
export function hasLanguageContext(value) {
  return LANGUAGE_CONTEXT_RE.test(fold(value));
}

function isRecognizedLanguageNameList(value) {
  let remaining = fold(value);
  if (!remaining) return false;
  while (remaining) {
    const name = LANGUAGE_NAME_LABELS.find((candidate) => remaining === candidate || remaining.startsWith(`${candidate} `));
    if (!name) return false;
    remaining = remaining.slice(name.length).trim();
    if (!remaining) return true;
    const connector = /^(?:and|or|und|et|e|y)\s+/.exec(remaining);
    if (connector) remaining = remaining.slice(connector[0].length).trim();
  }
  return true;
}

/** Whether the value is a language section label or a recognized language list label. */
export function isLanguageContextLabel(value) {
  const text = fold(value);
  if (!text) return false;
  if (LANGUAGE_SECTION_TITLE_RE.test(text)) return true;
  const suffix = LANGUAGE_CONTEXT_LABEL_SUFFIXES.find((candidate) => text.endsWith(` ${candidate}`));
  return Boolean(suffix) && isRecognizedLanguageNameList(text.slice(0, -(suffix.length)).trim());
}

function languageCodesForEntry(value) {
  const text = fold(value).replace(/\b[abc][12]\b/g, '').replace(/\s+/g, ' ').trim();
  const exactCode = /^([a-z]{2})(?:[-_]\w+)?$/i.exec(String(value ?? '').trim())?.[1]?.toLowerCase();
  if (exactCode && Object.hasOwn(LANGUAGE_NAMES, exactCode)) return [exactCode];
  const codes = languageCodesIn(text);
  if (codes.length !== 1) return [];
  // A single recognized substring is not enough: `German / Xhosa` must not
  // become a complete German-only entry just because Xhosa is unknown here.
  return LANGUAGE_NAMES[codes[0]].some((name) => fold(name) === text) ? codes : [];
}

/** Whether a question asks about current language ability rather than intent or willingness to learn. */
export function isLanguageAbilityQuestion(value) {
  const text = fold(value);
  if (LANGUAGE_PREFERENCE_RE.test(text) || STRONG_LANGUAGE_INTENT_RE.test(text)) return false;
  if (MODAL_LANGUAGE_INTENT_RE.test(text) && !LANGUAGE_CAPABILITY_AUX_RE.test(text) && !LANGUAGE_LEVEL_DESCRIPTION_RE.test(text)) return false;
  return LANGUAGE_ABILITY_QUESTION_RE.test(text)
    && (languageCodesIn(text).length > 0 || LANGUAGE_CONTEXT_RE.test(text));
}

/** Whether a question asks about language intent rather than current ability. */
export function isLanguageIntentQuestion(value) {
  const raw = String(value ?? '');
  const text = fold(value);
  const namesLanguages = languageCodesIn(text).length > 0
    || LANGUAGE_CONTEXT_RE.test(text);
  const preference = LANGUAGE_PREFERENCE_RE.test(text);
  const strongIntent = STRONG_LANGUAGE_INTENT_RE.test(text);
  const modalIntent = MODAL_LANGUAGE_INTENT_RE.test(text)
    && !LANGUAGE_CAPABILITY_AUX_RE.test(text)
    && !LANGUAGE_LEVEL_DESCRIPTION_RE.test(text);
  return (preference || strongIntent || modalIntent)
    && (namesLanguages || UNKNOWN_LANGUAGE_TARGET_RE.test(raw));
}

export function explicitLanguageEntries(profile) {
  return (Array.isArray(profile?.languages) ? profile.languages : [])
    .filter((item) => String(item?.language ?? '').trim());
}

/** Whether every listed language entry names exactly one recognized language. */
export function hasCompleteLanguageList(profile) {
  const rawEntries = Array.isArray(profile?.languages) ? profile.languages : [];
  const entries = explicitLanguageEntries(profile);
  const candidateConfirmedComplete = profile?.candidateLanguagesConfirmed === true
    && profile?.languagesExplicitList === true
    && profile?.languagesListTruncated !== true
    && entries.length === rawEntries.length
    && entries.every((item) => languageCodesForEntry(item.language).length === 1);
  return candidateConfirmedComplete || (entries.length > 0
    && entries.length === rawEntries.length
    && entries.every((item) => languageCodesForEntry(item.language).length === 1));
}

/** Whether the CV has a dedicated heading that introduces its spoken-language list. */
export function hasExplicitLanguageSection(cvText) {
  return String(cvText ?? '').split(/\r?\n/).some((line) => {
    const normalized = fold(line).replace(/\s+/g, ' ').trim();
    if (LANGUAGE_SECTION_TITLE_RE.test(normalized)) return true;
    const inline = /^(.*?)\s*[:\-–—]\s*\S/.exec(normalized);
    return Boolean(inline && LANGUAGE_SECTION_TITLE_RE.test(inline[1].replace(/\s*\([^)]*\)\s*$/, '').trim()));
  });
}

/**
 * Whether a current-ability question names one language absent from a
 * non-empty list of individually recognized entries. Missing or ambiguous
 * entries keep absence unknown.
 */
export function languageExplicitlyAbsent(profile, question) {
  if (profile?.languagesExplicitList !== true || profile?.languagesListTruncated === true) return false;
  const entries = explicitLanguageEntries(profile);
  if (!hasCompleteLanguageList(profile)) return false;
  const text = String(question ?? '');
  if (!isLanguageAbilityQuestion(text)) return false;
  const requested = askedLanguageCodes(text);
  if (requested.length !== 1) return false;
  const listed = new Set(entries.map((item) => languageCodesForEntry(item.language)[0]));
  return !listed.has(requested[0]);
}

/** The one explicitly listed entry for a language, if its name is recognized. */
export function explicitLanguageEntry(profile, code) {
  if (!code) return null;
  return explicitLanguageEntries(profile).find((item) => languageCodeOf(item.language) === code) || null;
}
