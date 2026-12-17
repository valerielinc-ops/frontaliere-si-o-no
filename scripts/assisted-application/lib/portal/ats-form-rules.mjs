/**
 * Deterministic rules for the application forms of eight common ATSs (Greenhouse, Lever, Ashby, Workable,
 * SmartRecruiters, Personio, Teamtailor, Recruitee): (recognition gaps are closed in ats-recognize-refine.mjs) which standard fields
 * the code fills without the model, which control sends the form, and which page words prove that it was sent.
 *
 * Sources: the structure of the public application forms of these ATSs (the bench cases in
 * tests/fixtures/form-bench), and the idea of picking the send control by priority and leaving the sign-in buttons of
 * other services out of it, adapted from jev-job-search (MIT, Copyright (c) 2026 Qendrim Beka,
 * https://github.com/qbeka/jev-job-search, src/browser/report.ts `pickSubmit`). No code is copied; the rules are
 * written for this runner's own snapshots.
 *
 * Pure: no I/O, no import of the planner (the answer function is passed in), so plan.mjs and stages.mjs can both use it.
 *
 * A send is declared only on proof: `providerReceiptCopy` reads past-tense statements at the start of a sentence,
 * and the caller (stages.mjs applicationReceipt) still requires the same origin, the same posting, no form left and
 * no error. Everything here defaults to «not proven».
 */
import { recognizeAts } from './ats-recognize.mjs';
export { refineRecognition } from './ats-recognize-refine.mjs';

export const FORM_RULE_PROVIDERS = Object.freeze(['greenhouse', 'lever', 'ashby', 'workable', 'smartrecruiters', 'personio', 'teamtailor', 'recruitee']);

const tidy = (value) => String(value ?? '').normalize('NFC').replace(/\s+/gu, ' ').trim();

/** The provider (one of the eight) whose form this address belongs to, or ''. */
export function formProviderOf(pageUrl = '') {
  const provider = recognizeAts({ pageUrl }).provider || '';
  return FORM_RULE_PROVIDERS.includes(provider) ? provider : '';
}

// ---------------------------------------------------------------------------------------------------------
// Standard fields.
// ---------------------------------------------------------------------------------------------------------
const caption = (field) => tidy(field?.label).replace(/\s*\((?:required|erforderlich|obbligatorio|obligatoire)\)\s*/giu, ' ')
  .replace(/[*✱:]+/gu, ' ').replace(/\s+/gu, ' ').trim().toLowerCase();

const ROLE_CAPTIONS = [
  ['first_name', /^(?:first name|given name|vorname|pr[ée]nom|nome)$/u],
  ['last_name', /^(?:last name|family name|surname|nachname|familienname|nom(?: de famille)?|cognome)$/u],
  ['email', /^(?:e-?mail(?: address)?|e-?mail-adresse|adresse e-?mail|indirizzo e-?mail)$/u],
  ['phone', /^(?:phone(?: number)?|mobile(?: phone)?(?: number)?|telefon(?:nummer)?|mobil(?:telefon|nummer)?|t[ée]l[ée]phone|num[ée]ro de t[ée]l[ée]phone|telefono|numero di telefono|cellulare)$/u],
  // Only the captions that say it is the candidate's own place; a bare «City» or «Location» is left to the address guard, which decides by the section.
  ['location', /^(?:current location|your location|current city|aktueller wohnort|wohnort|ihr wohnort|dein wohnort|localit[àa] attuale|ville de r[ée]sidence)$/u],
  ['resume', /^(?:resume|r[ée]sum[ée]|resume\/cv|cv|resume or cv|lebenslauf|curriculum(?: vitae)?|curriculum vitae)$/u],
  ['cover_letter', /^(?:cover letter|anschreiben|motivationsschreiben|lettre de motivation|lettera di presentazione|lettera motivazionale)$/u],
];
// A bare «Name» is the whole name on these forms (one field); on the others it is ambiguous and stays with the model.
const FULL_NAME_PROVIDERS = new Set(['ashby', 'recruitee', 'lever']);
const FULL_NAME_CAPTION = /^(?:name|full name|your name|vollst[äa]ndiger name|nom complet|nome completo)$/u;

