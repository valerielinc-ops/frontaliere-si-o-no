/** Application stages are proved by the page's controls and instructions, never its URL alone. */
import { fachkraftApplicationUrl, sameFachkraftApplicationRoute } from '../../../lib/fachkraft-application-route.mjs';
import { avaturePortalDirectory, avaturePostingJobKey, sameAvaturePortal } from './protocol.mjs';
import { isCvDocumentLabel } from './document-labels.mjs';
import { brassRingActiveFields, brassRingPrivacyGateControl, sameBrassRingPostingAddress } from './brass-ring-route.mjs';
import { concorsiTiAddress, concorsiTiRouteMatchesSelected } from './concorsi-ti-route.mjs';
import { isWorkdayApplicationFrameBound, isWorkdayApplicationRouteBound, isWorkdayJobRouteBound, isWorkdayTenantAccountRoute, isWorkdayTenantUrl, sameWorkdayJobRoute, sameWorkdaySite, workdayCompletedApplicationRoute, workdayJobRoute } from './workday-route.mjs';
import { authPageKind, codeField } from './account.mjs';
import { POSTING_BINDING_STATUS, resolvePostingBinding, samePostingRouteAddress } from './posting-binding.mjs';
import { CONFIRM_RE, NEXT_RE, REFUSED_RE, SUBMIT_RE } from './fill.mjs';
import { providerReceiptCopy, providerSamePosting } from './ats-form-rules.mjs';

