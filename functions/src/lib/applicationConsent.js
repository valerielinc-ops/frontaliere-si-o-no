import { NATIONALITY_FIELD_RE, WORK_AUTHORISATION_RE } from './permitStatus.js';

// The one reading of what an application's own notice asks: a required box
// (plan.mjs, ownConsent) and a control or dialog of a notice (portal.mjs) both
// ask here. What this language does not cover stays unknown.

// A soft hyphen or a zero-width mark splits a word only for a reader of code points.
const plain = value => String(value || '').replace(/\p{Cf}/gu, '').normalize('NFD').replace(/[̀-ͯ]/g, '')
  .toLowerCase().replace(/['’`]/g, ' ').replace(/\s+/g, ' ').trim();
const PRIVACY = /privacy|datenschutz|datenverarbeitung|data protection|data processing|processing (?:of )?(?:(?:my|your|the|personal) )*data|protezione (?:dei )?dati|trattamento (?:(?:dei|di|miei|tuoi|propri) )*dati|informativa|protection des donnees|traitement (?:(?:de|des|mes|vos) )*donnees|confidentialite/;
const APPLICATION_TERMS = /(?:application|bewerbung|candidatur[ae]).{0,100}(?:terms|conditions|bedingungen|agb|termini|condizioni)|(?:terms|conditions|bedingungen|agb|termini|condizioni).{0,100}(?:application|bewerbung|candidatur[ae])/;
const NEGATED = /\b(?:do(?:es)? not|don t|doesn t|cannot|can t|can not|unable to|not able to|will not|won t|shall not|shan t) (?:accept|agree|consent)|\b(?:non|nein|nicht) (?:accett|acconsent|accept|agree|consent|akzept|stimm)|\bn accepte pas|\b(?:accepte|akzeptiere|stimme) (?:pas|nicht)|\b(?:refus\w*|rifiut[oa]|verweiger\w*)\b/;

const OTHER_TERMS = /vermittlungsburo|personalvermittl|placement agency|recruit(?:ment|ing) agency|staffing agency|agenzia (?:per il lavoro|di collocamento|interinale)|agence (?:de placement|de recrutement)|erfolgsbasis|success fee|membership|subscription|abonnement|abbonamento|purchase|purchasing|agency terms|commercial terms|conditions de vente|condizioni di vendita|verkaufsbedingungen|credit check|background check|medical examination|drug test/;
const factSource = String.raw`permit|bewilligung|permesso di (?:lavoro|soggiorno|domicilio)|\bvisa\b|passport|passaport|passeport|reisepass|ausweis|patente|f[üu]hrerschein|fahrausweis|driving licen[cs]e|permis de (?:conduire|travail|séjour)|\b[abc][12]\b|years? of|berufserfahrung|anni di esperienza|ann[ée]es d.exp[ée]rience|strafregister|casellario|criminal|\bdiplom|\bdegree\b|abschluss|\blaurea\b|certificat|attestat|zeugnis|\bexperience\b|\berfahrung\b|\besperienza\b|qualification|requirements|voraussetzungen|requisiti|maggiorenn|volljahr|\bmajeur\b|\bover\s+18\b`;
// Do not reuse the broad field-role regex here: bare «naissance» also occurs
// inside the harmless French «connaissance» acknowledgement wording.
const BIRTH_FACT_SOURCE = String.raw`\bbirth(?:day|date|place)?\b|\bgeburts?(?:datum|tag|ort|land)?\b|\bnascita\b|\bnat[oa]\b|\bnaissance\b`;
const FACTS = new RegExp([factSource, BIRTH_FACT_SOURCE, NATIONALITY_FIELD_RE.source, WORK_AUTHORISATION_RE.source].join('|'), 'i');
const ACCURACY = /(?:information|details|answers|angaben|informationen|dati|informazioni|renseignements).{0,80}(?:true|accurate|correct|complete|truthful|wahr|richtig|vollstandig|veritier|corrett|veriti|esatt|sincere|exact|complet)/;
const GENERIC_TERMS = /\bterms\b|nutzungsbedingungen|teilnahmebedingungen|\bagb\b|termini|condizioni|conditions generales|conditions d utilisation/;

// A privacy word is not authority for the rest of a sentence. Every word
// must stay in the closed language of reading/accepting this notice.
// New declarations, qualifications or other purposes remain unknown.
const PRIVACY_WORDS = new Set(`declare declared declares dichiaro dichiara dichiariamo aver avere fini erklare erklaere erklart i me my myself you your yours we our the a an and or to of for in on by with under as per that this these have has having am are is been be it its here hereby do yes please kindly read reading review reviewed understood understand acknowledge acknowledged acknowledgment consent consenting accept accepts accepted accepting agree agreed agreement clicking click confirming confirm accordance pursuant subject comply complies provided provide provision provisions required mandatory erforderlich pflichtfeld obbligatorio obbligatoria obligatoire obligatorisch terms conditions application applications candidate candidates applicant applicants applying privacy policy policies statement statements notice notices protection processing process processed collection collected collecting storage storing stored electronic electronically personal data information handling use using accordance
  io ho do permesso me mia mie miei mio tu tuo tua tuoi tue noi nostri nostri il lo la le gli l dei degli delle della dello dell di del al alla allo all ai agli alle a da dal dalla sul sulla in con su per e ed o secondo sensi disposizioni materia si prega ti vi preghiamo favore accetto accetta accetti accettate accettare accettazione acconsento consenso consento autorizzo autorizzazione letto letta leggere leggi legga leggete leggo lettura prendi prenda prendere compreso compresa comprendo preso visione informativa dichiarazione trattamento trattati trattare protezione dati personali memorizzazione elettronica elettronico conservazione candidatura candidature candidato candidati condizioni termini sensi
  ich mir mich mein meine meiner meinen meines du dir dich dein deine ihrer ihre ihren ihrem sie wir uns unser unsere der die das des den dem ein eine einer eines einem einen und oder zu zur zum von im in am an fur mit nach gemaess gemass laut dass diese dieser dieses diesen hiermit bitte habe haben gelesen lesen lese lies verstanden verstehe akzeptiere akzeptieren akzeptiert stimme stimmen zustimmen zustimmung einwillige einwilligung einverstanden einverstandniserklarung erklarung erklarungen datenschutz datenschutzerklarung datenschutzerklaerung datenschutzhinweis datenschutzhinweise datenschutzbestimmungen datenschutzrichtlinie datenschutzrichtlinien datenschutzinformation datenschutzinformationen datenschutzmitteilung daten personenbezogenen personenbezogener personlichen verarbeitung verarbeiten speicherung elektronischen elektronischer elektronische bewerbung bewerbungen bewerber bewerberin nutzungsbedingungen bewerbungsbedingungen hinweise bestimmungen
  je moi mon ma mes me vous votre vos nous nos le la les l de des du d au aux a par pour en avec sur et ou que cette ce ces j ai lu lire lis lisez veuillez merci prenez prendre pris prise connaissance compris comprends accepte acceptez accepter acceptation consens consentement autorise autorisation conformement dispositions matiere politique declaration confidentialite protection traitement donnees personnelles conservation electronique candidature candidatures candidat candidats conditions generales utilisation`.split(/\s+/));
// The notice's owner is a name, not a claim: «dei dati dell'EOC», «Datenschutzerklärung der Stadt Zürich»,
// «privacy policy of Acme AG». Only capitalised words right after the notice noun and its preposition are read as
// that name; every other word must still belong to the closed language above, and the fact, accuracy and
// optional-purpose guards read the whole sentence, name included.
const NOTICE_OWNER = /((?:dati|data|daten|donn[eé]es|privacy|datenschutz\p{L}*|protezione|protection|policy|notice|informativa|statement)\s+(?:dell|dello|della|degli|del|di|of|der|des|de|du|von|d)(?:\s+the)?[\s'’]+)(?:\p{Lu}[\p{L}\p{N}&.-]*)(?:\s+\p{Lu}[\p{L}\p{N}&.-]*){0,3}/giu;
const withoutNoticeOwner = value => String(value ?? '').replace(/\p{Cf}/gu, '').replace(NOTICE_OWNER, '$1');
const positiveLanguage = value => plain(withoutNoticeOwner(value)).replace(/&/g, ' and ').split(/[^a-z0-9]+/).filter(Boolean).every(word => PRIVACY_WORDS.has(word));

export const isConsentPurpose = value => {
  const text = plain(value);
  const privacyShape = privacyReviewAcknowledgmentShape(value);
  return Boolean(isPrivacyReviewAcknowledgment(value)
    || (!privacyShape.shape && text && positiveLanguage(value) && !NEGATED.test(text) && !FACTS.test(text)
      && !OTHER_TERMS.test(text) && !ACCURACY.test(text)
      && (PRIVACY.test(text) || APPLICATION_TERMS.test(text))
      && !isOptionalPurpose(text)));
};
const applicationPurpose = text => isConsentPurpose(text) && (!GENERIC_TERMS.test(text) || APPLICATION_TERMS.test(text));

// A control that asks to read and accept, in the tenant's words: both verbs of
// one language, in order, in one clause, the notice before, after or between
// them. What is accepted is judged by the purpose above, as for a required box.
const NOTICE_REQUEST = new RegExp([
  ['lies|lese|lesen', 'und', 'akzeptiere|akzeptieren|stimme|stimmen|zustimmen'],
  ['leggi|legga|leggete|leggere|leggo|prendi visione|prenda visione|prendere visione', 'e|ed', 'accetta|accetti|accettate|accettare|accetto'],
  ['lis|lisez|lire|prenez connaissance|prendre connaissance', 'et', 'accepte|acceptez|accepter|j accepte'],
  ['read|review', 'and', 'accept|agree'],
].map(([read, join, accept]) => `(?<![a-z0-9])(?:${read})(?: [^.!?;:]{0,80}?)??(?: (?:${join}) | ?[&+] ?)(?:${accept})(?![a-z0-9])`).join('|'));
export const isNoticeRequest = value => NOTICE_REQUEST.test(plain(value));
// Self-contained so the extension serializes this exact guard, without a second vocabulary.
export function isOptionalPurpose(...values) {
  const rawText = values.join(' ').replace(/\p{Cf}/gu, '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/['’`]/g, ' ').replace(/\s+/g, ' ').trim();
  // Deletion/retention disclaimers ("we delete your data within 3 months,
  // unless you agree that we keep it for future positions") explain the current
  // application's erasure rule rather than requesting optional future storage.
  const text = rawText.replace(
    /(\b(?:delet\w*|eras\w*|elimin\w*|cancell\w*|supprim\w*|losch\w*|loesch\w*)\b[^.!?;:\r\n]{0,80}),?\s*\b(?:unless|except(?:\s+if)?|a\s+meno\s+che(?:\s+non)?|salvo\s+che(?:\s+non)?|sofern\s+(?:sie\s+)?nicht|es\s+sei\s+denn|a\s+moins\s+que(?:\s+vous\s+n)?)\b[^.!?;:\r\n]{0,120}\b(?:future\s+(?:openings|opportunities|positions|vacancies)|altre\s+(?:posizioni|offerte)|weitere\s+stellen|andere\s+stellen|autres\s+(?:postes|offres))\b[^.!?;:\r\n]{0,40}/g,
    '$1',
  );
  return /newsletter|marketing|\bwerbung\b|pubblicit|promozion|promotion|offerte|angebote|job.?alert|job.?abo|talent.?pool|future (?:openings|opportunities|positions|vacancies)|other (?:companies|vacancies|positions)|weitere stellen|andere stellen|altre (?:posizioni|offerte|societa)|autres (?:postes|offres|societes)|third part|dritte|\bterzi\b|\btiers\b|whatsapp|cookie|(?:shar(?:e|ed|ing)|disclos(?:e|ed|ing|ure)|transfer(?:red|ring)?)(?: [^.!?;:\r\n]{0,60})? (?:with|to) (?:(?:a|our|selected|trusted|commercial|third party|other) )*partners?\b|(?:weitergabe|weitergeben|teilen|ubermittlung|ubermitteln)(?: [^.!?;:\r\n]{0,60})? (?:an|mit) (?:(?:die|den|unsere|unseren|ausgewahlte|ausgewahlten) )*partner(?:firmen|unternehmen|n)?\b|(?:condivisione|condividere|condivido|condividi|condividiamo|trasmissione|trasmettere)(?: [^.!?;:\r\n]{0,60})? (?:con|ai|a) (?:(?:i|le|nostri|nostre|selezionati|selezionate) )*partner\b|(?:partage|partager|transmission|transmettre)(?: [^.!?;:\r\n]{0,60})? (?:avec|aux|a) (?:(?:nos|les|des|leurs) )*partenaires?\b/.test(text);
}

/**
 * The candidate authorizes processing only for this application's personal
 * data. Optional purposes, declarations about candidate facts and ambiguous
 * native controls remain outside this owner default.
 */
export function isApplicationDataProcessingConsent(value, ...semanticMetadata) {
  const text = String(value || '').replace(/\p{Cf}/gu, '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/['’`]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!text || hasConsentContradiction(text, ...semanticMetadata)) return false;
  const asksConsent = /\b(?:consent\w*|acconsent\w*|accett\w*|agree\w*|accept\w*|einwillig\w*|zustimm\w*|akzeptier\w*|accepter\w*|autoris\w*|autoriz\w*)\b/.test(text);
  // A declaration is welcome only as «I have read and understood» the notice: «Dichiaro di avere un permesso B.
  // Accetto…» states a fact the candidate alone can make, in the same box.
  const declares = /\b(?:dichiaro|dichiara|dichiariamo|declare|declares|erklare|erklaere)\b/;
  const declaresReading = /\b(?:dichiaro|dichiara|dichiariamo|declare|declares|erklare|erklaere)\b[^.!?]{0,24}\b(?:aver|avere|have|habe|ai|ho)\s+(?:letto|read|gelesen|lu|compreso|preso visione|understood|verstanden|compris)\b/;
  if (text.split(/[.!?;]+/).some(sentence => declares.test(sentence) && !declaresReading.test(sentence))) return false;
  const processesData = /\b(?:process\w*|tratt\w*|verarbeit\w*|trait\w*)\b/.test(text);
  const personalData = /\b(?:personal data|personal information|dati personali|dati di carattere personale|personenbezogen\w* daten|personliche daten|persoenliche daten|donnees personnelles|donnees a caractere personnel)\b/.test(text);
  return asksConsent && processesData && personalData;
}

/**
 * A text acknowledgement of the application's privacy notice and the right to
 * access, correct, delete or withdraw consent. It is deliberately narrower
 * than the generic privacy grammar: a privacy-looking text field alone is not
 * enough to authorize an answer.
 */
export function isApplicationPrivacyRightsAcknowledgment(value, ...semanticMetadata) {
  const text = plain(value);
  if (!text || hasConsentContradiction(text, ...semanticMetadata)) return false;
  const readNotice = [
    /\b(?:i have|i ve) read\b[^.!?]{0,100}\b(?:privacy|data protection|data processing)\b/,
    /\b(?:ho|io ho) letto\b[^.!?]{0,100}\b(?:privacy|informativa|protezione dei dati)\b/,
    /\bich habe\b[^.!?]{0,100}\b(?:datenschutz\w*|daten\w*schutz)\b[^.!?]{0,30}\bgelesen\b/,
    /\bj ai lu\b[^.!?]{0,100}\b(?:confidentialite|protection des donnees|politique)\b/,
  ].some(pattern => pattern.test(text));
  const rights = [
    /\b(?:i know|i can|can request)\b[^.!?]{0,180}\b(?:access|correction|deletion|withdraw|revoke)\w*\b/,
    /\b(?:so|so di poter)\b[^.!?]{0,180}\b(?:accesso|rettifica|cancellaz\w*|revoc\w*)\b/,
    /\b(?:ich weiss|ich weiß|ich kann)\b[^.!?]{0,180}\b(?:zugang|berichtigung|losch\w*|widerruf\w*)\b/,
    /\b(?:je sais|je peux|peux demander)\b[^.!?]{0,180}\b(?:acces|rectif\w*|suppression|revoqu\w*|retir\w*)\b/,
  ].some(pattern => pattern.test(text));
  const captionPrivacyRights = [
    /\b(?:privacy|data\s+protection|personal\s+data)\s+rights?\b[^.!?]{0,60}\b(?:withdrawal|withdraw|revocation|revoke)\b[^.!?]{0,60}\b(?:acknowledg\w*|confirm\w*)\b/,
    /\b(?:diritti\s+(?:sulla\s+|alla\s+|di\s+)?(?:privacy|protezione\s+dei\s+dati|riservatezza))\b[^.!?]{0,60}\b(?:revoca|ritiro)\b[^.!?]{0,60}\b(?:riconosciut\w*|conferm\w*|presa\s+visione)\b/,
    /\b(?:datenschutzrechte|rechte\s+auf\s+datenschutz)\b[^.!?]{0,60}\b(?:widerruf\w*|rucknahme)\b[^.!?]{0,60}\b(?:anerkannt|bestatigt|zur\s+kenntnis)\b/,
    /\b(?:droits\s+(?:a\s+la\s+|relatifs\s+a\s+la\s+)?(?:confidentialite|protection\s+des\s+donnees))\b[^.!?]{0,60}\b(?:retrait|revocation)\b[^.!?]{0,60}\b(?:reconnus?|confirmes?)\b/,
  ].some(pattern => pattern.test(text));
  return (readNotice && rights) || captionPrivacyRights;
}

/**
 * Portal GDPR consent prompt (e.g. Zoho Recruit's "Consent Preference"
 * checkbox `$Consent_Preference_Submit` labelled "Please provide your Consent*").
 * Requires explicit application consent-section / identifier evidence and still
 * passes through `hasConsentContradiction` so marketing or fact fields fail closed.
 */
export function isPortalConsentPreferencePrompt(value, ...semanticMetadata) {
  const text = plain(value);
  if (!text || hasConsentContradiction(text, ...semanticMetadata)
    || NEGATED.test(text) || FACTS.test(text) || OTHER_TERMS.test(text)
    || ACCURACY.test(text) || isOptionalPurpose(text)) {
    return false;
  }
  const asksConsent = [
    /\b(?:please\s+)?(?:provide|give|confirm|grant|express|indicate)\b[^.!?]{0,30}\b(?:your\s+)?consent\b/,
    /^\s*(?:your\s+)?consent\s*\*?\s*$/,
    /\b(?:per\s+favore\s+)?(?:esprimi|fornisci|conferma|presta|dai|indica)\b[^.!?]{0,30}\b(?:il\s+tuo\s+)?consenso\b/,
    /\b(?:bitte\s+)?(?:erteilen|geben|bestatigen)\s+sie\s+(?:ihre\s+)?einwilligung\b/,
    /\b(?:veuillez\s+)?(?:fournir|donner|confirmer|exprimer)\b[^.!?]{0,30}\b(?:votre\s+)?consentement\b/,
  ].some(pattern => pattern.test(text));
  if (!asksConsent) return false;
  const contexts = [];
  const identifiers = privacySemanticIdentifiers(...semanticMetadata);
  for (const source of semanticMetadata) {
    if (!source || typeof source !== 'object' || Array.isArray(source)) continue;
    for (const key of ['context', 'section', 'description', 'ariaLabel', 'title']) {
      if (typeof source[key] === 'string' && source[key].trim()) contexts.push(source[key]);
    }
    if (Array.isArray(source.labels)) {
      for (const item of source.labels) if (typeof item === 'string' && item.trim()) contexts.push(item);
    }
  }
  const hasConsentPreferenceId = identifiers.some(id => /\$?consent[_-]?preference[_-]?submit\b/i.test(id));
  const hasConsentPreferenceSection = contexts.some(item =>
    /^(?:consent\s+preference|preferenz[ae]\s+(?:di|del)\s+consenso|einwilligungspraferenz|preference\s+de\s+consentement)(?:\s*·.*)?$/i.test(plain(item)),
  );
  const contextPlain = plain(contexts.join(' '));
  const hasApplicationProcessingCopy = /\b(?:process\w*|tratt\w*|verarbeit\w*|trait\w*)\b/.test(contextPlain)
    && /\b(?:personal data|personal information|dati personali|personenbezogen\w* daten|donnees personnelles)\b/.test(contextPlain)
    && /\b(?:application|candidatur\w*|bewerbung|selection\s+process|recruiting)\b/.test(contextPlain);
  return hasConsentPreferenceId || hasConsentPreferenceSection || hasApplicationProcessingCopy;
}

/**
 * Choose the shortest clearly described data-retention option for this
 * application. A current-application deletion option outranks every duration;
 * future-purpose options authorize a distinct use and are never selected by
 * this default, even when they include a numeric term. Unknown or tied
 * catalogues stay unanswered.
 */
export function minimumDataRetentionOption(options, question = '') {
  const normalize = value => String(value ?? '').replace(/\p{Cf}/gu, '').normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/['’`]/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ').trim().replace(/\s+/g, ' ');
  const selectionPrompt = /^(?:(?:please )?(?:choose|select)(?: (?:one|a|an|the|your))?(?: (?:option|answer|response|choice|retention period|period|duration|term))?|(?:seleziona(?:re)?|selezioni|scegli(?:ere)?)(?: (?:un|uno|una|il|la|l))?(?: (?:opzione|risposta|durata|periodo|scelta|termine|voce|valore))?|(?:bitte )?(?:wahlen|auswahlen)(?: sie)?(?: (?:ein|eine|einen|einer|den|die|das))?(?: (?:option|auswahl|antwort|dauer|frist|zeitraum))?(?: aus(?: der liste)?)?|(?:veuillez )?(?:selectionnez?|selectionner|choisir|choisissez)(?: (?:un|une|le|la|les|votre))?(?: (?:option|reponse|choix|duree|periode|selection))?|aucune selection|keine auswahl|no selection|nothing selected)$/;
  const rows = (Array.isArray(options) ? options : []).map(option => {
    const label = typeof option === 'string' ? option : String(option?.label ?? option?.value ?? '');
    const value = typeof option === 'string' ? label : String(option?.value ?? label);
    const purpose = [...new Set([label.trim(), value.trim()].filter(Boolean))].join('. ');
    return { label: label.trim(), value: [...new Set([normalize(label), normalize(value)].filter(Boolean))].join(' '), purpose };
  }).filter(option => option.label && option.value && !selectionPrompt.test(normalize(option.label)));
  if (!rows.length) return '';

  const durationFactor = { day: 1, week: 7, month: 30, year: 365 };
  const durationUnit = /\b(days?|giorn[io]|tage?n?|jours?)\b/;
  const weekUnit = /\b(weeks?|settimane?|wochen|semaines?)\b/;
  const monthUnit = /\b(months?|mes(?:e|i)|monate?n?|mois)\b/;
  const yearUnit = /\b(years?|ann(?:o|i)|jahre?n?|ans?)\b/;
  const durationPattern = /\b(\d{1,3}(?:[.,]\d{1,2})?|one|uno|un|une|ein|eins|eine|two|due|zwei|deux|three|tre|drei|trois|four|quattro|vier|quatre|five|cinque|funf|fuenf|cinq|six|sei|sechs)\s*(days?|giorn[io]|tage?n?|jours?|weeks?|settimane?|wochen|semaines?|months?|mes(?:e|i)|monate?n?|mois|years?|ann(?:o|i)|jahre?n?|ans?)\b/g;
  const numberWords = { one: 1, uno: 1, un: 1, une: 1, ein: 1, eins: 1, eine: 1, two: 2, due: 2, zwei: 2, deux: 2,
    three: 3, tre: 3, drei: 3, trois: 3, four: 4, quattro: 4, vier: 4, quatre: 4, five: 5, cinque: 5, funf: 5,
    fuenf: 5, cinq: 5, six: 6, sei: 6, sechs: 6 };
  const retentionQuestionContext = /\b(?:retain\w*|retention\w*|stor(?:e|es|ed|ing|age)|(?:ge)?speicher\w*|stock\w*|keep\w*|kept|hold\w*|held|preserv\w*|conserv\w*|memorizz\w*|behalten\w*|aufbewahr\w*)\b/.test(normalize(question));
  const deletionWords = /\b(?:delet\w*|elimin\w*|cancell\w*|delete|supprim\w*|losch\w*|loesch\w*)\b/;
  const rejectedApplicationProcess = /\b(?:application|candidacy|candidature|bewerbung)\b(?: [a-z0-9]+){0,4} (?:is|was|were|has|have|had|gets?|got|a|est|sont|ete|werden|wurde)(?: [a-z0-9]+){0,2} (?:reject\w*|declin\w*|refus\w*|rejet\w*|abgelehnt|verworfen)\b/;
  // Rejection of the application itself leaves the deletion timing ambiguous.
  // Do not fall through to a longer-duration choice in that catalogue.
  if (rows.some(option => deletionWords.test(option.value) && rejectedApplicationProcess.test(option.value))) return '';
  const rank = option => {
    const value = option.value;
    const futureStorage = isOptionalPurpose(option.purpose);
    if (futureStorage) return Number.POSITIVE_INFINITY;

    const deletes = deletionWords.test(value);
    // normalize() turns English n't contractions into a word ending in n + "t".
    // Keep the negation and deletion in the same clause; words between them
    // may be arbitrarily long (“not under any circumstances ... delete”).
    const negationWords = /\b(?:not|never|no|non|nicht|nie|pas|aucun(?:e|s|es)?|kein\w*|\w+n t|cannot)\b/;
    const refusalWords = /\b(?:refus\w*|declin\w*|reject\w*|disagree\w*|unwilling\w*|unwillig\w*|reluctant\w*|rifiut\w*|verweiger\w*)\b/;
    const commaBoundary = '\u0001';
    // Never bridge an independent, conditional, or uncertain clause when filtering negated refusals.
    const refusalBridgeBoundaryWords = String.raw`(?:and|or|but|however|although|though|whereas|while|yet|instead|otherwise|because|since|therefore|so|ma|pero|bensi|mais|cependant|pourtant|toutefois|neanmoins|et|ou|aber|sondern|jedoch|hingegen|und|oder|e|ed|o|oppure|mas|sino|if|whether|ob|se|si|qualora|falls|wenn|sure|sur|certain\w*|uncertain|unsure|maybe|perhaps|probably|possibly|likely|think|believe|know|suppose|guess|doubt|credo|penso|pensare|forse|magari|incerto|incerta|certo|certa|sicur\w*|crois|pense|sais|savoir|doute|vielleicht|glaube|denke|weiss|wissen|unsicher|i|we|our|you|he|she|they|their|candidate|applicant|employer|company|recruiter\w*|hiring|team|organization|organisation|firm|management|hr|human|resources|board|committee|azienda|datore|societa|impresa|selezionator\w*|responsabile|commissione|employeur|entreprise|recruteur\w*|equipe|arbeitgeber|unternehmen|firma|personalabteilung|empresa|equipo|je|tu|il|elle|nous|notre|leur|vous|ils|elles|io|lui|lei|noi|voi|loro|ich|du|er|sie|wir|ihr|unser\w*|bewerber\w*|kandidat\w*|candidat\w*|candidato\w*|candidata\w*)`;
    const refusalBridge = String.raw`(?:${commaBoundary} )*(?:(?!\b${refusalBridgeBoundaryWords}\b)[a-z0-9]+ (?:${commaBoundary} )*){0,3}`;
    // Preserve an active answer such as “No, I refuse”, but do not bypass
    // negation filtering for “No, I did not refuse”.
    const startsWithNegativeAnswerAndFirstPersonRefusal = clauseText => {
      const normalized = clauseText.split(commaBoundary).join(' ').replace(/\s+/g, ' ').trim();
      const match = new RegExp(
        `^(?:no|non|nein) (?:i|we|io|ich|je|nous|noi|loro)\\b((?: [a-z0-9]+){0,3}) ${refusalWords.source}`,
      ).exec(normalized);
      return Boolean(match && !negationWords.test(match[1]));
    };
    const removeNegatedRefusal = clauseText => startsWithNegativeAnswerAndFirstPersonRefusal(clauseText)
      ? clauseText : clauseText.replace(
        new RegExp(`(?:${negationWords.source} ${refusalBridge}${refusalWords.source}|${refusalWords.source} ${refusalBridge}(?:pas|plus|jamais|nicht)\\b)`, 'g'),
        match => /\bnot only\b/.test(match) ? match : ' ',
      );
    const withoutWords = /\b(?:without|sans|ohne|senza)\b/;
    // Split before normalize(), which would otherwise erase Unicode clause dashes.
    const clauseGroups = option.purpose.split(/[.!?;:\r\n\u2012-\u2015]+|\s+-\s+/u);
    const commaClauseGroups = clauseGroups.map(clauseText => clauseText.split(',').map(normalize));
    const clauseTexts = commaClauseGroups.flat();
    const applicationOutcomeWords = String.raw`(?:selected|chosen|hired|accepted|approved|eligible|successful|rejected|declined|refused|selezionat\w*|assunt\w*|selectionne\w*|retenu\w*|choisi\w*|embauch\w*|ausgewahlt|ausgewaehlt|eingestellt|abgelehnt|abgelehn\w*|verworfen)`;
    const selectionConditionPattern = new RegExp(
      `\\b(?:if|unless|when|whenever|provided that|se|qualora|wenn|falls|si)\\b(?: [a-z0-9]+){0,12}(?: ${negationWords.source}(?: [a-z0-9]+){0,12})? \\b${applicationOutcomeWords}\\b`,
      'g',
    );
    const selectionCondition = clauseText => clauseText.replace(selectionConditionPattern, (match, offset, wholeClause) => {
      const conditionTail = wholeClause.slice(offset + match.length);
      const consentOrDataContext = /\b(?:consent\w*|einwillig\w*|zustimm\w*|daten|data|donnee\w*|personal|retention\w*|stor\w*|speicher\w*|privacy|protection|processing|traitement|permission|authoriz\w*|authoris\w*|agreement|option)\b/.test(match)
        || /^ (?:[a-z0-9]+ ){0,3}(?:consent\w*|einwillig\w*|zustimm\w*|agreement|authoriz\w*|authoris\w*)\b/.test(conditionTail)
        || (/(?:accepted|approved)$/.test(match)
          && /^ (?:[a-z0-9]+ ){0,3}(?:data|daten|donnee\w*|personal|retention\w*|stor\w*|privacy|protection|processing|traitement|permission|option)\b/.test(conditionTail));
      const applicantContext = /\b(?:application\w*|candidac\w*|candidatur\w*|bewerbung\w*|candidate\w*|applicant\w*|you|your|they|their|he|she|i|me|my|we|our|person|candidat\w*|bewerber\w*|jobseeker\w*)\b/.test(match);
      const activeCandidateRejection = /\b(?:i|you)\b(?: (?:have|has|had))? (?:rejected|refused|declined)\b/.test(match);
      const bareRejection = /^\b(?:if|unless|when|whenever|provided that|se|qualora|wenn|falls|si)\b rejected$/.test(match);
      const bareNonSelection = /^\b(?:if|unless|when|whenever|provided that|se|qualora|wenn|falls|si)\b (?:not|never|no|non|nicht|nie) (?:selected|chosen|hired|eligible|successful|selezionat\w*|assunt\w*|selectionne\w*|retenu\w*|choisi\w*|embauch\w*|ausgewahlt|ausgewaehlt|eingestellt)$/.test(match);
      return !consentOrDataContext && !activeCandidateRejection && (applicantContext || bareRejection || bareNonSelection) ? ' ' : match;
    });
    const scopedClauseGroups = commaClauseGroups.map(group => group.map(selectionCondition));
    const scopedClauseTexts = scopedClauseGroups.flat();
    const refusalAwareClauseGroups = scopedClauseGroups.map(group =>
      removeNegatedRefusal(group.join(` ${commaBoundary} `)));
    const refusalAwareClauseTexts = refusalAwareClauseGroups.flatMap(clauseText =>
      clauseText.split(commaBoundary).map(normalize));
    const negatesDeletion = refusalAwareClauseTexts.some(clauseText => {
      const negatesBeforeDeletion = new RegExp(`${negationWords.source}(?: [a-z0-9]+)* ${deletionWords.source}`);
      const affirmativeWithoutQualifier = /(?:(?:any|a|an|the|further|additional|undue|more|another|weitere|weiteren|ulteriore|ulteriori|plus|aucun|aucune) )*(?:delay|delai|verzoegerung|verzogerung|ritardo|indugio|hesitation|hesitance|esitazione|zogern|zogerung|attendre|waiting|warning|notice|reservation|interruption|prejudice|ado)\b/;
      // Keep positive modifiers such as “without delay” distinct from negated deletion.
      const withoutDeletion = new RegExp(
        `${withoutWords.source}(?! ${affirmativeWithoutQualifier.source})(?: [a-z0-9]+)* ${deletionWords.source}`,
      );
      return negatesBeforeDeletion.test(clauseText) || withoutDeletion.test(clauseText);
    });
    const currentApplicationWords = String.raw`(?:current application|this application|application process|questa candidatura|candidatura corrente|procedura di candidatura corrente|(?:la |cette )?candidature(?: en cours)?|(?:la )?procedure de candidature(?: en cours)?|bewerbung(?:sverfahren)?)`;
    const currentApplicationCompletion = String.raw`once.{0,80}\b(?:(?:the )?(?:current|present)|this) application process\b.{0,40}\b(?:complet(?:e|ed|ion)|finish(?:ed)?|ends?|ended|over|conclud(?:e|es|ed)|terminat(?:e|ed|es))\b`;
    const currentApplicationTiming = String.raw`(?:\b(?:after|dopo|nach|apres)\b.{0,80}\b${currentApplicationWords}\b|${currentApplicationCompletion})`;
    const afterCurrentApplication = new RegExp(`\\b(?:after|dopo|nach|apres)\\b.{0,80}\\b${currentApplicationWords}\\b`);
    const onceCurrentApplicationCompletes = new RegExp(currentApplicationCompletion);
    const negatesCurrentTiming = refusalAwareClauseTexts.some(clauseText => new RegExp(
      `${negationWords.source}(?:(?! ${deletionWords.source}) [a-z0-9]+)* ${currentApplicationTiming}`,
    ).test(clauseText));
    const prohibitionWords = String.raw`(?:permit\w*|allow\w*|authoriz\w*|authoris\w*|autorise\w*|erlaub\w*|possible|impossible|permissible|lawful|unlaw\w*|legal|illegal|consentit\w*|required|necessary|unnecessary)`;
    const directProhibitionWords = String.raw`(?:prohibit\w*|forbidden|banned|illegal|interdit\w*|verboten|vietat\w*|unlaw\w*|impossible|unnecessary|disallow\w*|forbid\w*|prevent\w*|restrict\w*)`;
    const negatesPostTemporalProhibition = refusalAwareClauseTexts.some(clauseText => new RegExp(
      `\\b${currentApplicationTiming}\\b(?: [a-z0-9]+){0,12} ${negationWords.source}(?: [a-z0-9]+){0,4} \\b${prohibitionWords}\\b|\\b${currentApplicationTiming}\\b(?: [a-z0-9]+){0,12}\\b${directProhibitionWords}\\b`,
    ).test(clauseText));
    const negatesPreTemporalProhibition = refusalAwareClauseTexts.some(clauseText => new RegExp(
      `(?:${negationWords.source}(?: [a-z0-9]+){0,4} \\b${prohibitionWords}\\b|\\b${directProhibitionWords}\\b).{0,80}${currentApplicationTiming}`,
    ).test(clauseText));
    // Do not infer authorization from an explicit refusal. These choices are
    // excluded from the minimum so a separate, affirmative finite option can
    // still be selected. Keep ambiguous anti-deletion wording unresolved above.
    const consentActionWords = /\b(?:consent\w*|acconsent\w*|agree\w*|accept\w*|authoriz\w*|authoris\w*|autoriz\w*|autoris\w*|allow\w*|permit\w*|erlaub\w*|gestatt\w*|einwillig\w*|zustimm\w*|akzeptier\w*|accepter\w*|willing\w*|want\w*|wish\w*|bereit|dispost\w*|einverstanden|accord\w*)\b/;
    const storageActionWords = /\b(?:retain\w*|kept|keep\w*|held|hold\w*|stor(?:e|es|ed|ing)|storage(?:s)?|(?:ge)?speicher(?:n|st|t|te|ten|test|tet|nd|e|en)?|speicherung(?:en)?|stock(?:er|e|es|ent|ons|ez|ait|aient|ant|ee|ees|ions|iez)|stockage(?:s)?|preserv\w*|conserv\w*|memorizz\w*|behalten\w*|aufbewahr\w*)\b/;
    const negationBefore = actionWords => clauseText => new RegExp(
      `${negationWords.source}(?: [a-z0-9]+){0,12} ${actionWords.source}`,
    ).test(clauseText);
    const consentSubjectContext = /\b(?:consent\w*|einwillig\w*|zustimm\w*|acconsent\w*|agree\w*|agreement|permission|authorization|authorisation|i|me|my|we|our|you|your|candidate|applicant|data|daten|donnee\w*|dati|personal)\b/;
    const noAdditionalStoragePermission = /\bno\b(?: [a-z0-9]+){0,3} storage(?:s)?\b(?: (?:(?:is|are|was|were) )?(?:permitted|allowed)\b)/;
    const negatesConsentChoice = refusalAwareClauseTexts.some(clauseText => {
      const consentClause = clauseText.replace(noAdditionalStoragePermission, ' ');
      return consentSubjectContext.test(consentClause) && negationBefore(consentActionWords)(consentClause);
    });
    const firstPersonDataChoice = /\b(?:i|me|my|we|our|io|me|mio|mia|ich|mir|mich|mein\w*|je|moi|mon|ma|mes|nous|notre)\b/;
    const negatesPersonalRetention = refusalAwareClauseTexts.some((clauseText, index) => scopedClauseTexts[index] === clauseTexts[index]
      && firstPersonDataChoice.test(clauseText) && negationBefore(storageActionWords)(clauseText));
    const retentionSubjectContext = /\b(?:data|daten|donnee\w*|dati|personal|candidate|applicant|my|your|our|their|mio|mia|mein\w*|mon|ma|mes|notre)\b/;
    const noAdditionalStorageDeclaration = /\bno\b (?:additional|extra|further|more|other)(?: [a-z0-9]+){0,2} storage(?:s)?\b(?: (?:(?:is|are|was|were) )?(?:needed|necessary|required|permitted|allowed)\b)?/;
    const negatesRetentionAction = refusalAwareClauseTexts.some(clauseText => {
      const retentionClause = clauseText.replace(noAdditionalStorageDeclaration, ' ');
      return (retentionSubjectContext.test(retentionClause) || retentionQuestionContext)
        && negationBefore(storageActionWords)(retentionClause);
    });
    const candidateInitiatedRejection = /\b(?:i|you)\b(?: (?:have|has|had))? (?:reject\w*|refus\w*|declin\w*)\b/;
    const candidateAsRejectionAgent = /\b(?:reject\w*|refus\w*|declin\w*|rifiut\w*|verweiger\w*|abgelehn\w*)\b(?: [a-z0-9]+){0,8} \b(?:by (?:me|you|the candidate|the applicant)|da (?:me|te|candidat\w*)|par (?:moi|vous|candidat\w*)|von (?:mir|ihnen|dem bewerber\w*))\b/;
    const candidateRefusalSubject = String.raw`(?:i|we|you|me|my|yo|nosotros|usted|ustedes|io|noi|tu|voi|je|nous|vous|ich|wir|du|ihr|candidate\w*|applicant\w*|candidat\w*|bewerber\w*|kandidat\w*|candidato\w*|candidata\w*)`;
    const candidateExplicitRefusal = new RegExp(String.raw`\b${candidateRefusalSubject}\b ${refusalBridge}${refusalWords.source}`);
    const applicantRejectedByEmployer = /\b(?:candidate\w*|applicant\w*|candidat\w*|bewerber\w*|kandidat\w*|candidato\w*|candidata\w*)\b(?: (?:after review|following review|after consideration|apres examen|apres etude|dopo la revisione|nach der prufung|tras la revision)){0,2}(?: (?:am|is|are|was|were|has been|have been|had been|got|ist|war|wurde|wird|sind|wurden|viene|vengono|suis|est|sommes|sont|a ete|ont ete|e stato|e stata|sono stati|sono state|bin|bist|waren|werden) (?:reject\w*|refus\w*|declin\w*|rifiutat\w*|respint\w*|abgelehn\w*)| (?:reject\w*|refus\w*|declin\w*|rifiutat\w*|respint\w*|abgelehn\w*))\b(?: (?:yesterday|today|recently|previously|earlier|already|gestern|heute|vorher|bereits|hier|auparavant|recemment|aujourd hui|ieri|oggi|prima|recentemente|ayer|hoy|antes|recientemente)){0,2} (?:by (?:the )?(?:employer|company|recruiter\w*|organization|organisation|eoc|hospital)|par (?:l )?(?:employeur|entreprise|recruteur\w*|societe|eoc|hopital)|(?:da|dal|dalla|dall|dell|della|dello) (?:l )?(?:datore|azienda|societa|impresa|recruiter\w*|eoc|ospedale)|(?:vom|von (?:dem )?)(?:arbeitgeber|unternehmen|firma|eoc|krankenhaus)|por (?:el )?(?:empleador|empresa|recruiter\w*|eoc|hospital)|del (?:empleador|recruiter\w*|eoc))\b/;
    const applicationOutcomeRejection = /\b(?:application(?: process)?|candidac\w*|candidatur\w*|bewerbung(?:sverfahren)?|job|position|stelle)\b(?: (?:is|was|are|were|has been|have been|had been|got|ist|war|wurde|wird|sind|wurden|e stato|e stata|sono stati|sono state|a ete|ont ete|est|sont))? (?:not )?(?:reject\w*|refus\w*|declin\w*|rifiut\w*|rejet\w*|abgelehn\w*|verworfen|not selected|nicht ausgewahlt|non selezionat\w*|pas selectionne\w*)\b/;
    const passiveApplicantRejection = /\b(?:i|you|he|she|they|je|tu|il|elle|nous|vous|ils|elles|on|io|lui|lei|noi|voi|loro|er|sie|ich|du|wir|ihr|candidate|applicant|candidat\w*|bewerber\w*|kandidat\w*|candidato\w*|candidata\w*)\b.{0,24}\b(?:am|is|are|was|were|have been|has been|got|sono(?: stato| stata| stati| state)?|sei|e(?: stato| stata)?|siamo|siete|viene|vengono|suis|es|est|sommes|etes|sont|a ete|ont ete|bin|bist|ist|sind|war|waren|wurde|wurden|wird|werden)\b.{0,24}\b(?:rejected|refused|declined|rifiutat\w*|respint\w*|refuse(?:e|es|s)?|rejete(?:e|es|s)?|decline(?:e|es|s)?|abgelehnt|verworfen)\b/;
    const employerRejection = /\b(?:we|they|the employer|the company)\b.{0,20}\b(?:reject(?:ed)?|refuse(?:d)?|decline(?:d)?|abgelehnt|verworfen)\b.{0,25}\b(?:you|your application|candidate|applicant|(?:the|an|my) application|candidac\w*|candidatur\w*)\b/;
    const removeAtsRejectionOutcome = clauseText => candidateAsRejectionAgent.test(clauseText)
      ? clauseText
      : [applicationOutcomeRejection, passiveApplicantRejection, applicantRejectedByEmployer, employerRejection]
        .reduce((remaining, pattern) => remaining.replace(new RegExp(pattern.source, 'g'), ' '), clauseText);
    const explicitlyRefuses = refusalAwareClauseGroups.some(clauseText => {
      const candidateRefusalClause = removeAtsRejectionOutcome(
        clauseText.split(commaBoundary).join(' ').replace(/\s+/g, ' ').trim(),
      );
      return candidateInitiatedRejection.test(candidateRefusalClause)
        || candidateAsRejectionAgent.test(candidateRefusalClause)
        || candidateExplicitRefusal.test(candidateRefusalClause);
    });
    const answerIsNo = /^(?:no|non|nein|nein danke|non desidero|non acconsento|non consento|i do not consent|i don t consent)$/
      .test(normalize(option.label));
    if (answerIsNo || explicitlyRefuses) return Number.POSITIVE_INFINITY;
    if (negatesDeletion || negatesCurrentTiming || negatesPostTemporalProhibition || negatesPreTemporalProhibition) return null;
    if (negatesConsentChoice || negatesPersonalRetention) return Number.POSITIVE_INFINITY;
    if (negatesRetentionAction) return null;
    const followsCurrentApplication = afterCurrentApplication.test(value) || onceCurrentApplicationCompletes.test(value);
    const currentOnly = /\b(?:only|solo|uniquement|nur)\b/.test(value)
      && /\b(?:this application|current application|questa candidatura|candidatura corrente|candidature en cours|bewerbung)\b/.test(value);
    if ((deletes && followsCurrentApplication) || currentOnly) return 0;

    // A form may repeat the same duration in a human label and a machine value
    // (for example “six months” and “6_months”). Deduplicate the parsed tuple,
    // not its source spelling, while still rejecting genuinely mixed terms.
    const durationMatches = new Map();
    for (const match of value.matchAll(durationPattern)) {
      const [, amountText, unit] = match;
      const amount = /^\d/.test(amountText) ? Number(amountText.replace(',', '.')) : numberWords[amountText];
      const unitKey = durationUnit.test(unit) ? 'day' : weekUnit.test(unit) ? 'week'
        : monthUnit.test(unit) ? 'month' : yearUnit.test(unit) ? 'year' : '';
      if (!Number.isFinite(amount) || !unitKey) continue;
      durationMatches.set(`${amount}:${unitKey}`, { amount, unitKey });
    }
    if (durationMatches.size > 1) return null;
    if (durationMatches.size === 1) {
      const [{ amount, unitKey }] = durationMatches.values();
      return amount >= 0 ? amount * durationFactor[unitKey] : null;
    }
    return null;
  };

  const ranked = rows.map(option => ({ ...option, rank: rank(option) }));
  // A current-application deletion choice is unambiguously the minimum even
  // when another option describes a future pool without a numeric duration.
  const zero = ranked.filter(option => option.rank === 0);
  if (zero.length === 1) return zero[0].label;
  if (zero.length > 1 || ranked.some(option => option.rank === null)) return '';
  // A future-purpose option has no finite retention term. It must not make a
  // clear, finite application-retention choice ambiguous; when no finite
  // option exists, leave the future-only catalogue unanswered.
  const finite = ranked.filter(option => Number.isFinite(option.rank));
  if (!finite.length) return '';
  const minimum = Math.min(...finite.map(option => option.rank));
  const matches = finite.filter(option => option.rank === minimum);
  return matches.length === 1 ? matches[0].label : '';
}
/** The notice this application needs. A bare «Lesen und akzeptieren» takes its object only from a name bound to the control. */
export const isRequiredNotice = control => {
  const text = plain(control?.text);
  if (!NOTICE_REQUEST.test(text) || isOptionalPurpose(control.ownLabel, control.label, control.title, control.ariaLabel)) return false;
  const named = PRIVACY.test(text) || APPLICATION_TERMS.test(text);
  return applicationPurpose(named ? text : plain(`${text} ${control.ownLabel || ''} ${control.label || ''}`));
};
/** A dialog names itself, by its own title or its own review box: never by the page around it. */
export const isNoticeDialog = (title, review = '') => {
  if (isOptionalPurpose(title, review)) return false;
  // A known review cannot overrule an unrelated title; an unnamed dialog may name itself by its review.
  return (!plain(title) || isConsentPurpose(title)) && (isConsentPurpose(title) || isConsentPurpose(review));
};
/** A review box says only that the notice was read and accepted: no fact, no refusal, no other purpose. */
// Native identifiers may contradict a privacy-looking label. Their technical words
// never provide consent authority, but explicit factual roles must not be ignored.
export const consentContradictionPatterns = Object.freeze({ negated: NEGATED, facts: FACTS, otherTerms: OTHER_TERMS, accuracy: ACCURACY });
/**
 * The closed identifier contract shared by native questions and the injected
 * consumer. Only scalar metadata is admitted; unknown objects are ignored so
 * a contract can never become the literal string "[object Object]".
 * Nested native contracts are read because legacy descriptors preserve their
 * evidence there rather than at the question's top level.
 */
export const privacySemanticIdentifierFields = Object.freeze([
    'name', 'id', 'fieldId', 'controlId', 'nativeControlId', 'nativeSelectId',
    'semanticId', 'autocomplete', 'domId', 'dataAutomationId', 'dataControlId',
    'dataSemanticId', 'elementId', 'nativeFieldId',
]);
export function privacySemanticIdentifiers(...sources) {
  const keys = privacySemanticIdentifierFields;
  const technicalId = /^(?:[a-z]{1,4}\d{1,4}|(?:input|field|control|question|checkbox|radio)[-:.]?\d+)$/i;
  const semanticFactId = /^(?:e?mail|mail|tel(?:ephone)?|phone|mobile|cellulare|handy|telefon\w*|telefono|sex|gender|birth|dob|bday|country|paese|nazione|pays|land|visa|address|indirizzo|adresse|residence|residenza|wohnort|domicile|street|strasse|rue|postal|zip|code|postleitzahl|plz|npa|cap)\d{1,4}$/i;
  const nestedKeys = ['portalNativeContract', 'originalNativeContract', 'nativeContract'];
  const values = [];
  const seen = new Set();
  const add = value => {
    if (!['string', 'number'].includes(typeof value)) return;
    const normalized = String(value).normalize('NFKC').replace(/\p{Cf}/gu, '').trim();
    if (!normalized) return;
    // An opaque generated control id may look like a CEFR level such as `c1`.
    if (technicalId.test(normalized) && !semanticFactId.test(normalized)) return;
    const key = normalized.toLocaleLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    values.push(normalized);
  };
  const visit = source => {
    if (source == null) return;
    if (['string', 'number'].includes(typeof source)) { add(source); return; }
    if (typeof source !== 'object' || Array.isArray(source)) return;
    for (const key of keys) add(source[key]);
    for (const key of nestedKeys) visit(source[key]);
  };
  sources.forEach(visit);
  return values;
}
export function hasConsentContradiction(value, ...semanticIds) {
  const context = [];
  let incompleteMetadata = false;
  const visitContext = source => {
    if (!source || typeof source !== 'object' || Array.isArray(source)) return;
    if (source.privacyMetadataIncomplete === true) incompleteMetadata = true;
    for (const key of ['ariaLabel', 'ariaDescription', 'title', 'placeholder', 'description']) {
      const item = source[key];
      if (typeof item === 'string' || typeof item === 'number') context.push(item);
    }
    if (Array.isArray(source.labels)) {
      for (const item of source.labels) if (typeof item === 'string' || typeof item === 'number') context.push(item);
    }
    for (const key of ['portalNativeContract', 'originalNativeContract', 'nativeContract']) visitContext(source[key]);
  };
  semanticIds.forEach(visitContext);
  const ids = privacySemanticIdentifiers(...semanticIds, ...context).map(id => id.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([a-z])(\d)/gi, '$1 $2').replace(/[_:.-]+/g, ' ')).join(' ');
  const primary = ['string', 'number'].includes(typeof value) ? String(value) : '';
  const text = `${primary} ${ids}`.replace(/\p{Cf}/gu, '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/['’`]/g, ' ').replace(/\s+/g, ' ').trim();
  return incompleteMetadata || consentContradictionPatterns.negated.test(text) || consentContradictionPatterns.facts.test(text)
    || /\b(?:bday|dob|sex|gender|country|paese|nazione|pays|land)\b/.test(text)
    || /\b(?:e ?mail|mail(?:box| address)?|tel(?:ephone)?|phone|mobile(?: number)?|cellulare|handy|mobiltelefon|celular|movil|telefon\w*|telefono|portable|courriel|adresse|anschrift|address|indirizzo|street|strasse|rue|residence|residenza|wohnort|domicile|postal code|zip code|code postal|postleitzahl|plz|npa|cap)\b/.test(text)
    || consentContradictionPatterns.otherTerms.test(text)
    || consentContradictionPatterns.accuracy.test(text) || isOptionalPurpose(text);
}
/**
 * A narrow, multilingual checkbox acknowledgement: the candidate confirms
 * only that they read this application's privacy notice. The whole sentence
 * is closed and anchored; any extra fact, purpose or refusal stays unknown.
 * Keep the body self-contained because the extension serializes this guard.
 */
export function privacyReviewAcknowledgmentShape(value) {
  const raw = ['string', 'number'].includes(typeof value) ? String(value) : '';
  const text = raw.replace(/\p{Cf}/gu, '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, ' ').replace(/\s+/g, ' ').trim()
    .replace(/\b(?:required|mandatory|obbligatorio|obligatoire|obligatorisch|erforderlich|pflichtfeld)\b$/, '').trim();
  const exactPatterns = [
    /(?:seleziona(?:re)?|spunta|contrassegna) (?:questa|la) casella(?: di (?:controllo|spunta))? per conferm(?:are|a|i) di aver (?:letto (?:l )?|preso visione (?:dell? |di ))informativa (?:sulla )?privacy (?:per (?:i candidati|le candidate)|per questa candidatura)/,
    /(?:bitte )?(?:aktivieren|markieren|kreuzen|wahlen) sie (?:dieses|diese|das) (?:kontrollkastchen|checkbox|feld|box)(?: an)? um zu bestatigen dass sie (?:(?:die|den|das) )?datenschutz(?:erklarung|richtlinien?|hinweise?|bestimmungen|informationen?|mitteilungen?) fur (?:(?:die|diese) )?(?:bewerber(?: innen|innen)?|kandidat(?:en| innen|innen)?|bewerbung) (?:gelesen haben|zur kenntnis genommen haben)/,
    /(?:please )?(?:select|check|tick|mark) (?:this|the) (?:checkbox|check box|box) to (?:confirm|acknowledge) (?:that )?you have (?:read|reviewed) (?:the )?(?:(?:(?:privacy (?:notice|policy|statement)|notice (?:of|about) privacy) (?:(?:for|of) (?:job )?(?:candidates|applicants)|for this application))|(?:candidate|applicant) privacy (?:notice|policy|statement))/,
    /(?:veuillez )?(?:cochez|cocher|selectionnez|selectionner|coche|selectionne) (?:cette|la) (?:case|case a cocher|boite) pour confirmer que vous avez (?:lu|pris connaissance de) (?:l |la )?(?:information|avis|politique|declaration) (?:sur la |de la |de )?confidentialite (?:(?:pour les |des |destinee? aux )?candidat(?:s|es)?|pour cette candidature)/,
  ];
  const exact = exactPatterns.some(pattern => new RegExp(`^(?:${pattern.source})$`).test(text));
  const shape = /^(?:(?:please|bitte|veuillez) )?(?:select|check|tick|mark|seleziona|selezionare|spunta|contrassegna|aktivieren|markieren|kreuzen|wahlen|cochez|cocher|selectionnez|selectionner|coche|selectionne)\b[^.!?]{0,220}\b(?:privacy|datenschutz\w*|informativa|confidentialite)\b/.test(text);
  return { exact, shape };
}
export function isPrivacyReviewAcknowledgment(value, ...semanticIds) {
  const { exact } = privacyReviewAcknowledgmentShape(value);
  return Boolean(exact && !hasConsentContradiction(value, ...semanticIds));
}
export const isNoticeReview = (value, ...semanticIds) => {
  const text = plain(value);
  const privacyShape = privacyReviewAcknowledgmentShape(value);
  return Boolean(isPrivacyReviewAcknowledgment(value, ...semanticIds)
    || (!privacyShape.shape && text && positiveLanguage(value) && !hasConsentContradiction(value, ...semanticIds)));
};