// Another person or a company: a referee, an emergency contact, a manager, an employer, a school (stems, so «Vorgesetzten»
// and «Arbeitgebers» are read). «Family name», «Nom de famille» and «Nome» are the candidate's own and are not here.
const OTHER_PARTY_RE = /(?<![\p{L}\p{N}])(?:referee|reference|referenz|referent|referral|empfehl|raccomand|recommand|r[ée]f[ée]rence|riferiment|manager|supervisor|vorgesetzt|responsabl|superiore|emergen|notfall|urgence|spouse|ehepartner|conjoint|coniuge|partner|parent|eltern|mother|father|mutter|vater|guardian|erziehungsberechtigt|employer|arbeitgeber|employeur|datore|company|firma|unternehmen|entreprise|azienda|organi[sz]ation|organisation|organizzazione|recruiter|interviewer|colleague|kolleg|coll[èe]gue|collega|friend|freund|amico|relative|angeh[öo]rig|contact person|ansprechpartner|kontaktperson|personne de contact|persona di contatto|persona da contattare|school|schule|scuola|[ée]cole|university|universit|institution|sponsor)/iu;

/** True when the label, the section or the technical name of a field speaks of somebody else or of a company. */
function citesAnotherParty(field) {
  const parts = [field.label, field.section, field.context, field.ariaLabel, field.title, field.description, field.name, field.autocomplete]
    .map((part) => String(part ?? '').replace(/[_[\].-]+/gu, ' ')).filter(Boolean);
  return parts.some((part) => OTHER_PARTY_RE.test(part));
}

/** `first_name` of the standard form field of the provider, or ''. A caption is matched whole, never a fragment. */
export function standardFieldRole(provider, field) {
  if (!FORM_RULE_PROVIDERS.includes(provider) || !field) return '';
  if (field.kind !== 'file' && citesAnotherParty(field)) return '';
  const text = caption(field);
  if (field.kind === 'file') {
    const found = ROLE_CAPTIONS.find(([role, pattern]) => (role === 'resume' || role === 'cover_letter') && pattern.test(text));
    return found?.[0] || '';
  }
  if (field.kind !== 'text' || (field.inputType && !['text', 'email', 'tel'].includes(field.inputType))) return '';
  if (FULL_NAME_PROVIDERS.has(provider) && FULL_NAME_CAPTION.test(text)) return 'full_name';
  const found = ROLE_CAPTIONS.find(([role, pattern]) => !['resume', 'cover_letter'].includes(role) && pattern.test(text));
  return found?.[0] || '';
}

const cityOf = (candidate) => tidy(candidate?.identity?.address?.city || candidate?.profile?.address?.city);

/**
 * The standard fields the model left alone, as actions in the model's own format. They go BEFORE guardPlan, so
 * every guard judges them like the model's own answers. A field the plan already acts on, or that holds a value
 * already, is never touched; a required one the plan asked about is answered here and the question dropped.
 * @param {{actions: object[], missingRequired: object[]}} raw the model's plan
 * @param {{snapshot: object, candidate: object, answerFor: (candidate: object, field: object) => ({value: string, source: string}|null)}} context
 */