// Match the complete route relative to the proved source directory, never a
// suffix under an unknown parent such as ApplicationSave/ApplicationReview.
const REVIEW_PATH_RE = /^(?:application\/|application)?(?:review|preview|summary)\/?$/i;
const PROFILE_CONTINUATION_RE = /(?:already submitted your personal information|(?:account|profile|personal information) (?:has been |was |is )?(?:created|saved|updated)).{0,300}(?:application|apply|review|continue)/i;
const NOT_SUBMITTED_APPLICATION_RE = new RegExp([
  String.raw`\bapplication\b.{0,120}\b(?:(?:has|was|is)(?:\s+(?:not|n['’]t)|n['’]t)\s+(?:been\s+)?(?:submitted|sent|received|completed)|not\s+(?:yet\s+)?(?:submitted|sent|received|completed))\b`,
  String.raw`\bbewerbung\b.{0,120}\b(?:nicht|noch nicht)\b.{0,60}\b(?:eingereicht|gesendet|übermittelt|abgeschickt|abgesendet|versendet|abgeschlossen)\b`,
  String.raw`\b(?:candidatura|domanda)\b.{0,120}\bnon\b.{0,60}\b(?:inviata|inoltrata|presentata|trasmessa|completata)\b`,
  String.raw`\bcandidature\b.{0,120}\bn['’](?:a pas été|est pas)(?=$|[^\p{L}\p{N}]).{0,60}\b(?:envoyée|soumise|transmise|terminée)(?=$|[^\p{L}\p{N}])`,
].join('|'), 'iu');
const INCOMPLETE_APPLICATION_RE = new RegExp([
  String.raw`\b(?:continue|resume|proceed|finish)(?:\s+(?:your|the|this|my|a|an|with|to|and|filling|out|online|job|current|next|rest|application|process)){0,8}\s+\b(?:application|candidature|bewerbung)\b`,
  // "complete" before "application" is often adjectival ("submit a complete
  // application"); require a verb object/determiner and reject preceded "a/an".
  String.raw`(?<!\b(?:a|an|one|your|our|their|his|her|the|this|my|such)\s+)\bcomplete(?:\s+(?:your|the|this|my|a|an|with|to|and|filling|out|online|job|current|next|rest|application|process)){1,8}\s+\b(?:application|candidature|bewerbung)\b`,
  String.raw`\b(?:incomplete|unfinished)\s+(?:job\s+)?application\b`,
  String.raw`\bapplication\b.{0,120}\b(?:incomplete|unfinished|not (?:yet )?(?:complete|finished|submitted|sent)|has not been (?:completed|submitted|sent)|still (?:needs|requires) completion|to be completed|to complete)\b`,
  String.raw`\bbewerbung\b.{0,120}\b(?:unvollständig(?:e|en)?|nicht (?:vollständig|abgeschlossen|eingereicht|gesendet|fertig)|noch nicht (?:abgeschlossen|eingereicht|vollständig|fertig)|fortsetzen|vervollständigen)\b`,
  String.raw`\bcandidature\b.{0,120}\b(?:incomplète|inachevée|pas encore (?:terminée|envoyée|complète|soumise)|n['’]est pas (?:encore )?(?:complète|terminée|envoyée|soumise)|(?:à|a) compléter|poursuivre|compléter)(?=$|[^\p{L}\p{N}])`,
  String.raw`\bcandidatura\b.{0,120}\b(?:incomplet[ao]|non (?:è|e')\s+(?:ancora\s+)?(?:stata\s+)?(?:completat[ao]|inviat[ao]|complet[ao])|non (?:ancora\s+)?(?:completat[ao]|inviat[ao]|complet[ao])|da completare|continua|completa|prosegui)\b`,
].join('|'), 'iu');
const DOCUMENT_ROLE_LABEL_RE = /\b(?:resume|cv|curriculum\s+vitae|lebenslauf)\s*\/\s*(?:resume|cv|curriculum\s+vitae|lebenslauf)\b|\bresume\s*(?:[*:])(?=\s|$)/gi;
const APPLICATION_REFERENCE_RE = /\b(?:application|candidatur[ae]|bewerbung)\b/iu;
const APPLICATION_ANAPHORIC_INCOMPLETE_RE = new RegExp([
  String.raw`^\s*(?:(?:it|this|that)\s+)?(?:(?:is|remains|was)\s+)?(?:(?:still\s+)?(?:incomplete|unfinished)|not\s+(?:yet\s+)?(?:complete|finished|submitted|sent)|(?:still\s+)?(?:needs|requires)\s+completion)\b`,
  String.raw`^\s*(?:sie|diese)\s+(?:(?:ist|bleibt|war)\s+)?(?:(?:noch\s+)?(?:unvollständig|unvollstaendig|unvollendet)|nicht\s+(?:vollständig|vollstaendig|abgeschlossen|eingereicht|gesendet|fertig))\b`,
  String.raw`^\s*(?:questa\s+)?(?:(?:è|e')\s+(?:ancora\s+)?(?:incomplet[ao]|da\s+completare)|(?:non\s+è|non\s+e')\s+(?:ancora\s+)?(?:complet[ao]|(?:stata\s+)?completat[ao]|inviat[ao]))\b`,
  String.raw`^\s*(?:elle|cette)\s+(?:(?:est|reste|était)\s+)?(?:(?:encore\s+)?(?:incomplète|inachevée)|n['’]est\s+pas\s+(?:encore\s+)?(?:complète|terminée|envoyée|soumise))(?=$|[^\p{L}\p{N}])`,
].join('|'), 'iu');
const APPLICATION_ANAPHORIC_BRIDGE_RE = new RegExp([
  String.raw`^\s*(?:it|this|that)\s+(?:(?:is|was|has been|remains|will be)\s+)?(?:saved|submitted|received|created|updated|ready\b|available\b|processed\b)`,
  String.raw`^\s*(?:sie|diese)\s+(?:(?:wurde|ist|bleibt|war)\s+)?(?:gespeichert|eingereicht|erhalten|bereit|verfügbar|aktualisiert)`,
  String.raw`^\s*(?:(?:essa|questa)\s+)?(?:(?:è stata|e' stata|è|e'|rimane|era)\s+)?(?:salvata|registrata|inviata|ricevuta|pronta|disponibile|aggiornata)`,
  String.raw`^\s*elle\s+(?:(?:a été|est|reste|était)\s+)?(?:enregistrée|envoyée|reçue|prête|disponible|mise à jour)`,
].join('|'), 'iu');
const REVIEW_INSTRUCTIONS_RE = /(?:please )?review (?:the |your )?information.{0,600}(?:select|click|press).{0,50}(?:submit|apply).{0,80}(?:finali[sz]e|send|submit|complete).{0,40}(?:application|candidature)/i;
const BEFORE_SEND_RE = /(?:review|check).{0,160}(?:before (?:you )?(?:submit|send|apply)|next (?:step|page))/i;
const GENERIC_APPLY_RE = /^(?:apply(?: now)?|bewerben|jetzt bewerben|candidati(?: ora)?|applica|postuler)\W*$/i;
export const EXPAND_ALL_RE = /^(?:expand all(?: sections)?|show all(?: sections)?|alle abschnitte einblenden|alle einblenden|mostra tutte(?: le sezioni)?|espandi tutt[eo](?: le sezioni)?|esplodi tutte le sezioni|afficher toutes les sections|tout afficher|d[ée]velopper\s+tout(?:es(?:\s+les\s+sections)?)?)\W*$/iu;
const WORKDAY_APPLICATION_START_RE = /^(?:start(?:\s+application)?|get\s+started|begin(?:\s+application)?|d[ée]marrer|commencer|comenzar|inizia(?:re)?|jetzt\s+starten)\W*$/iu;
const WORKDAY_PROFILE_INTRO_RE = /\b(?:introduce\s+yourself|présentez[- ]vous|stellen\s+sie\s+sich\s+vor|presentati)\b/iu;
const WORKDAY_APPLICATION_IDENTITY_RE = /^(?:given\s+name(?:\s*\(s\))?|first\s+name|forename|vorname|pr[ée]nom|nome|family\s+name|last\s+name|surname|nachname|nom(?:\s+de\s+famille)?|cognome)/iu;
const WORKDAY_APPLICATION_CONTACT_RE = /^(?:country\s+phone\s+code|phone(?:\s+(?:number|extension|device\s+type))?|telephone(?:\s+(?:number|extension))?|t[ée]l[ée]phone|telefon(?:nummer)?|telefono|e-?mail|email|adresse\s+e-?mail|indirizzo\s+e-?mail)/iu;
const APPLICATION_DIVERSION_TITLE_RE = /^(?:talent\s*pool|talentpool|introduce\s+yourself|spontaneous\s+application|unsolicited\s+application|general\s+application|initiativbewerbung|initiativ\s+bewerbung|initiativbewerbungen|create\s+(?:a\s+)?job\s*alerts?|job\s*alerts?|job[- ]?abo\s+(?:erstellen|anlegen|cr[eé]er)|stellenalarm|jobbenachrichtigung|présentez[- ]?vous|candidature\s+(?:spontanée|spontanee|libre)|alerte\s+(?:emploi|offre)|cr[eé]er\s+une\s+alerte(?:\s+(?:emploi|offre))?|creer\s+une\s+alerte(?:\s+(?:emploi|offre))?|presentati|candidatura\s+(?:spontanea|libera)|autocandidatura|avviso\s+(?:di\s+)?lavoro|crea\s+(?:un['’]?\s+)?avviso)\W*$/iu;
const APPLICATION_DESTINATION_TITLE_RE = /^(?:talent\s*pool|talentpool|spontaneous\s+application|unsolicited\s+application|general\s+application|initiativbewerbung|initiativ\s+bewerbung|initiativbewerbungen|create\s+(?:a\s+)?job\s*alerts?|job\s*alerts?|job[- ]?abo\s+(?:erstellen|anlegen|cr[eé]er)|stellenalarm|jobbenachrichtigung|candidature\s+(?:spontanée|spontanee|libre)|alerte\s+(?:emploi|offre)|cr[eé]er\s+une\s+alerte(?:\s+(?:emploi|offre))?|creer\s+une\s+alerte(?:\s+(?:emploi|offre))?|candidatura\s+(?:spontanea|libera)|autocandidatura|avviso\s+(?:di\s+)?lavoro|crea\s+(?:un['’]?\s+)?avviso)\W*$/iu;
const APPLICATION_DIVERSION_CONTROL_RE = /^(?:talent\s*pool|talentpool|introduce\s+yourself|initiativbewerbung|initiativ\s+bewerbung|initiativbewerbungen|create\s+(?:a\s+)?job\s*alert|job\s*alert|job[- ]?abo|stellenalarm|jobbenachrichtigung|présentez[- ]?vous|candidature\s+(?:spontanée|spontanee|libre)|cr[eé]er\s+une\s+alerte(?:\s+(?:emploi|offre))?|creer\s+une\s+alerte(?:\s+(?:emploi|offre))?|presentati|candidatura\s+(?:spontanea|libera)|autocandidatura|avviso\s+(?:di\s+)?lavoro|crea\s+(?:un['’]?\s+)?avviso)\W*$/iu;
const APPLICATION_DIVERSION_URL_RE = /\/(?:introduce(?:your)?self|talent[-_]?pool|spontaneous[-_]?application|unsolicited[-_]?application|general[-_]?application|job[-_]?alert|jobabo|stellenalarm|initiativbewerbung|jobbenachrichtigung)(?:[/?#]|$)/iu;
const APPLICATION_DIVERSION_WARNING_RE = /\b(?:not\s+an\s+application\s+for\s+a\s+specific\s+job|pas\s+une\s+candidature\s+pour\s+un\s+poste\s+sp[eé]cifique|keine\s+bewerbung\s+f[uü]r\s+eine\s+bestimmte\s+stelle|non\s+è\s+una\s+candidatura\s+per\s+una\s+posizione\s+specifica|unsolicited\s+application|spontaneous\s+application|general\s+application|candidature\s+(?:spontanée|spontanee|libre)|candidatura\s+(?:spontanea|libera)|initiativbewerbung|initiativ\s+bewerbung)\b/iu;
const APPLICATION_NOT_SPECIFIC_WARNING_RE = /\b(?:not\s+an\s+application\s+for\s+a\s+specific\s+job|pas\s+une\s+candidature\s+pour\s+un\s+poste\s+sp[eé]cifique|keine\s+bewerbung\s+f[uü]r\s+eine\s+bestimmte\s+stelle|non\s+è\s+una\s+candidatura\s+per\s+una\s+posizione\s+specifica|unsolicited\s+application|spontaneous\s+application|general\s+application|candidature\s+(?:spontanée|spontanee|libre)|candidatura\s+(?:spontanea|libera)|initiativbewerbung|initiativ\s+bewerbung)\b/iu;
// A spontaneous application (order.applicationKind) goes to the employer's talent pool or unsolicited-application
// form, which every other order must refuse: only a job-alert signup stays a diversion for it.
const JOB_ALERT_ALTERNATIVES = String.raw`create\s+(?:a\s+)?job\s*alerts?|job\s*alerts?|job[- ]?abo(?:\s+(?:erstellen|anlegen|cr[eé]er))?|stellenalarm|jobbenachrichtigung|alerte\s+(?:emploi|offre)|cr[eé]er\s+une\s+alerte(?:\s+(?:emploi|offre))?|creer\s+une\s+alerte(?:\s+(?:emploi|offre))?|avviso\s+(?:di\s+)?lavoro|crea\s+(?:un['’]?\s+)?avviso`;
const JOB_ALERT_ONLY_RE = new RegExp(String.raw`^(?:${JOB_ALERT_ALTERNATIVES})\W*$`, 'iu');
const JOB_ALERT_URL_RE = /\/(?:job[-_]?alerts?|jobabo|stellenalarm|jobbenachrichtigung)(?:[/?#]|$)/iu;
const APPLICATION_GENERIC_HEADING_RE = /^(?:application|bewerbung|candidatura|candidature)\W*$/iu;
const APPLICANT_IDENTITY_LABEL_RE = /^(?:e-?mail|first name|last name|nome|cognome|vorname|nachname)\b/i;
const GRAVITY_FORMS_RECEIPT_RE = new RegExp([
  String.raw`\bthank\s+you\s+for\s+your\s+application\b`,
  String.raw`\byour\s+application\s+(?:has\s+been\s+)?received\b`,
  String.raw`\bapplication\s+(?:has\s+been\s+)?successfully\s+submitted\b`,
  String.raw`\bvielen\s+dank\s+f(?:ü|ue)r\s+(?:ihre|deine)\s+bewerbung\b`,
  String.raw`\bihre\s+bewerbung\s+ist\s+eingegangen\b`,
  String.raw`\bbewerbung\s+(?:wurde|ist)\s+(?:erfolgreich\s+)?(?:eingereicht|übermittelt|uebermittelt|eingegangen)\b`,
  String.raw`\bmerci\s+pour\s+votre\s+candidature\b`,
  String.raw`\bvotre\s+candidature\s+(?:a\s+été\s+)?(?:reçue|recu|envoyée|envoyee|transmise)\b`,
  String.raw`\bgrazie\s+per\s+la\s+candidatura\b`,
  String.raw`\bla\s+tua\s+candidatura\s+(?:è\s+stata\s+)?(?:ricevuta|inviata|inoltrata)\b`,
  String.raw`\babbiamo\s+ricevuto\s+la\s+tua\s+candidatura\b`,
].join('|'), 'iu');

function gravityFormKey(value) {
  const match = /^(?:gform_(?:confirmation_message_|confirmation_wrapper_|wrapper_)?)(\d+)$/i.exec(String(value || '').trim());
  return match ? `gform_${match[1]}` : '';
}

function gravityFormIdentity(value) {
  const source = String(value || '').trim();
  const separator = source.indexOf('\u0000');
  const frame = separator >= 0 ? source.slice(0, separator) : null;
  const form = gravityFormKey(separator >= 0 ? source.slice(separator + 1) : source);
  return form ? { form, frame } : null;
}

function sameGravityForm(one, other) {
  const left = gravityFormIdentity(one);
  const right = gravityFormIdentity(other);
  return Boolean(left && right && left.form === right.form
    && (left.frame === null || right.frame === null || left.frame === right.frame));
}

/** The same posting-bound final-review test is shared by the runner and encrypted-evidence repair. */
export function finalReviewStageChecks(snapshot, {
  url = snapshot?.url,
  applyUrl,
  postingUrl = '',
  sourceProtocol = null,
  workdayStepContinuity = null,
} = {}) {
  const routeKey = workdayRouteContinuityKey(url);
  const applyRouteKey = workdayRouteContinuityKey(applyUrl);
  const postingRouteKey = workdayRouteContinuityKey(postingUrl);
  const workdayContinuityBound = isWorkdayTenantUrl(applyUrl)
    && workdayStepContinuity?.version === 1
    && Boolean(routeKey && routeKey === workdayStepContinuity.routeKey
      && applyRouteKey && applyRouteKey === workdayStepContinuity.applyRouteKey
      && postingRouteKey && postingRouteKey === workdayStepContinuity.postingRouteKey
      && selectedWorkdayPostingMatches(postingUrl, workdayJobRoute(url)));
  return {
    routeBound: Boolean(workdayContinuityBound || boundRoute(url, applyUrl, sourceProtocol)),
    reviewInstructions: REVIEW_INSTRUCTIONS_RE.test(String(snapshot?.text || '')),
  };
}

/**
 * SuccessFactors prefixes required labels with a visual marker (for example
 * "* E-Mail") while keeping the control itself as a plain text input. Strip
 * only that marker before checking the semantic identity label; an arbitrary
 * nearby field must not substitute for applicant identity.
 */
function applicantIdentityLabel(value) {
  return String(value || '').normalize('NFKC').replace(/\p{Cf}/gu, '').replace(/\s+/gu, ' ').trim()
    .replace(/^(?:[*•·]\s*)+/u, '').trim();
}

function isApplicantIdentity(field) {
  return field?.inputType === 'email' || APPLICANT_IDENTITY_LABEL_RE.test(applicantIdentityLabel(field?.label));
}

function applicantIdentityKind(field) {
  const label = applicantIdentityLabel(field?.label);
  if (field?.inputType === 'email' || /^e-?mail\b/i.test(label)) return 'email';
  if (/^(?:first name|given name|forename|vorname|nome)\b/i.test(label)) return 'first_name';
  if (/^(?:last name|surname|family name|nachname|cognome)\b/i.test(label)) return 'last_name';
  return '';
}

function applicationFormKey(control) {
  const formId = String(control?.formId || '').trim();
  return formId ? `${Number(control?.frame || 0)}\u0000${formId}` : '';
}

function sameDocumentFragment(href, url) {
  if (!String(href || '').includes('#')) return false;
  const current = parsed(url);
  if (!current) return false;
  let destination;
  try { destination = new URL(href, current.href); } catch { return false; }
  return Boolean(destination && current.origin === destination.origin
    && current.pathname === destination.pathname && current.search === destination.search);
}

/**
 * A bare Apply link is an in-page opener only when the same frame contains a
 * single applicant form with its own step or send control. Ambiguous links
 * remain visible to the stage classifier as unknown Apply actions.
 */
export function inPageApplicationOpeners(snapshot, url = snapshot?.url) {
  const buttons = Array.isArray(snapshot?.buttons) ? snapshot.buttons : [];
  const fields = Array.isArray(snapshot?.fields) ? snapshot.fields : [];
  const identityKindsByForm = new Map();
  const cvForms = new Set();
  const uploadedRequiredFileForms = new Set();
  for (const field of fields) {
    const inputType = String(field?.inputType || '').toLowerCase();
    if (field?.disabled || ['hidden', 'submit', 'button', 'reset', 'image'].includes(inputType)) continue;
    const form = applicationFormKey(field);
    if (!form) continue;
    const isFile = field?.kind === 'file' || String(field?.inputType || '').toLowerCase() === 'file';
    if (isFile && isCvDocumentLabel(field?.label)) cvForms.add(form);
    if (isFile && field?.required === true && snapshot?.uploadedCv === true) uploadedRequiredFileForms.add(form);
    if (isApplicantIdentity(field)) {
      const kind = applicantIdentityKind(field);
      if (!kind) continue;
      if (!identityKindsByForm.has(form)) identityKindsByForm.set(form, new Set());
      identityKindsByForm.get(form).add(kind);
    }
  }
  // A single e-mail field and an adjacent Submit/Weiter control are common
  // newsletter/contact forms, not enough evidence to hide the posting CTA.
  const identityForms = new Set([...identityKindsByForm]
    .filter(([, kinds]) => kinds.size >= 2).map(([form]) => form));
  const applicationForms = new Set([...identityForms, ...cvForms, ...uploadedRequiredFileForms]);
  const qualifyingForms = new Set(buttons
    .filter((button) => !button?.chrome && !button?.disabled && !button?.href && !button?.leavesDocument
      && (NEXT_RE.test(String(button?.text || '')) || SUBMIT_RE.test(String(button?.text || ''))))
    .map(applicationFormKey).filter((key) => key && applicationForms.has(key)));
  if (qualifyingForms.size !== 1) return [];
  const [applicationForm] = qualifyingForms;
  const applicationFrame = Number(applicationForm.split('\u0000', 1)[0]);
  return buttons.filter((button) => Number(button?.frame || 0) === applicationFrame
    && !String(button?.formId || '').trim()
    && GENERIC_APPLY_RE.test(String(button?.text || ''))
    && !button?.leavesDocument
    && (!button?.href || sameDocumentFragment(button.href, url)));
}

function workdayApplicationStartControl(snapshot, { url = snapshot?.url, applyUrl = '' } = {}) {
  const actual = parsed(url);
  const expected = parsed(applyUrl);
  if (!actual || !expected || actual.protocol !== 'https:' || actual.origin !== expected.origin
    || !isWorkdayTenantUrl(actual.href)
    || !sameWorkdayJobRoute(workdayJobRoute(actual.href), workdayJobRoute(expected.href))) return null;
  const buttons = (snapshot?.buttons || []).filter(button => !button?.chrome && !button?.disabled);
  const controlText = button => String(button?.text || button?.label || button?.ariaLabel || '');
  const applyButtons = buttons.filter(button => GENERIC_APPLY_RE.test(controlText(button)));
  const starts = buttons.filter(button => String(button?.dataAutomationId || '').toLowerCase() !== 'introduceyourselfbutton'
    && !WORKDAY_PROFILE_INTRO_RE.test(`${button?.section || ''} ${button?.context || ''}`)
    && !button?.href && !button?.leavesDocument
    && WORKDAY_APPLICATION_START_RE.test(controlText(button)));
  const fields = (snapshot?.fields || []).filter(field => !field?.chrome && !field?.disabled
    && !['hidden', 'submit', 'button', 'reset', 'image'].includes(String(field?.inputType || '').toLowerCase()));
  if (applyButtons.length === 0 || starts.length !== 1 || fields.length > 0) return null;
  return starts[0];
}

/**
 * A mounted Workday step can expose only candidate fields and «Save and
 * Continue»: the original Apply/start control is gone by then. Keep this
 * proof narrow so a bound posting shell or an account/profile page cannot be
 * promoted to an application merely because it has a Continue button.
 */
function activeWorkdayApplicationField(field) {
  return !field?.chrome && !field?.disabled && field?.hidden !== true && field?.visible !== false
    && field?.readOnly !== true && field?.readonly !== true
    && !['hidden', 'submit', 'button', 'reset', 'image'].includes(String(field?.inputType || '').toLowerCase());
}

function activeWorkdayStepControl(button) {
  return !button?.chrome && !button?.disabled && button?.hidden !== true && button?.visible !== false
    && !button?.href && !button?.leavesDocument;
}

export function workdayStepControlIntent(button) {
  const labels = [button?.text, button?.label, button?.ariaLabel, button?.labelName, button?.title, button?.name]
    .filter(value => typeof value === 'string' && value.trim())
    .map(value => value.normalize('NFKC').replace(/\p{Cf}/gu, '').replace(/\s+/gu, ' ').trim());
  if (!labels.length) return 'none';
  const matches = labels.map(label => ({ next: NEXT_RE.test(label), submit: SUBMIT_RE.test(label) }));
  const hasNext = matches.some(match => match.next);
  const hasSubmit = matches.some(match => match.submit);
  if (!hasNext && !hasSubmit) return 'none';
  if (hasNext && hasSubmit) return 'ambiguous';
  const intent = hasNext ? 'next' : 'submit';
  return matches.every(match => match[intent]) ? intent : 'ambiguous';
}

function workdayApplicationFormOwnerKey(control) {
  const frame = validFrameIndex(control?.frame);
  const formId = typeof control?.formId === 'string' ? control.formId.trim() : '';
  return frame === null || !formId ? '' : `${frame}\u0000${formId}`;
}

const WORKDAY_GIVEN_NAME_RE = /^(?:given\s+name(?:\s*\(s\))?|first\s+name|forename|vorname|pr[ée]nom|nome)(?:\b|[＊*]|\s|$)/iu;
const WORKDAY_FAMILY_NAME_RE = /^(?:family\s+name|last\s+name|surname|nachname|nom(?:\s+de\s+famille)?|cognome)(?:\b|[＊*]|\s|$)/iu;
const WORKDAY_EMAIL_RE = /^(?:e-?mail|email|adresse\s+e-?mail|indirizzo\s+e-?mail)\b/iu;

function workdayRequisitionIdentityKey(value) {
  const route = workdayJobRoute(value);
  return route ? JSON.stringify([route.origin, route.basePath]) : '';
}

function workdaySubmitOnlyUiState(value) {
  const route = workdayJobRoute(value);
  return route && ['', '?view=form'].includes(route.search) ? route.search : null;
}

function workdaySubmitOnlyApplicantFields(fields) {
  const labels = fields.map(field => applicantIdentityLabel(field?.label || field?.name || ''));
  return labels.some(label => WORKDAY_GIVEN_NAME_RE.test(label))
    && labels.some(label => WORKDAY_FAMILY_NAME_RE.test(label))
    && fields.some((field, index) => field?.inputType === 'email' || WORKDAY_EMAIL_RE.test(labels[index]));
}

function workdaySubmitOnlyControlBinding(control, { url, applyUrl } = {}) {
  const formKey = workdayApplicationFormOwnerKey(control);
  const frameUrl = typeof control?.frameUrl === 'string' ? control.frameUrl : '';
  const pageUrl = typeof control?.pageUrl === 'string' ? control.pageUrl : '';
  const documentInstance = typeof control?.documentInstance === 'string' ? control.documentInstance : '';
  const controlInstance = typeof control?.controlInstance === 'string' ? control.controlInstance : '';
  const formInstance = typeof control?.formInstance === 'string' ? control.formInstance : '';
  const formAction = typeof control?.formAction === 'string' ? control.formAction : '';
  const submitterFormAction = typeof control?.submitterFormAction === 'string'
    ? control.submitterFormAction : '';
  const target = String(control?.formTarget || '').toLowerCase();
  const submitterTarget = String(control?.submitterFormTarget || '').toLowerCase();
  if (!formKey || !frameUrl || pageUrl !== url || !documentInstance || !controlInstance || !formInstance
    || !isWorkdayApplicationFrameBound(frameUrl, url, applyUrl)
    || String(control?.formMethod || '').toLowerCase() !== 'post'
    || String(control?.submitterFormMethod || '').toLowerCase() !== 'post'
    || !['', '_self'].includes(target) || !['', '_self'].includes(submitterTarget)
    || !isWorkdayApplicationRouteBound(formAction, applyUrl)
    || !isWorkdayApplicationRouteBound(submitterFormAction, applyUrl)) return null;
  return { formKey, frameUrl, pageUrl, documentInstance, controlInstance, formInstance, formAction, submitterFormAction };
}

function sameWorkdaySubmitOnlyControl(control, binding) {
  return Boolean(binding && workdayApplicationFormOwnerKey(control) === binding.formKey
    && control?.frameUrl === binding.frameUrl && control?.pageUrl === binding.pageUrl
    && control?.documentInstance === binding.documentInstance
    && control?.controlInstance === binding.controlInstance && control?.formInstance === binding.formInstance
    && control?.formAction === binding.formAction && control?.submitterFormAction === binding.submitterFormAction);
}

export function workdayRouteContinuityKey(value) {
  const route = workdayJobRoute(value);
  return route ? JSON.stringify([route.origin, route.basePath, route.search]) : '';
}

function selectedWorkdayPostingMatches(postingUrl, currentRoute) {
  const selected = workdayJobRoute(postingUrl);
  return Boolean(selected && currentRoute && sameWorkdayJobRoute(selected, currentRoute));
}

function workdayApplicationFormSurface(snapshot, {
  url = snapshot?.url,
  applyUrl = '',
  postingUrl = '',
  sourceProtocol = null,
  workdayStepContinuity = null,
  applicationEntryProven = false,
  finalSubmitGuardProven = false,
} = {}) {
  if (!isWorkdayTenantUrl(url) || !isWorkdayApplicationRouteBound(url, applyUrl)) {
    return workdayStepContinuity ? { continuityFailed: true } : null;
  }
  if (authPageKind(snapshot) !== 'none' || snapshot?.passwordVisible === true || codeField(snapshot)
    || applicationDiversionHint(snapshot)) {
    return workdayStepContinuity ? { continuityFailed: true } : null;
  }
  const currentRoute = workdayJobRoute(url);
  if (!selectedWorkdayPostingMatches(postingUrl, currentRoute)) return workdayStepContinuity
    ? { continuityFailed: true }
    : null;

  const fields = (Array.isArray(snapshot?.fields) ? snapshot.fields : []).filter(activeWorkdayApplicationField);
  const actionControls = (Array.isArray(snapshot?.buttons) ? snapshot.buttons : [])
    .filter(button => !button?.chrome && !button?.href && !button?.leavesDocument)
    .map(button => ({ button, intent: workdayStepControlIntent(button) }))
    .filter(({ intent }) => intent !== 'none');
  const ambiguousControl = actionControls.some(({ intent }) => intent === 'ambiguous');
  if (ambiguousControl) return workdayStepContinuity
    ? { continuityFailed: true }
    : { ambiguousStepControl: true };
  const rawNextControls = actionControls.filter(({ intent }) => intent === 'next').map(({ button }) => button);
  const rawSubmitControls = actionControls.filter(({ intent }) => intent === 'submit').map(({ button }) => button);
  const nextControls = rawNextControls.filter(activeWorkdayStepControl);
  const submitControls = rawSubmitControls.filter(activeWorkdayStepControl);

  if (workdayStepContinuity?.version === 2) {
    const routeIdentityKey = workdayRequisitionIdentityKey(url);
    const applyRouteIdentityKey = workdayRequisitionIdentityKey(applyUrl);
    const postingRouteIdentityKey = workdayRequisitionIdentityKey(postingUrl);
    const currentRouteKey = workdayRouteContinuityKey(url);
    const applyRouteKey = workdayRouteContinuityKey(applyUrl);
    const postingRouteKey = workdayRouteContinuityKey(postingUrl);
    const uiState = workdaySubmitOnlyUiState(url);
    const contextIsSame = routeIdentityKey !== ''
      && routeIdentityKey === workdayStepContinuity.routeIdentityKey
      && applyRouteIdentityKey === workdayStepContinuity.applyRouteIdentityKey
      && postingRouteIdentityKey === workdayStepContinuity.postingRouteIdentityKey
      && currentRouteKey === workdayStepContinuity.routeKey
      && applyRouteKey === workdayStepContinuity.applyRouteKey
      && postingRouteKey === workdayStepContinuity.postingRouteKey
      && uiState !== null && uiState === workdayStepContinuity.uiState
      && workdayStepContinuity.control?.formKey === workdayStepContinuity.formKey;
    if (!contextIsSame || rawNextControls.length !== 0 || rawSubmitControls.length !== 1
      || submitControls.length !== 1) return { continuityFailed: true };
    const submitControl = submitControls[0];
    const binding = workdaySubmitOnlyControlBinding(submitControl, { url, applyUrl });
    if (!sameWorkdaySubmitOnlyControl(submitControl, workdayStepContinuity.control)
      || !binding || binding.formKey !== workdayStepContinuity.formKey) return { continuityFailed: true };
    const formFields = fields.filter(field => workdayApplicationFormOwnerKey(field) === binding.formKey);
    return workdaySubmitOnlyApplicantFields(formFields)
      ? { finalSubmission: true, control: submitControl }
      : { continuityFailed: true };
  }

  if (workdayStepContinuity) {
    const applyRouteKey = workdayRouteContinuityKey(applyUrl);
    const currentRouteKey = workdayRouteContinuityKey(url);
    const postingRouteKey = workdayRouteContinuityKey(postingUrl);
    const contextIsSame = workdayStepContinuity.version === 1
      && typeof workdayStepContinuity.formKey === 'string'
      && currentRouteKey !== ''
      && currentRouteKey === workdayStepContinuity.routeKey
      && applyRouteKey === workdayStepContinuity.applyRouteKey
      && postingRouteKey === workdayStepContinuity.postingRouteKey;
    if (!contextIsSame || authPageKind(snapshot) !== 'none' || snapshot?.passwordVisible === true
      || codeField(snapshot) || applicationDiversionHint(snapshot)) return { continuityFailed: true };

    if (rawNextControls.length === 1 && rawSubmitControls.length === 0 && nextControls.length === 1) {
      const nextControl = nextControls[0];
      const nextKey = workdayApplicationFormOwnerKey(nextControl);
      if (!nextKey || nextKey !== workdayStepContinuity.formKey) return { continuityFailed: true };
      const formFields = fields.filter(field => workdayApplicationFormOwnerKey(field) === nextKey);
      if (!formFields.length) return { continuityFailed: true };
      return { continuation: true, control: nextControl };
    }

    if (rawNextControls.length !== 0 || rawSubmitControls.length !== 1 || submitControls.length !== 1) {
      return { continuityFailed: true };
    }
    const submitControl = submitControls[0];
    const nextKey = workdayApplicationFormOwnerKey(submitControl);
    if (!nextKey || nextKey !== workdayStepContinuity.formKey) return { continuityFailed: true };
    const formFields = fields.filter(field => workdayApplicationFormOwnerKey(field) === nextKey);
    if (formFields.length) return { finalSubmission: true, control: submitControl };
    const finalReview = Object.values(finalReviewStageChecks(snapshot, {
      url, applyUrl, postingUrl, sourceProtocol, workdayStepContinuity,
    })).every(Boolean);
    return finalReview
      ? { finalReviewSubmission: true, control: submitControl }
      : { continuityFailed: true };
  }

  if (rawNextControls.length > 0 && rawSubmitControls.length > 0) return { ambiguousStepControl: true };
  if (rawNextControls.length === 0 && rawSubmitControls.length > 0) {
    if (rawSubmitControls.length !== 1 || submitControls.length !== 1) return { ambiguousStepControl: true };
    const submitControl = submitControls[0];
    const formKey = workdayApplicationFormOwnerKey(submitControl);
    const formFields = formKey ? fields.filter(field => workdayApplicationFormOwnerKey(field) === formKey) : [];
    const routeIdentityKey = workdayRequisitionIdentityKey(url);
    const applyRouteIdentityKey = workdayRequisitionIdentityKey(applyUrl);
    const postingRouteIdentityKey = workdayRequisitionIdentityKey(postingUrl);
    const uiState = workdaySubmitOnlyUiState(url);
    const control = workdaySubmitOnlyControlBinding(submitControl, { url, applyUrl });
    const routeIdentityBound = routeIdentityKey !== ''
      && routeIdentityKey === applyRouteIdentityKey
      && routeIdentityKey === postingRouteIdentityKey
      && selectedWorkdayPostingMatches(postingUrl, currentRoute);
    const initialSingleSubmit = applicationEntryProven === true && finalSubmitGuardProven === true
      && routeIdentityBound && uiState !== null && control?.formKey === formKey
      && workdaySubmitOnlyApplicantFields(formFields);
    return { singleSubmitCandidate: true, ...(initialSingleSubmit ? { initialSingleSubmit: true, control, uiState } : {}) };
  }
  if (rawNextControls.length !== 1 || rawSubmitControls.length !== 0 || nextControls.length !== 1) return null;
  const nextKey = workdayApplicationFormOwnerKey(nextControls[0]);
  // An unowned control cannot borrow identity/contact evidence from every
  // visible form on the page. Without the explicit form/frame binding, a
  // search or profile field can be combined with a contact field from a
  // different surface and falsely promote the page to an application form.
  if (!nextKey) return null;
  const formFields = fields.filter(field => workdayApplicationFormOwnerKey(field) === nextKey);
  const hasIdentity = formFields.some(field => WORKDAY_APPLICATION_IDENTITY_RE.test(String(field?.label || field?.name || '').trim()));
  const hasContact = formFields.some(field => field?.inputType === 'email'
    || WORKDAY_APPLICATION_CONTACT_RE.test(String(field?.label || field?.name || '').trim()));
  const routeKey = workdayRouteContinuityKey(url);
  const applyRouteKey = workdayRouteContinuityKey(applyUrl);
  const postingRouteKey = workdayRouteContinuityKey(postingUrl);
  return hasIdentity && hasContact && routeKey && routeKey === applyRouteKey && postingRouteKey
    ? { initial: true, formKey: nextKey }
    : null;
}

/**
 * Bind a later Workday step only to the previously observed application form
 * for the same selected posting. The proof is in-memory runner state; it never
 * derives ownership from page copy or from a different frame/form.
 */
export function workdayApplicationStepProof(snapshot, {
  url = snapshot?.url,
  applyUrl = '',
  postingUrl = '',
  applicationEntryProven = false,
  finalSubmitGuardProven = false,
} = {}) {
  const surface = workdayApplicationFormSurface(snapshot, {
    url, applyUrl, postingUrl, applicationEntryProven, finalSubmitGuardProven,
  });
  if (surface?.initialSingleSubmit) {
    const routeKey = workdayRouteContinuityKey(url);
    const applyRouteKey = workdayRouteContinuityKey(applyUrl);
    const postingRouteKey = workdayRouteContinuityKey(postingUrl);
    const routeIdentityKey = workdayRequisitionIdentityKey(url);
    const applyRouteIdentityKey = workdayRequisitionIdentityKey(applyUrl);
    const postingRouteIdentityKey = workdayRequisitionIdentityKey(postingUrl);
    if (!routeKey || !routeIdentityKey || routeIdentityKey !== applyRouteIdentityKey
      || routeIdentityKey !== postingRouteIdentityKey || !postingRouteKey) return null;
    return {
      version: 2,
      routeKey,
      applyRouteKey,
      postingRouteKey,
      routeIdentityKey,
      applyRouteIdentityKey,
      postingRouteIdentityKey,
      uiState: surface.uiState,
      formKey: surface.control.formKey,
      control: surface.control,
    };
  }
  if (!surface?.initial) return null;
  const routeKey = workdayRouteContinuityKey(url);
  const applyRouteKey = workdayRouteContinuityKey(applyUrl);
  const postingRouteKey = workdayRouteContinuityKey(postingUrl);
  if (!routeKey || routeKey !== applyRouteKey || !postingRouteKey
    || !selectedWorkdayPostingMatches(postingUrl, workdayJobRoute(url))) return null;
  return {
    version: 1,
    routeKey,
    applyRouteKey,
    postingRouteKey,
    formKey: surface.formKey,
  };
}

function brassRingApplicationStartControl(snapshot, applicationEntryProven = false) {
  if (applicationEntryProven !== true) return null;
  const controls = (snapshot?.buttons || []).filter(button => !button?.chrome && !button?.disabled);
  const applyNow = controls.filter((button) => !button?.href && !button?.formId
    && validFrameIndex(button?.frame) === 0 && !button?.leavesDocument
    && /^apply now$/iu.test(String(button?.text || button?.label || button?.ariaLabel || '').normalize('NFKC').trim()));
  if (applyNow.length !== 1 || brassRingActiveFields(snapshot, applyNow[0]).length > 0) return null;
  return applyNow[0];
}

function validFrameIndex(value) {
  if (typeof value === 'number') return Number.isSafeInteger(value) && value >= 0 ? value : null;
  if (typeof value !== 'string' || !/^\d+$/u.test(value)) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

// A SuccessFactors profile/application page may keep the CV in «Meine
// Dokumente» and expose no file input in the current snapshot. Only a
// question-specific label/name may prove the same form; section headings,
// context inherited from an ancestor, and arbitrary profile text do not.
const APPLICATION_QUESTION_RE = /(?:work\s+permit|permit\s+for|salary\s+expectations?|expected\s+salary|workload(?=[^?？]{0,100}[?？])|starting\s+date|earliest\s+start|notice\s+period|how\s+did\s+you\s+hear|motivat(?:ion|ed).{0,80}(?:apply|position|role|stelle|poste|posto|candidatur)|experience.{0,80}(?:position|role|stelle|job|poste|posto|emploi)|nebenbeschäftigung|brutto[-\s]jahreslohn(?:vorstellung)?|wie\s+haben\s+sie\s+von\s+dieser\s+stelle\s+erfahren|was\s+hat\s+dich\s+motiviert|welche\s+erfahrungen|salaire.{0,80}(?:attendu|souhait)|rémunération.{0,80}(?:attendue|souhait)|expérience.{0,80}(?:poste|emploi|fonction)|pourquoi.{0,80}(?:poste|emploi|candidature)|esperienza.{0,80}(?:ruolo|posizione|lavoro)|retribuzione(?:\s+attesa)?)/iu;
const APPLICANT_PROFILE_SECTION_RE = /\b(?:profile information|personal information|personal details|candidate information|contact information|profilinformationen|persönliche (?:daten|angaben|informationen)|données personnelles|informazioni personali|dati personali)\b/iu;
const JOB_QUESTIONS_SECTION_RE = /\b(?:job[-\s]specific (?:information|questions)|position[-\s]specific (?:information|questions)|application questions|stellenspezifische informationen|stellenbezogene fragen|questions (?:sur|liées à) (?:le poste|la candidature)|domande (?:specifiche|relative) (?:alla posizione|alla candidatura))\b/iu;
// With no posting key, a submission handoff can bind only a recognized receipt
// endpoint. A same-origin `/other/` page repeating the role title is not a
// receipt proof, even when the preceding review route was observed.
const RECEIPT_PATH_RE = /(?:^|\/)(?:thank[-_ ]?you|receipt|complete(?:d)?|confirmation|success|submitted)\/?$/i;
// SuccessFactors keeps its application, and the page that confirms it, at the same session route
// (`/portalcareer?_s.crb=…`, Helsana s2Tbwwjd 2026-11-10: «Vielen Dank für Ihre Bewerbung. Ihre Angaben wurden
// übermittelt.» with «Zurück zum Stellenüberblick» and «Profil anzeigen» only): no posting key and no receipt path.
const SUCCESS_FACTORS_APPLICATION_PATH_RE = /^\/(?:portalcareer|career)\/?$/i;
// The site's own language selector is chrome, not a form field left to fill.

/**
 * A SuccessFactors receipt: the runner pressed the final control on a SuccessFactors application page of this
 * origin, and the page now at the same application route says explicitly that the application was received
 * (CONFIRM_RE), with no form left on it (no field but the site's own controls the extractor marks `chrome`, no submit control) and no
 * validation error. The thank-you copy of a page that still holds the form is not one.
 */
function successFactorsReceipt(snapshot, { actual, source }) {
  if (!SUCCESS_FACTORS_APPLICATION_PATH_RE.test(actual.pathname) || !SUCCESS_FACTORS_APPLICATION_PATH_RE.test(source.pathname)) return false;
  if ((snapshot.errors || []).length) return false;
  const formFields = (snapshot.fields || []).filter(field => !field.disabled && !field.chrome
    && !['hidden', 'submit', 'button', 'reset', 'image'].includes(field.inputType));
  return formFields.length === 0 && !(snapshot.fields || []).some(field => field.invalid === true);
}

/** Workday confirms a submitted application on its requisition route or tenant completed-application route. */
function workdayCompletedApplicationMatchesPosting(snapshot, { completedRoute, sourceRoute, job }) {
  if (!completedRoute || !sameWorkdaySite(completedRoute, sourceRoute)) return false;
  const text = String(snapshot?.text || '');
  const reqId = /_(R-?[a-z0-9][a-z0-9-]*|JR-?[a-z0-9][a-z0-9-]*|REQ-?[a-z0-9][a-z0-9-]*|\d{6}-\d+(?:-\d+)*)$/i
    .exec(sourceRoute.requisitionSlug || '')?.[1] || '';
  if (reqId) {
    const escaped = reqId.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
    return new RegExp(`(?:^|[^a-z0-9])${escaped}(?:$|[^a-z0-9])`, 'iu').test(text);
  }
  return titleBound(text, job?.title);
}

/** Workday confirms a submitted application on its same requisition route. */
function workdaySubmissionReceipt(snapshot, { actual, source, job, finalSubmission }) {
  if (finalSubmission?.clicked !== true || !CONFIRM_RE.test(String(snapshot?.text || '')) || !actual || !source
    || !trustedPortalTransport(actual) || !trustedPortalTransport(source)
    || actual.origin !== source.origin) return false;
  const sourceRoute = workdayJobRoute(source.href);
  if (!sourceRoute || !['apply', 'manual'].includes(sourceRoute.suffix)) return false;
  const actualRoute = workdayJobRoute(actual.href);
  const sameRequisition = Boolean(actualRoute && ['apply', 'manual'].includes(actualRoute.suffix)
    && sameWorkdayJobRoute(actualRoute, sourceRoute));
  const completedHome = workdayCompletedApplicationMatchesPosting(snapshot, {
    completedRoute: workdayCompletedApplicationRoute(actual.href),
    sourceRoute,
    job,
  });
  if (!sameRequisition && !completedHome) return false;
  if ((snapshot.errors || []).length || (snapshot.fields || []).some(field => field.invalid === true)) return false;
  const activeFields = (snapshot.fields || []).filter(field => !field.disabled && !field.chrome
    && !['hidden', 'submit', 'button', 'reset', 'image'].includes(String(field.inputType || '').toLowerCase()));
  return activeFields.length === 0;
}

const APPLICATION_REGION_UNSUPPORTED_PATTERNS = [
  /\bbewerbung\w*\b.{0,120}\b(?:region|gebiet)\b.{0,120}\bnicht\s+(?:unterstütz|möglich|annehm|zulass)/iu,
  /\bapplication\w*\b.{0,120}\bregion\b.{0,120}\bnot\s+(?:currently\s+)?(?:support|accept)|\b(?:cannot|can't|unable\s+to)\b.{0,120}\bapplication\w*\b.{0,120}\bregion\b/iu,
  /\bcandidature\w*\b.{0,120}\brégion\b.{0,120}\b(?:ne\s+)?(?:pouvons\s+pas|accept|support)|\b(?:ne\s+)?(?:pouvons\s+pas|accept|support)\b.{0,120}\bcandidature\w*\b.{0,120}\brégion\b/iu,
  /\bcandidatur\w*\b.{0,120}\bregion(?:e)?\b.{0,120}\bnon\s+(?:support|accett|ammett)|\bnon\s+(?:possiamo|è\s+possibile|accettiamo)\b.{0,120}\bcandidatur\w*\b.{0,120}\bregion(?:e)?\b/iu,
];

/** The employer page explicitly blocks applications from the candidate's region. */
export function isApplicationRegionUnsupported(text = '') {
  const normalized = String(text || '').replace(/\s+/g, ' ');
  return APPLICATION_REGION_UNSUPPORTED_PATTERNS.some(pattern => pattern.test(normalized));
}

// A form field that asks which position/role the candidate applies for (delapaix.ch: «Posizione *», free text).
const POSITION_FIELD_RE = /^\W*(?:posizione(?:\s+(?:desiderata|richiesta|per\s+cui\s+ti\s+candidi))?|ruolo|funzione|figura\s+professionale|position(?:\s+(?:applied\s+for|desired|sought))?|desired\s+position|job\s+title|role|stelle|gew[uü]nschte\s+stelle|gew[uü]nschte\s+position|funktion|poste(?:\s+(?:souhait[eé]|recherch[eé]|vis[eé]))?|fonction|puesto|cargo)\W*$/iu;

const designatedAddress = (value) => {
  try {
    const url = new URL(String(value || ''));
    return `${url.origin}${url.pathname.replace(/\/+$/u, '')}${url.search}`;
  } catch {
    return '';
  }
};

/**
 * The page is the application page the POSTING ITSELF names (its declared apply URL, from the channel or the job)
 * and its form asks for the position: a generic employer form (even one titled «candidatura spontanea») is then
 * this posting's form, the position field takes the posting's title. Any other URL, or a form with no position
 * field, stays what it was (fail-closed). A same-URL page that holds no form is not designated.
 */
export function isDesignatedGenericApplicationForm(snapshot = {}, designatedUrls = []) {
  const current = designatedAddress(snapshot?.url);
  if (!current) return false;
  if (!(Array.isArray(designatedUrls) ? designatedUrls : [designatedUrls]).some((url) => designatedAddress(url) === current)) return false;
  return (snapshot?.fields || []).some((field) => field?.chrome !== true && field?.kind !== 'file'
    && field?.kind !== 'checkbox' && field?.kind !== 'radio'
    && [field?.label, field?.applicationQuestion, field?.placeholder]
      .some((value) => POSITION_FIELD_RE.test(String(value || '').replace(/\s+/gu, ' ').trim())));
}

/** What stays a diversion for a spontaneous application: the page, its headings, its URL (and controls) naming a job alert. */
function jobAlertOnlyHint(snapshot = {}, { controls = false } = {}) {
  const clean = (value) => String(value || '').replace(/\s+/gu, ' ').trim();
  const text = String(snapshot?.text || '');
  const headings = [snapshot?.title, snapshot?.pageHeading, snapshot?.heading, snapshot?.h1,
    ...(Array.isArray(snapshot?.pageHeadings) ? snapshot.pageHeadings : []),
    ...text.split(/\r?\n/u).map((line) => line.match(/^\s*-\s+heading\s+["'](.+?)["']\s+\[level=1\](?:\s|$)/iu)?.[1] || '')]
    .map(clean).filter(Boolean);
  if (headings.some((heading) => JOB_ALERT_ONLY_RE.test(heading)) || JOB_ALERT_URL_RE.test(String(snapshot?.url || ''))) {
    return 'talent_pool_or_job_alert';
  }
  if (controls) {
    const labels = [...(snapshot?.buttons || []), ...(snapshot?.links || [])]
      .filter((item) => !item?.formId && item?.chrome !== true)
      .map((item) => clean(`${item?.text || ''} ${item?.label || ''} ${item?.ariaLabel || ''} ${item?.title || ''}`));
    if (labels.some((label) => JOB_ALERT_ONLY_RE.test(label))) return 'talent_pool_or_job_alert';
  }
  return '';
}

/** Page-level evidence that the current destination is a talent pool, unsolicited application, or job alert. */
export function applicationDestinationDiversionHint(snapshot = {}, { designatedUrls = [], spontaneous = false } = {}) {
  if (spontaneous) return jobAlertOnlyHint(snapshot);
  if (designatedUrls.length && isDesignatedGenericApplicationForm(snapshot, designatedUrls)) return '';
  const title = String(snapshot?.title || '').replace(/\s+/gu, ' ').trim();
  const text = String(snapshot?.text || '');
  const explicitPageHeadings = [snapshot?.pageHeading, snapshot?.heading, snapshot?.h1,
    ...(Array.isArray(snapshot?.pageHeadings) ? snapshot.pageHeadings : [])]
    .map((value) => String(value || '').replace(/\s+/gu, ' ').trim())
    .filter(Boolean);
  const hasJobSpecificHeading = explicitPageHeadings.some((heading) =>
    !APPLICATION_DESTINATION_TITLE_RE.test(heading)
      && !APPLICATION_NOT_SPECIFIC_WARNING_RE.test(heading)
      && !APPLICATION_GENERIC_HEADING_RE.test(heading));
  const warningOnlyInSecondaryAccessibilityHeading = text.split(/\r?\n/u).some((line) => {
    const match = line.match(/^\s*-\s+heading\s+["'](.+?)["']\s+\[level=(\d+)/iu);
    return Boolean(match && Number(match[2]) > 1 && APPLICATION_NOT_SPECIFIC_WARNING_RE.test(match[1]));
  });
  const headings = [snapshot?.pageHeading, snapshot?.heading, snapshot?.h1,
    ...(Array.isArray(snapshot?.pageHeadings) ? snapshot.pageHeadings : []), ...text.split(/\r?\n/u)
    .map((line) => line.match(/^\s*-\s+heading\s+["'](.+?)["']\s+\[level=1\](?:\s|$)/iu)?.[1] || '')]
    .map((value) => String(value || '').replace(/\s+/gu, ' ').trim());
  if (APPLICATION_DESTINATION_TITLE_RE.test(title)
    || APPLICATION_NOT_SPECIFIC_WARNING_RE.test(title)
    || (APPLICATION_NOT_SPECIFIC_WARNING_RE.test(text)
      && !hasJobSpecificHeading
      && !warningOnlyInSecondaryAccessibilityHeading)
    || headings.some((heading) => APPLICATION_DESTINATION_TITLE_RE.test(heading))
    || headings.some((heading) => APPLICATION_NOT_SPECIFIC_WARNING_RE.test(heading))
    || APPLICATION_DIVERSION_URL_RE.test(String(snapshot?.url || ''))) {
    return 'talent_pool_or_job_alert';
  }
  return '';
}

/** A diversion cue for the navigation agent; it is never a submission stop by itself. */
export function applicationDiversionHint(snapshot = {}, { designatedUrls = [], spontaneous = false } = {}) {
  if (spontaneous) return jobAlertOnlyHint(snapshot, { controls: true });
  if (designatedUrls.length && isDesignatedGenericApplicationForm(snapshot, designatedUrls)) return '';
  const destinationHint = applicationDestinationDiversionHint(snapshot);
  if (destinationHint) return destinationHint;
  const title = String(snapshot?.title || '').replace(/\s+/gu, ' ').trim();
  const headings = [snapshot?.pageHeading, snapshot?.heading, snapshot?.h1,
    ...(Array.isArray(snapshot?.pageHeadings) ? snapshot.pageHeadings : [])]
    .map((value) => String(value || '').replace(/\s+/gu, ' ').trim());
  if (APPLICATION_DIVERSION_TITLE_RE.test(title)
    || headings.some((heading) => APPLICATION_DIVERSION_TITLE_RE.test(heading))) return 'talent_pool_or_job_alert';
  const controls = [...(snapshot?.buttons || []), ...(snapshot?.links || [])]
    .filter(item => !item?.formId && item?.chrome !== true)
    .map(item => `${item?.text || ''} ${item?.label || ''} ${item?.ariaLabel || ''} ${item?.title || ''}`
      .replace(/\s+/gu, ' ').trim());
  if (controls.some(label => APPLICATION_DIVERSION_CONTROL_RE.test(label))) return 'talent_pool_or_job_alert';
  return APPLICATION_DIVERSION_WARNING_RE.test(String(snapshot?.text || '')) ? 'talent_pool_or_job_alert' : '';
}

/** The directory containing a route, treating a canonical trailing slash as decoration. */
export function routeDirectory(pathname) {
  const path = String(pathname || '').replace(/\/+$/, '') || '/';
  const slash = path.lastIndexOf('/');
  return slash >= 0 ? path.slice(0, slash + 1) : '/';
}

function incompleteApplication(text) {
  // ATS labels such as "Resume / CV" name a document role. Treating that
  // noun as the verb "resume" can join it to a nearby "Submit application"
  // button and freeze an otherwise complete form.
  // An unrelated sentence about an application and a later CTA must not be
  // combined into an incomplete-state cue (for example, a profile link that
  // says it can be used "to complete your profile").
  const segments = String(text || '').replace(DOCUMENT_ROLE_LABEL_RE, 'CV document')
    // Require whitespace after sentence punctuation so periods inside URLs
    // remain part of the same segment.
    .split(/(?<=[.!?;])\s+/u).map((segment) => segment.trim()).filter(Boolean);
  let applicationContext = false;
  for (const segment of segments) {
    if (INCOMPLETE_APPLICATION_RE.test(segment)) return true;
    if (APPLICATION_REFERENCE_RE.test(segment)) {
      applicationContext = true;
      continue;
    }
    if (applicationContext && APPLICATION_ANAPHORIC_INCOMPLETE_RE.test(segment)) return true;
    // Carry application context through only an explicit saved/review-ready
    // state. An unrelated task such as "It takes two minutes to complete your
    // profile" ends the chain and cannot borrow the earlier application noun.
    applicationContext = applicationContext && APPLICATION_ANAPHORIC_BRIDGE_RE.test(segment);
  }
  return false;
}

function parsed(value) {
  try { return new URL(value); } catch { return null; }
}

function isLoopbackHostname(hostname) {
  const host = String(hostname || '').toLowerCase();
  if (host === 'localhost' || host.endsWith('.localhost') || host === '[::1]' || host === '::1') return true;
  const octets = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host)?.slice(1).map(Number);
  return Boolean(octets && octets[0] === 127 && octets.every(octet => Number.isInteger(octet) && octet >= 0 && octet <= 255));
}

function trustedPortalTransport(url) {
  return url.protocol === 'https:' || (url.protocol === 'http:' && isLoopbackHostname(url.hostname));
}

/** Only explicit posting keys bind a route. Account IDs/application IDs are not job IDs. */
const PORTAL_JOB_KEY_PARAM_RE = /^(?:jobid|job_id|tempjobid|temp_job_id|requisitionid|requisition_id|postingid)$/i;
export function portalJobKey(value, protocol = null) {
  const url = parsed(value);
  if (!url) return null;
  const entries = [...url.searchParams.entries()].filter(([key]) => PORTAL_JOB_KEY_PARAM_RE.test(key));
  if (entries.length > 1 || (entries.length === 1 && !/^[a-z0-9_-]{1,100}$/i.test(entries[0][1]))) return null;
  const quotedPathKey = avaturePostingJobKey(value, protocol);
  if (quotedPathKey && entries.length === 1 && entries[0][1] !== quotedPathKey) return null;
  return entries[0]?.[1] || quotedPathKey || null;
}

function invalidPostingKey(value, protocol = null) {
  const url = parsed(value);
  return url && [...url.searchParams.keys()].some(key => PORTAL_JOB_KEY_PARAM_RE.test(key))
    && !portalJobKey(value, protocol);
}

/** Shared route evidence for bounded SPA mount waits and stage classification. */
export function isApplicationRouteBound(url, applyUrl, sourceProtocol = null, workdayApplicationEntryProven = false) {
  if (invalidPostingKey(url) || invalidPostingKey(applyUrl, sourceProtocol)) return false;
  if (fachkraftApplicationUrl(applyUrl)) return sameFachkraftApplicationRoute(url, applyUrl);
  if (concorsiTiAddress(url)?.kind === 'application' || concorsiTiAddress(applyUrl)) {
    return concorsiTiRouteMatchesSelected(url, applyUrl);
  }
  if (!isWorkdayTenantUrl(applyUrl)) return true;
  if (isWorkdayTenantAccountRoute(url, applyUrl)) return workdayApplicationEntryProven === true;
  return isWorkdayJobRouteBound(url, applyUrl);
}

function boundRoute(value, applyUrl, sourceProtocol = null) {
  const url = parsed(value);
  const expected = parsed(applyUrl);
  const key = portalJobKey(applyUrl, sourceProtocol);
  const namespace = avaturePortalDirectory(applyUrl, sourceProtocol);
  return Boolean(url && expected && url.protocol === 'https:' && url.origin === expected.origin
    && (!namespace || routeDirectory(url.pathname) === namespace) && key && portalJobKey(value) === key);
}

function reviewNavigationRoute(value, applyUrl, sourceProtocol) {
  if (!boundRoute(value, applyUrl, sourceProtocol)) return false;
  const target = parsed(value);
  const source = parsed(applyUrl);
  if (target.username || target.password || source.username || source.password) return false;
  // An attested namespace stays exact through boundRoute. Without protocol,
  // keep direct source-directory routes and the existing root application/
  // owned-link case; do not infer another tenant's child namespace.
  const directory = avaturePortalDirectory(applyUrl, sourceProtocol)
    || routeDirectory(source.pathname);
  const route = target.pathname.slice(directory.length);
  return target.pathname.startsWith(directory) && (directory === '/' || !/^application\//i.test(route))
    && REVIEW_PATH_RE.test(route);
}

function normalized(value) {
  return String(value || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

function titleBound(text, title) {
  const expected = normalized(title);
  return expected.split(' ').filter(word => word.length > 2).length >= 2
    && ` ${normalized(text)} `.includes(` ${expected} `);
}

function receiptTitleBound(text, title) {
  const match = CONFIRM_RE.exec(text);
  if (!match) return false;
  // Titles elsewhere in navigation, recommendations or footers cannot bind
  // a receipt. It must name this role in the receipt's own sentence.
  const before = text.slice(0, match.index).split(/[.!?\n]/).at(-1);
  const after = text.slice(match.index).split(/[.!?\n]/)[0];
  return titleBound(`${before} ${after}`, title);
}

/**
 * A Gravity Forms confirmation is evidence only when the guarded final click
 * belonged to that numbered form, the form has disappeared, and its native
 * confirmation container carries receipt copy. Validation always wins.
 */
export function gravityFormsSubmissionOutcome(snapshot, { finalSubmission } = {}) {
  const gravityForms = snapshot?.gravityForms;
  if (finalSubmission?.clicked !== true) return null;
  const expectedForm = gravityFormIdentity(finalSubmission.formId);
  if (!expectedForm || !sameGravityForm(finalSubmission.formId, finalSubmission.nativeFormId)) return null;
  if (gravityForms?.validationError === true
    && (gravityForms?.validationFormIds || []).some((formId) => sameGravityForm(formId, finalSubmission.formId))) return 'validation';
  if ((gravityForms?.formIds || []).some((formId) => sameGravityForm(formId, finalSubmission.formId))) return null;
  const receipt = (gravityForms?.confirmations || []).find((item) => item?.visible === true
    && sameGravityForm(item?.formId, finalSubmission.formId)
    && GRAVITY_FORMS_RECEIPT_RE.test(String(item?.text || '')));
  return receipt ? 'confirmed' : null;
}

/** Receipt copy must explicitly describe an application received for this posting. */
export function applicationReceipt(snapshot, { url = snapshot?.url, applyUrl, submissionUrl, sourceProtocol = null, postingEntry = false, job = {}, finalSubmission } = {}) {
  const text = String(snapshot?.text || '');
  if (!snapshot || invalidPostingKey(url) || invalidPostingKey(submissionUrl || applyUrl, sourceProtocol)) return false;
  const gravityFormsOutcome = gravityFormsSubmissionOutcome(snapshot, { finalSubmission });
  const hasGravityFormsNativeSignal = snapshot.gravityForms?.validationError === true
    || (snapshot.gravityForms?.confirmations || []).length > 0;
  if (gravityFormsOutcome === 'validation' || (hasGravityFormsNativeSignal && gravityFormsOutcome !== 'confirmed')
    || NOT_SUBMITTED_APPLICATION_RE.test(text) || REFUSED_RE.test(text)) return false;
  if (gravityFormsOutcome === 'confirmed') {
    const actual = parsed(url);
    const source = parsed(submissionUrl || applyUrl);
    const actualJobKey = portalJobKey(url, sourceProtocol);
    const expectedJobKey = portalJobKey(submissionUrl || applyUrl, sourceProtocol);
    const samePostingKey = actualJobKey === expectedJobKey;
    return Boolean(actual && source && trustedPortalTransport(actual) && trustedPortalTransport(source)
      && actual.origin === source.origin && actual.pathname === source.pathname
      && samePostingKey
      && !actual.username && !actual.password && !actual.hash && !source.username && !source.password && !source.hash);
  }
  if (!(CONFIRM_RE.test(text) || providerReceiptCopy(url, text))
    || PROFILE_CONTINUATION_RE.test(text) || incompleteApplication(text)
    || REVIEW_INSTRUCTIONS_RE.test(snapshot.text || '') || BEFORE_SEND_RE.test(snapshot.text || '')) return false;
  if ((snapshot.buttons || []).some(button => !button.chrome && SUBMIT_RE.test(button.text || ''))) return false;
  const actual = parsed(url);
  const source = parsed(submissionUrl || applyUrl);
  if (workdaySubmissionReceipt(snapshot, { actual, source, job, finalSubmission })) return true;
  const actualJobKey = portalJobKey(url);
  const expectedJobKey = portalJobKey(submissionUrl || applyUrl, sourceProtocol);
  // A receipt naming a different posting never borrows the title from generic page chrome.
  if (actualJobKey && expectedJobKey && actualJobKey !== expectedJobKey) return false;
  // Production receipts require HTTPS. The only HTTP exception is the local
  // fake portal used by deterministic browser tests; public HTTP ATS hosts
  // remain unknown even when their page says thank you.
  if (!actual || !source || !trustedPortalTransport(actual) || !trustedPortalTransport(source) || actual.origin !== source.origin) return false;
  const namespace = avaturePortalDirectory(submissionUrl || applyUrl, sourceProtocol);
  if (namespace && routeDirectory(actual.pathname) !== namespace) return false;
  // The eight common ATSs carry their posting in the address in a way portalJobKey does not read (ats-form-rules.mjs).
  // Only with the provider's own strict statement (the shared CONFIRM_RE also reads «once your application has been
  // submitted» anywhere in a sentence) and with no form, error or invalid field left on the page.
  const providerBound = providerSamePosting(url, submissionUrl || applyUrl) && providerReceiptCopy(url, text) !== ''
    && !(snapshot.errors || []).length && !(snapshot.fields || []).some(field => field.invalid === true
      || (!field.disabled && !field.chrome && !['hidden', 'submit', 'button', 'reset', 'image'].includes(String(field.inputType || '').toLowerCase())));
  const samePostingKey = Boolean(actualJobKey && expectedJobKey && actualJobKey === expectedJobKey) || providerBound;
  // A handoff records the final form URL as an explicit binding even when the
  // ATS keeps its posting identity only in server-side session state. Without
  // that observed route, a repeated title on an arbitrary same-origin page is
  // not evidence that this application was received.
  const observedSubmissionRoute = Boolean(submissionUrl && source && source.origin === actual.origin
    && !source.username && !source.password && !source.hash);
  return samePostingKey || (observedSubmissionRoute && RECEIPT_PATH_RE.test(actual.pathname)
    && receiptTitleBound(snapshot.text, job.title))
    // SuccessFactors can redirect a verified posting/apply pair to the
    // employer root. The exact same-requisition pair is the binding here;
    // never enable this for an unverified employer landing page.
    || (postingEntry && actual.origin === source.origin && actual.pathname === '/'
      && !source.username && !source.password && !source.hash)
    || (observedSubmissionRoute && successFactorsReceipt(snapshot, { actual, source }));
}

/**
 * A direct GET link to this posting's review can be followed without arming
 * the send guard. Ambiguous Apply controls on an empty account/summary page
 * stay unknown. A review instruction explicitly announcing the final commit
 * makes its Apply control the real guarded action.
 * @param {any} snapshot
 * @param {{
 *   url?: string, applyUrl?: string, submissionUrl?: string, postingUrl?: string,
 *   sourceProtocol?: any, postingEntry?: boolean, applicationEntryUrl?: string,
 *   applicationEntryProven?: boolean, workdayApplicationEntryProven?: boolean,
 *   workdayStepContinuity?: any, finalSubmitGuardProven?: boolean,
 *   brassRingApplicationEntryProven?: boolean, job?: any
 * }} [options]
 */
export function applicationStage(snapshot, {
  url = snapshot?.url,
  applyUrl,
  submissionUrl = undefined,
  postingUrl = '',
  sourceProtocol = null,
  postingEntry = false,
  applicationEntryUrl = '',
  applicationEntryProven = false,
  finalSubmitGuardProven = false,
  workdayApplicationEntryProven = false,
  workdayStepContinuity = null,
  brassRingApplicationEntryProven = false,
  job = {},
} = {}) {
  if (!isApplicationRouteBound(url, applyUrl, sourceProtocol, workdayApplicationEntryProven)) {
    return workdayStepContinuity
      ? { kind: 'unknown_apply', prefinal: true, workdayStepContinuityFailed: true }
      : { kind: 'posting_mismatch' };
  }
  const workdayRouteExpected = isWorkdayTenantUrl(applyUrl);
  const workdayRouteBound = workdayRouteExpected && (
    isWorkdayTenantAccountRoute(url, applyUrl)
      ? workdayApplicationEntryProven === true
      : isWorkdayJobRouteBound(url, applyUrl)
  );
  const brassRingRouteExpected = sameBrassRingPostingAddress(applyUrl, applyUrl);
  const brassRingRouteBound = brassRingRouteExpected && sameBrassRingPostingAddress(url, applyUrl);
  const postingBinding = resolvePostingBinding({
    currentUrl: url,
    postingUrl,
    routeKind: workdayRouteExpected ? 'workday' : brassRingRouteExpected ? 'brassring' : '',
    routeExpected: workdayRouteExpected || brassRingRouteExpected,
    routeBound: workdayRouteBound || brassRingRouteBound,
    selectedPostingRoute: Boolean(postingUrl && samePostingRouteAddress(url, postingUrl)),
    applicationEntryUrl,
    applicationEntryProven,
    postingEntryProven: postingEntry === true,
  });
  if (postingBinding.status === POSTING_BINDING_STATUS.MISMATCH) {
    return workdayStepContinuity
      ? { kind: 'unknown_apply', prefinal: true, workdayStepContinuityFailed: true }
      : { kind: 'posting_mismatch' };
  }
  const text = String(snapshot?.text || '').replace(/\s+/g, ' ');
  if (workdayRouteExpected) {
    if (isWorkdayTenantAccountRoute(url, applyUrl)) {
      return workdayStepContinuity
        ? { kind: 'unknown_apply', prefinal: true, workdayStepContinuityFailed: true }
        : { kind: 'account' };
    }
    if (!workdayRouteBound) return { kind: 'posting_mismatch' };
  }
  const buttons = (snapshot?.buttons || []).filter(button => !button.chrome && !button.disabled);
  const brassRingPrivacyGate = brassRingPrivacyGateControl(snapshot, {
    applyUrl,
    applicationEntryProven: brassRingApplicationEntryProven,
  });
  // BrassRing's privacy copy contains a thank-you sentence. Prove this exact
  // intermediate gate before the generic receipt/confirmation classifiers can
  // interpret that sentence as a completed application.
  if (brassRingPrivacyGate) return { kind: 'application_start', control: brassRingPrivacyGate };
  if (applicationReceipt(snapshot, { url, applyUrl, submissionUrl, sourceProtocol, postingEntry, job })) return { kind: 'receipt' };
  const mismatchedJob = parsed(url)?.origin === parsed(applyUrl)?.origin
    && portalJobKey(url) && portalJobKey(applyUrl, sourceProtocol) && portalJobKey(url) !== portalJobKey(applyUrl, sourceProtocol);
  if (mismatchedJob) return { kind: 'posting_mismatch' };
  // A thank-you page with an unbound route is still an observed application
  // surface, but it cannot be treated as a normal form or a receipt.
  if (CONFIRM_RE.test(text) && titleBound(text, job.title)) {
    return { kind: 'unknown_apply', prefinal: incompleteApplication(text) };
  }
  const quotedSource = avaturePostingJobKey(applyUrl, sourceProtocol);
  if (quotedSource && !sameAvaturePortal(sourceProtocol, snapshot?.protocol, url)
    && buttons.some(button => GENERIC_APPLY_RE.test(button.text || ''))) return { kind: 'unknown_apply', prefinal: true };
  const workdayForm = workdayApplicationFormSurface(snapshot, {
    url,
    applyUrl,
    postingUrl,
    sourceProtocol,
    workdayStepContinuity,
    applicationEntryProven,
    finalSubmitGuardProven,
  });
  if (workdayForm?.ambiguousStepControl) {
    return { kind: 'unknown_apply', prefinal: true, workdayAmbiguousStepControl: true };
  }
  if (workdayStepContinuity) {
    if (workdayForm?.continuation) {
      return { kind: 'form', workdayStepContinuation: true, control: workdayForm.control };
    }
    if (workdayForm?.finalSubmission) {
      return { kind: 'form', workdayStepFinalSubmission: true, control: workdayForm.control };
    }
    if (workdayForm?.finalReviewSubmission) {
      return { kind: 'final_review', workdayStepFinalReviewSubmission: true, control: workdayForm.control };
    }
    return { kind: 'unknown_apply', prefinal: true, workdayStepContinuityFailed: true };
  }
  const finalReview = Object.values(finalReviewStageChecks(snapshot, { url, applyUrl, sourceProtocol })).every(Boolean);
  if (finalReview) return { kind: 'final_review' };
  if (workdayForm?.singleSubmitCandidate) {
    return { kind: 'unknown_apply', prefinal: true, workdaySingleSubmitCandidate: true };
  }
  const pending = NOT_SUBMITTED_APPLICATION_RE.test(text) || PROFILE_CONTINUATION_RE.test(text)
    || incompleteApplication(text) || BEFORE_SEND_RE.test(text);
  const applicationStart = workdayApplicationStartControl(snapshot, { url, applyUrl })
    || brassRingApplicationStartControl(snapshot, brassRingApplicationEntryProven)
    || brassRingPrivacyGate;
  if (!pending && applicationStart) return { kind: 'application_start', control: applicationStart };
  // Workday can keep generic "continue your application" copy on a mounted
  // form. The bounded route + identity/contact fields + step control are
  // stronger evidence than that generic incomplete-state wording.
  if (workdayForm?.initial) return { kind: 'form' };
  const links = buttons.filter(button => GENERIC_APPLY_RE.test(button.text || '') && button.href
    && boundRoute(url, applyUrl, sourceProtocol) && reviewNavigationRoute(button.href, applyUrl, sourceProtocol)
    && !parsed(button.href)?.hash
    && [...parsed(button.href).searchParams.keys()].every(key => PORTAL_JOB_KEY_PARAM_RE.test(key))
    && button.href !== url);
  if (pending && links.length === 1 && !(snapshot?.fields || []).some(field => !field.disabled && !['hidden', 'submit', 'button'].includes(field.inputType))) return { kind: 'review_navigation', control: links[0], destination: links[0].href };
  if (pending) return { kind: 'unknown_apply', prefinal: true };
  // A form's Apply can be a final send. A bare Apply on a profile/summary is
  // insufficient, even if an agent or a learned button calls it a submission.
  const openers = new Set(inPageApplicationOpeners(snapshot, url));
  const apply = buttons.filter(button => !openers.has(button) && GENERIC_APPLY_RE.test(button.text || ''));
  const applicationFields = apply.length === 1
    ? (snapshot?.fields || []).filter(field => field.formId === apply[0].formId && (field.frame || 0) === (apply[0].frame || 0))
    : [];
  const hasApplicationIdentity = applicationFields.some(isApplicantIdentity);
  const hasCv = snapshot?.uploadedCv === true
    || applicationFields.some(field => field.kind === 'file' || field.inputType === 'file');
  const hasApplicationQuestion = applicationFields.some(field =>
    APPLICATION_QUESTION_RE.test([field.label, field.name].filter(Boolean).join(' ')));
  // SuccessFactors can render the candidate profile, job questions and final
  // Apply action in separate forms. Accept that layout only when the profile
  // field is in an explicit applicant section, and both the application
  // question and Apply control share the same explicit job-question section.
  // A title plus unrelated same-frame forms (for example sign-in and
  // newsletter forms) is not an application group.
  const sameFrameFields = apply.length === 1
    ? (snapshot?.fields || []).filter(field => (field.frame || 0) === (apply[0].frame || 0))
    : [];
  const profileIdentity = sameFrameFields.some(field => isApplicantIdentity(field)
    && Boolean(apply[0]?.applicationScopeId)
    && field.applicationScopeId === apply[0].applicationScopeId
    && Boolean(field.sectionGroupId)
    && APPLICANT_PROFILE_SECTION_RE.test(field.sectionGroup || ''));
  const applySection = String(apply[0]?.sectionGroup || '').replace(/\s+/g, ' ').trim().toLowerCase();
  const associatedJobQuestion = sameFrameFields.some(field => {
    const section = String(field.sectionGroup || '').replace(/\s+/g, ' ').trim().toLowerCase();
    return Boolean(apply[0]?.sectionGroupId)
      && Boolean(apply[0]?.applicationScopeId)
      && field.applicationScopeId === apply[0].applicationScopeId
      && field.sectionGroupId === apply[0].sectionGroupId
      && section && section === applySection
      && JOB_QUESTIONS_SECTION_RE.test(field.sectionGroup || '')
      && APPLICATION_QUESTION_RE.test([field.label, field.name].filter(Boolean).join(' '));
  });
  const splitFormApplication = apply.length === 1 && !apply[0].href
    && Boolean(apply[0].formId)
    && titleBound(text, job.title)
    && profileIdentity
    && associatedJobQuestion;
  // Some ATSes keep every candidate field hidden until their explicit
  // "expand all" control is pressed. The native extractor therefore exposes
  // the final Apply button but no fields yet. Treat that bounded surface as a
  // form so the runner can open its sections; a bare Apply without the
  // explicit section control remains unknown.
  const closedSectionApplication = apply.length === 1 && !apply[0].href
    && Boolean(apply[0].formId)
    && (titleBound(text, job.title) || Boolean(apply[0].applicationScopeId))
    && buttons.some(button => EXPAND_ALL_RE.test(String(button.text || button.label || '')))
    && buttons.some(button => SUBMIT_RE.test(String(button.text || button.label || '')));
  const applicationForm = (apply.length === 1 && !apply[0].href && Boolean(apply[0].formId)
    && hasApplicationIdentity && (hasCv || hasApplicationQuestion))
    || splitFormApplication || closedSectionApplication;
  if (apply.length && (!applicationForm || pending)) return { kind: 'unknown_apply', prefinal: pending };
  const hasVisibleStageContent = buttons.length > 0
    || (snapshot?.fields || []).some(field => !field?.disabled && !field?.chrome
      && !['hidden', 'submit', 'button', 'reset', 'image'].includes(String(field?.inputType || '').toLowerCase()));
  if (!hasVisibleStageContent && snapshot?.workdayApplicationSurface !== true) {
    return { kind: 'unknown_apply' };
  }
  return { kind: 'form' };
}