export function withStandardFields(raw, { snapshot, candidate, answerFor }) {
  const provider = formProviderOf(snapshot?.url);
  if (!provider || !raw || !Array.isArray(snapshot?.fields)) return raw;
  const actions = Array.isArray(raw.actions) ? raw.actions : [];
  const acted = new Set(actions.filter((item) => item?.action !== 'skip').map((item) => item?.fieldId));
  const added = [];
  for (const field of snapshot.fields) {
    if (acted.has(field.id) || field.value || field.disabled || field.invalid) continue;
    const role = standardFieldRole(provider, field);
    if (!role) continue;
    if (role === 'resume' || role === 'cover_letter') {
      const slot = role === 'resume' ? 'cv' : 'cover_letter';
      if (candidate?.documents && candidate.documents[slot] === false) continue;
      added.push({ fieldId: field.id, action: 'upload', value: '', document: slot, source: 'documents', evidence: '' });
      continue;
    }
    let value = '';
    if (role === 'full_name') value = tidy(candidate?.identity?.fullName || [candidate?.identity?.firstName, candidate?.identity?.lastName].filter(Boolean).join(' '));
    else if (role === 'location') value = cityOf(candidate);
    else value = tidy(answerFor?.(candidate, field)?.value);
    if (!value) continue;
    added.push({ fieldId: field.id, action: 'fill', value, document: 'none', source: role === 'location' ? 'profile' : 'identity', evidence: '' });
  }
  if (!added.length) return raw;
  const addedIds = new Set(added.map((item) => item.fieldId));
  return {
    ...raw,
    actions: [...actions.filter((item) => !addedIds.has(item?.fieldId)), ...added],
    missingRequired: (raw.missingRequired || []).filter((item) => !addedIds.has(item?.fieldId)),
  };
}

// ---------------------------------------------------------------------------------------------------------
// The control that sends the form.
// ---------------------------------------------------------------------------------------------------------
// The usual wording of the eight providers in the four languages of the site, written whole.
const FINAL_LABEL_RE = /^(?:submit(?: my| your)? application|send(?: my| your)? application|submit|apply(?: now| for this (?:job|position|role))?|bewerbung (?:absenden|abschicken|senden|einreichen)|jetzt bewerben|absenden|(?:envoyer|soumettre)(?: ma| ta| votre)? candidature|postuler|invia(?: la)?(?: mia| tua)? candidatura|candidati(?: ora)?)$/u;
// Controls that start another service's flow, or only keep the form for later: never the send.
const NOT_FINAL_RE = /linkedin|indeed|google|apple|facebook|xing|seek|autofill|auto-fill|import|upload|save|draft|speichern|salva|enregistrer|preview|review|vorschau|anteprima|aper[çc]u|back|zur[üu]ck|indietro|retour|cancel|abbrechen|annulla/u;

/**
 * The one enabled control that sends the form of a recognized provider, or null (none, or more than one: the
 * caller keeps asking the page's own reading). Only a fallback for what the shared SUBMIT_RE misses.
 */
export function providerFinalButton(pageUrl, buttons = []) {
  if (!formProviderOf(pageUrl)) return null;
  const matching = buttons.filter((button) => button && !button.disabled && !button.chrome)
    .filter((button) => {
      const text = tidy(button.text || button.label).toLowerCase().replace(/[!.\s]+$/u, '');
      return text && FINAL_LABEL_RE.test(text) && !NOT_FINAL_RE.test(text);
    });
  return matching.length === 1 ? matching[0] : null;
}

// ---------------------------------------------------------------------------------------------------------
// The page that says it was sent.
// ---------------------------------------------------------------------------------------------------------
// Past-tense statements the shared CONFIRM_RE does not read (contractions, «was», «successfully», «danke»).
const RECEIPT_COPY_RE = new RegExp([
  String.raw`thank(?:s| you) for (?:applying|your application)`,
  String.raw`application (?:has been |was )?(?:received|submitted|sent)`,
  String.raw`we(?:['’]ve| have) (?:successfully )?received (?:your|the) application`,
  String.raw`(?:your|the) application (?:was|has been) (?:successfully )?(?:submitted|sent|received)`,
  String.raw`application (?:was )?successfully (?:submitted|sent|received)`,
  String.raw`danke f[üu]r (?:ihre|deine) bewerbung`,
  String.raw`(?:ihre|deine) bewerbung (?:ist|wurde) (?:erfolgreich )?(?:bei uns )?(?:eingegangen|[üu]bermittelt|eingereicht)`,
  String.raw`merci pour (?:votre|ta) candidature`,
  String.raw`nous avons bien re[çc]u votre candidature`,
  String.raw`grazie per (?:la tua|la sua|la vostra) candidatura`,
].join('|'), 'iu');
// The words before the statement inside its sentence: navigation entries (at most three), then at most one thanks or
// greeting with a capitalised name of at most two words. Any other word, even before a comma, excludes the statement
// (review of #21998: «Probabilmente, la tua domanda è stata inviata»).
const NAV_WORDS = new Set(['home', 'homepage', 'job', 'jobs', 'career', 'careers', 'application', 'back to jobs', 'back to job', 'startseite', 'bewerbung', 'candidatura', 'pagina iniziale', 'accueil', 'success', 'done']);
const GREETINGS = new Set(['thanks', 'thank you', 'danke', 'vielen dank', 'merci', 'grazie', 'hi', 'hello', 'hallo', 'bonjour', 'ciao', 'congratulations', 'herzlichen glückwunsch', 'complimenti']);
function leadAllowed(lead) {
  let rest = tidy(lead).replace(/^[\s"'«»“”‘’✓✔✅,|·•›-]+/u, '');
  for (let count = 0; count < 3; count += 1) {
    const nav = [...NAV_WORDS].sort((a, b) => b.length - a.length).find((word) => rest.toLowerCase().startsWith(word)
      && !/[\p{L}\p{N}]/u.test(rest.charAt(word.length)));
    if (!nav) break;
    rest = rest.slice(nav.length).replace(/^[\s,|·•›-]+/u, '');
  }
  if (!rest) return true;
  const greeting = [...GREETINGS].sort((a, b) => b.length - a.length).find((word) => rest.toLowerCase().startsWith(word)
    && !/[\p{L}\p{N}]/u.test(rest.charAt(word.length)));
  return Boolean(greeting) && /^(?: \p{Lu}[\p{L}'’-]{1,23}){0,2}\s*[,.!]?$/u.test(rest.slice(greeting.length));
}
// A sentence that doubts, asks, promises or negates is no statement of what happened.
const DOUBT_RE = /\?|(?<![\p{L}\p{N}])(?:not|no|never|yet|if|once|when|after|until|unless|will|would|could|may|might|maybe|probably|nicht|noch|kein|keine|nie|falls|wenn|sobald|nachdem|werden|wird|vielleicht|wahrscheinlich|pas|jamais|si|quand|lorsque|apr[èe]s|sera|peut-?[êe]tre|non|mai|se|quando|dopo|finch[ée]|sar[àa]|forse|probabilmente|presumibilmente)(?![\p{L}\p{N}])/iu;
// A condition anywhere in the rest of the sentence (up to its end, not to the first comma) takes the statement
// back: «…submitted, unless you see an error», «Danke für deine Bewerbung, sobald wir sie geprüft haben, …».
const CONDITION_RE = /(?<![\p{L}\p{N}])(?:if|once|when|whenever|after|until|till|unless|in case|as soon as|provided|as long as|falls|wenn|sobald|nachdem|solange|bis|si|quand|lorsque|apr[èe]s|d[èe]s que|[àa] moins que|se|quando|dopo|finch[ée]|qualora|nel caso|purch[ée])(?![\p{L}\p{N}])/iu;
// After the statement a negation or a question spoils it too («…received, but it is not complete»). A promise of
// what happens next («we will contact you soon») does not: it is what a real confirmation says.
const NEGATED_AFTER_RE = /\?|(?<![\p{L}\p{N}])(?:not|no|never|yet|nicht|noch|kein|keine|nie|pas|jamais|non|mai)(?![\p{L}\p{N}])/iu;

/**
 * The confirming sentence of a recognized provider's page, or ''. Only at the start of a sentence (a closed lead of
 * navigation or thanks before it), never in a sentence that asks, doubts, negates or makes the statement depend on a
 * condition (to the end of the sentence). A promise of what comes next does not cancel it. Doubt returns '': the
 * outcome stays `unknown` and a person looks. The caller binds it to the posting and checks that no form is left;
 * this alone proves nothing. Each sentence is judged on its own: a conditional one is skipped and a plain one after
 * it («Application submitted») still counts.
 */
export function providerReceiptCopy(pageUrl, text = '') {
  if (!formProviderOf(pageUrl)) return '';
  const value = String(text || '').normalize('NFC').replace(/[ \t]+/gu, ' ');
  for (const sentence of value.split(/(?<=[.!?])\s+|\n+/u)) {
    const match = RECEIPT_COPY_RE.exec(sentence);
    if (!match) continue;
    const lead = sentence.slice(0, match.index).trim();
    const rest = sentence.slice(match.index + match[0].length);
    if (!leadAllowed(lead) || DOUBT_RE.test(lead) || DOUBT_RE.test(match[0]) || NEGATED_AFTER_RE.test(rest) || CONDITION_RE.test(rest)) continue;
    return match[0];
  }
  return '';
}

// ---------------------------------------------------------------------------------------------------------
// Which posting an address belongs to (the shared portalJobKey knows none of these providers).
// ---------------------------------------------------------------------------------------------------------
const POSTING_ROUTES = [
  ['greenhouse', /(?:^|\.)greenhouse\.io$/u, /^\/([^/]+)\/jobs\/(\d+)(?:\/|$)/u],
  ['lever', /^jobs\.(?:eu\.)?lever\.co$/u, /^\/([^/]+)\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:\/|$)/iu],
  ['ashby', /^jobs\.ashbyhq\.com$/u, /^\/([^/]+)\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:\/|$)/iu],
  ['workable', /^apply\.workable\.com$/u, /^\/([^/]+)\/j\/([a-z0-9]+)(?:\/|$)/iu],
  ['smartrecruiters', /^(?:jobs|careers)\.smartrecruiters\.com$/u, /^\/([^/]+)\/(\d{6,})(?:-|\/|$)/u],
  ['personio', /^[a-z0-9-]+\.jobs\.personio\.(?:de|com)$/u, /^()\/job\/(\d+)(?:\/|$)/u],
  ['teamtailor', /^[a-z0-9-]+\.teamtailor\.com$/u, /^()\/(?:[a-z]{2}\/)?jobs\/(\d+)(?:-|\/|$)/u],
  ['recruitee', /^[a-z0-9-]+\.recruitee\.com$/u, /^()\/o\/([^/]+?)(?:\/|$)/u],
];

/** `provider|tenant|posting` for the address of a posting (or its form or its confirmation) on one of the eight; '' otherwise. */
export function providerPostingKey(value) {
  let url;
  try { url = new URL(String(value || '')); } catch { return ''; }
  if (url.protocol !== 'https:' || url.username || url.password) return '';
  const host = url.hostname.toLowerCase();
  for (const [provider, hostRe, pathRe] of POSTING_ROUTES) {
    if (!hostRe.test(host)) continue;
    const match = pathRe.exec(url.pathname);
    if (match) return `${provider}|${provider === 'personio' || provider === 'teamtailor' || provider === 'recruitee' ? host : match[1].toLowerCase()}|${match[2].toLowerCase()}`;
    // The embedded Greenhouse form carries its board and posting in the query.
    if (provider === 'greenhouse' && /^\/embed\/job_app\/?$/u.test(url.pathname)) {
      const board = (url.searchParams.get('for') || '').toLowerCase();
      const token = url.searchParams.get('token') || '';
      return /^[a-z0-9][a-z0-9-]*$/u.test(board) && /^\d+$/u.test(token) ? `greenhouse|${board}|${token}` : '';
    }
  }
  return '';
}

/** The two addresses are the same posting on the same provider (and tenant), by the rules above; false when either is unknown. */
export function providerSamePosting(left, right) {
  const key = providerPostingKey(left);
  return Boolean(key) && key === providerPostingKey(right);
}
