/**
 * Why an assisted-application order is stuck, in words the owner panel can group by.
 *
 * One table, cause code -> label and the direct action the panel already offers. The codes are the ones the flow,
 * the portal stops (lib/portalStopCodes.js), the runner's submit errors and the reconcilers write into `flow.heldBy`;
 * tests/assisted-application-hold-causes.test.ts reads those writers and fails when a code has no entry here.
 * A code nobody labelled still shows: «Causa non riconosciuta: <codice>», never an empty cell.
 *
 * Pure: the panel (components/pages/AssistedApplicationSendOverview.tsx) and the server's send statistics
 * (assistedApplicationSendStats.js) share it.
 */

import { draftRetryDueAt } from './assistedApplicationDraftRetryPolicy.js';
import { portalRetryDueAt } from './assistedApplicationPortalRetryPolicy.js';

const RETRY = '«Riprova l’invio automatico»';
const EXTENSION = '«Compila con l’estensione»';
const FIX_ROBOT = `Prova ${EXTENSION}: se si ferma sullo stesso punto serve una correzione del robot, poi ${RETRY}`;
const CHECK_RECEIVED = 'Controlla se il datore l’ha ricevuta (alias o portale): se sì «Segna come inviata», altrimenti completala con l’estensione';
const ACCOUNT = `Crea o verifica tu l’account sul portale e completa l’invio; oppure serve una correzione del robot, poi ${RETRY}`;
const WAIT_AUTO = `Di solito riparte da solo con il tentativo programmato; se resta fermo ${RETRY}`;
const CONTACT = 'Scrivi al candidato, poi «Rigenera» o completa tu';
const RESUME = '«Riprendi automazione» o completa tu';

// code -> [label, action]. Codes are bare: `portal:` and `transport:` are stripped before the lookup.
const CAUSES = Object.freeze({
  // The owner's own moves and the flow's states.
  owner: ['Presa in carico da te', '«Rigenera», «Riprendi automazione» oppure completala tu'],
  owner_handoff: ['Affidata al candidato', 'Aspetta che il candidato confermi l’invio; puoi sempre completarla tu'],
  retry_or_complete: ['Invio non riuscito', `${RETRY}, oppure completala tu`],
  flow_failed: ['Flusso interrotto', RESUME],
  blocked_by_owner: ['Bloccata da te', '«Riprendi lavorazione», oppure «Avvia rimborso»'],
  not_started: ['Da avviare', '«Avvia automazione»'],
  waiting_cv: ['Aspetta il CV del candidato', 'Il promemoria parte da solo dopo 48 ore; dopo 5 giorni scrivigli o avvia il rimborso'],
  archived_waiting_cv: ['Archiviata: CV mancante da oltre 30 giorni', 'Rientra in coda quando il CV arriva, altrimenti «Avvia rimborso»'],
  archived_waiting_candidate: ['Archiviata: candidato senza risposta da oltre 30 giorni', 'Rientra da sola se risponde; altrimenti «Riprendi automazione» o chiudi l’ordine'],
  owner_review: ['Bozza da rivedere', 'Approvala, correggila o fermala: se non fai nulla passa al candidato'],
  candidate_answers: ['Aspetta risposte del candidato', 'Riceve i promemoria da solo; dopo 5 giorni arriva un avviso a te'],
  candidate_documents: ['Aspetta documenti del candidato', 'Riceve i promemoria da solo; dopo 5 giorni arriva un avviso a te'],
  candidate_approval: ['Il candidato rivede la bozza', 'Nessuna: se non risponde parte da sola alla scadenza'],
  candidate_portal: ['Il portale ha chiesto un dato al candidato', 'Appena risponde l’invio riparte da solo'],
  candidate_handoff: ['Affidata al candidato', 'Aspetta la sua conferma; puoi sempre completarla tu'],
  // The draft and its checks.
  draft_failed: ['Bozza non riuscita', '«Rigenera»'],
  runner_timeout: ['Il robot non ha risposto in tempo', '«Rigenera»'],
  max_rounds: ['Bozza rifiutata tre volte', CONTACT],
  fact_check: ['Fatti non verificati nella bozza', 'Conferma gli avvisi nella bozza o correggila'],
  fact_check_not_acknowledged: ['Fatti da verificare prima dell’invio', 'Nessuna: l’automazione riscrive i passaggi e ripropone la bozza'],
  fact_repair_failed: ['Correzione automatica non riuscita', 'Serve una verifica tecnica, senza confermare fatti non supportati'],
  no_posting: ['Annuncio non trovato', 'Controlla l’annuncio e conferma l’avviso'],
  channel_unknown: ['Canale di candidatura sconosciuto', 'Controlla l’annuncio e conferma l’avviso'],
  legitimacy: ['Annuncio sospetto', 'Guarda l’annuncio e conferma l’avviso'],
  postal_submission_missing: ['Candidatura cartacea da impostare', 'Imposta la candidatura cartacea e i documenti richiesti'],
  postal_application: ['Candidatura cartacea', 'Il candidato spedisce la busta dalla sua pagina'],
  postal_packet_not_ready: ['Plico cartaceo non pronto', 'Completa i documenti del plico'],
  unpredicted_ats_field: ['Domanda imprevista nel portale', `Leggi i campi mancanti e rispondi tu con ${EXTENSION}`],
  draft_missing_for_round: ['Bozza del giro mancante', '«Rigenera»'],
  answer_source_changed: ['Fonte di una risposta cambiata', 'Rivedi le risposte, poi «Rigenera» o riprova'],
  candidate_withdrawn: ['Candidato ritirato', 'Controlla l’ordine: l’invio non parte'],
  cv_unavailable: ['CV non scaricabile', 'Apri il CV dalla scheda; se manca chiedilo al candidato, poi «Riprendi automazione»'],
  cv_unreadable: ['CV salvato ma non leggibile', 'Il candidato ha ricevuto la richiesta di un’altra versione: quando la carica riparte da sola. Il file originale resta nella scheda'],
  attachments_too_large: ['Allegati troppo pesanti per l’e-mail', 'Non è partito nulla: riduci o unisci i documenti dalla scheda, oppure completala tu'],
  document_not_accepted: ['Il portale non accetta un documento', 'Non è partito nulla: il file è nella scheda, convertilo o completala tu'],
  requirement_context_changed: ['Requisiti dell’annuncio cambiati', '«Rigenera»'],
  charge_failed: ['Addebito rifiutato', 'Il candidato può pagare dalla pagina dell’ordine. Controlla scadenza e solleciti nella scheda.'],
  charge_held: ['Addebito da decidere', 'Apri l’ordine e decidi tu come chiudere l’addebito: l’invio è già partito'],
  charge_unknown: ['Esito dell’addebito incerto', 'Controlla sul provider di pagamento se l’addebito è andato a buon fine prima di fare altro'],
  // Sends of unknown outcome: checked before anything is sent again.
  portal_ambiguous: ['Invio al portale con esito incerto', CHECK_RECEIVED],
  portal_workday_final_submit_ambiguous: ['Invio finale su Workday con esito incerto', CHECK_RECEIVED],
  portal_antibot_ambiguous: ['Invio incerto: antibot del portale', CHECK_RECEIVED],
  email_ambiguous: ['E-mail con esito incerto', CHECK_RECEIVED],
  submission_receipt_invalid: ['Ricevuta d’invio non valida', CHECK_RECEIVED],
  submission_receipt_missing: ['Ricevuta d’invio mancante', CHECK_RECEIVED],
  whatsapp_handoff_ambiguous: ['Passaggio a WhatsApp con esito incerto', CHECK_RECEIVED],
  portal_control_click_unresolved: ['Clic su un controllo senza esito certo', CHECK_RECEIVED],
  account_application_already_applied: ['Candidatura già presente sul portale', CHECK_RECEIVED],
  account_application_history_uncertain: ['Storico candidature del portale incerto', CHECK_RECEIVED],
  // What the extension completes: the form is fine, only a human may press send.
  captcha: ['CAPTCHA sul portale', `${EXTENSION}: il modulo è a posto, premi tu l’invio`],
  captcha_provider_unavailable: ['Servizio CAPTCHA non disponibile', `${EXTENSION}: il modulo è a posto, premi tu l’invio`],
  rejected: ['Invio rifiutato dal portale', `${EXTENSION}, poi premi tu l’invio`],
  portal_refused: ['Invio rifiutato dal portale', `${EXTENSION}, poi premi tu l’invio`],
  portal_validation: ['Il portale ha rifiutato i dati', FIX_ROBOT],
  form_changed_before_click: ['Modulo cambiato prima dell’invio', RETRY],
  // Accounts on the portal.
  account: ['Account sul portale', ACCOUNT],
  account_create_unanswered: ['Creazione account senza risposta', ACCOUNT],
  account_recovery_rejected: ['Recupero account rifiutato dal portale', ACCOUNT],
  account_verification: ['Verifica dell’account richiesta', ACCOUNT],
  registration_incomplete: ['Registrazione sul portale non completata', ACCOUNT],
  sign_in_incomplete: ['Accesso al portale non completato', ACCOUNT],
  // The portal's own pages.
  posting_mismatch: ['Modulo non riconosciuto come quello dell’annuncio', `Se è il modulo giusto ${RETRY}`],
  posting_unbound: ['Modulo non legato all’annuncio', FIX_ROBOT],
  portal_final_form_unbound: ['Modulo finale non legato all’annuncio', FIX_ROBOT],
  whatsapp: ['Solo via WhatsApp', `Con un link PastaHR (https) ${RETRY} chiude l’ordine mandando il link; altrimenti «Affida al candidato»`],
  portal_needs_candidate: ['Pagina del portale non completata dal robot', FIX_ROBOT],
  application_stage_unknown: ['Pagina del portale non riconosciuta', FIX_ROBOT],
  next_disabled: ['Pulsante «Avanti» del portale disattivato', FIX_ROBOT],
  refused: ['Il modulo ha rifiutato un valore', FIX_ROBOT],
  no_form_controls: ['Pagina senza campi standard', FIX_ROBOT],
  unclear_fields: ['Campi del portale senza etichetta leggibile', FIX_ROBOT],
  cookie_preferences_unresolved: ['Banner dei cookie non chiuso', FIX_ROBOT],
  required_fields_unfilled: ['Campi obbligatori del portale non compilati', FIX_ROBOT],
  portal_required_fields_unfilled: ['Campi obbligatori del portale non compilati', FIX_ROBOT],
  privacy_not_accepted: ['Privacy del portale non accettata', FIX_ROBOT],
  question_label_unreadable: ['Domanda del portale illeggibile', FIX_ROBOT],
  portal_choice_not_registered: ['Scelta non registrata dal portale', FIX_ROBOT],
  portal_field_value_mismatch: ['Valore mostrato dal portale diverso da quello compilato', FIX_ROBOT],
  profile_section_row_incomplete: ['Riga del profilo sul portale incompleta', FIX_ROBOT],
  apply_url_is_document: ["L'indirizzo di candidatura è un file da scaricare (PDF, Word o simile), non un modulo: verificare nel bando come candidarsi", 'Apri il bando e segui le istruzioni per la candidatura'],
  portal_reader_failed: ['Lettura del portale non riuscita', FIX_ROBOT],
  portal_workday_widget_unresolved: ['Campo di Workday non risolto prima di proseguire', FIX_ROBOT],
  upload_failed: ['Caricamento di un file sul portale non riuscito', FIX_ROBOT],
  cv_upload_failed: ['Caricamento del CV sul portale non riuscito', FIX_ROBOT],
  upload_not_confirmed: ['Caricamento non confermato dal portale', FIX_ROBOT],
  previous_file_not_removable: ['File precedente non rimovibile sul portale', FIX_ROBOT],
  previous_file_removal_failed: ['Rimozione del file precedente non riuscita', FIX_ROBOT],
  previous_file_removal_unconfirmed: ['Rimozione del file precedente non confermata', FIX_ROBOT],
  previous_file_replacement_unavailable: ['Sostituzione del file precedente non possibile', FIX_ROBOT],
  portal_replay_final_click_blocked: ['Clic finale bloccato in una prova di replay', 'Nessuna: era una prova, non un invio'],
  posting_closed: ['Annuncio chiuso', 'Il rimborso automatico parte solo con i Termini precedenti; per gli altri chiudi l’ordine'],
  // Where and how the runner connects: retried on their own ladder, then the owner's.
  navigation_unavailable: ['Portale non raggiungibile', WAIT_AUTO],
  question_localization_unavailable: ['Traduzione delle domande non disponibile', WAIT_AUTO],
  application_region_unsupported: ['Portale chiuso alla rete del runner', 'L’ordine parte ora dal runner svizzero: tieni acceso il suo Mac'],
  swiss_runner_offline: ['Runner svizzero non attivo', `Accendi il Mac del runner, poi ${RETRY}`],
  // Waiting for a daily send limit (assistedApplicationSendLimits.js): flow.sendWait.cause, not a hold; nobody is told.
  portal_daily_limit: ['Limite giornaliero del portale', 'Nessuna: l’invio riparte da solo all’ora indicata'],
  employer_daily_limit: ['Limite giornaliero del datore', 'Nessuna: l’invio riparte da solo all’ora indicata'],
  portal_pause: ['Pausa fra due invii sullo stesso portale', 'Nessuna: l’invio riparte da solo all’ora indicata'],
  portal_rate_limited: ['Portale in limite di richieste (HTTP 429)', WAIT_AUTO],
  account_busy: ['Un’altra candidatura dello stesso candidato usa il suo account sul portale', WAIT_AUTO],
  codex_usage_limit: ['Quota AI esaurita', WAIT_AUTO],
  codex_broker_unavailable: ['Servizio AI non raggiungibile', WAIT_AUTO],
  email_provider_unavailable: ['Provider e-mail non disponibile', WAIT_AUTO],
  email_failed: ['E-mail non partita', `${RETRY}, oppure completala tu`],
  runner_infrastructure_unavailable: ['Infrastruttura del runner non disponibile', WAIT_AUTO],
  // The send's own bookkeeping.
  sent_attempt_not_stored: ['Tentativo d’invio non registrato', RETRY],
  sent_attempt_clear_failed: ['Tentativo precedente non azzerato', CHECK_RECEIVED],
  sent_files_not_stored: ['File inviati non salvati', RETRY],
  submission_guard_missing: ['Guardia d’invio mancante', 'Serve una verifica tecnica'],
  submission_superseded: ['Invio sostituito da un altro giro', 'Controlla l’ordine: un giro più recente è in corso'],
  portal_retry_claim_unavailable: ['Nuovo tentativo bloccato da un invio in corso', CHECK_RECEIVED],
  portal_receipt_without_attempt: ['Ricevuta del portale senza tentativo registrato', CHECK_RECEIVED],
  submit_failed: ['Invio non riuscito', `${RETRY}, oppure completala tu`],
});

// A code with a free tail (`cv_unavailable:<errore>`): the part before the colon names the cause.
const TAIL_CAUSES = new Set(['cv_unavailable', 'cv_unreadable', 'attachments_too_large', 'document_not_accepted', 'requirement_context_changed']);
// `account_<anything>` is a stop on the portal's account whatever the flavour (NextStep: ACCOUNT_HOLD_RE).
const ACCOUNT_RE = /^account(_|$)/;

/** Every code the table knows, for the completeness test. */
export const HOLD_CAUSE_CODES = Object.freeze(Object.keys(CAUSES));

function safeCode(value) {
  return String(value ?? '').replace(/[^A-Za-z0-9_:.<> -]/g, '_').slice(0, 60) || 'vuoto';
}

function bareCode(held) {
  return String(held ?? '').normalize('NFC').trim().toLowerCase().replace(/\s*:\s*/g, ':').replace(/^(?:portal|transport):/, '');
}

function known(key) {
  const [label, action] = CAUSES[key];
  return { key, label, action, known: true };
}

/**
 * The cause behind one `heldBy` entry. Never empty: an unlabelled code reads «Causa non riconosciuta: <codice>»
 * and groups under its own key, so a new motive shows up in the queue instead of vanishing.
 * @returns {{key: string, label: string, action: string, known: boolean}}
 */
export function holdCause(held) {
  const code = bareCode(held);
  if (code.startsWith('question:')) return known('candidate_answers');
  if (code.startsWith('document:')) return known('candidate_documents');
  if (Object.hasOwn(CAUSES, code)) return known(code);
  const head = code.split(':')[0];
  if (TAIL_CAUSES.has(head)) return known(head);
  if (ACCOUNT_RE.test(code)) return known('account');
  const shown = safeCode(held);
  return {
    key: `unknown:${shown}`,
    label: `Causa non riconosciuta: ${shown}`,
    action: 'Apri l’ordine e leggi lo stato; se è un motivo nuovo va aggiunto alla mappa delle cause',
    known: false,
  };
}

/** A cause by its own key (the states without a hold). */
export function causeByKey(key) {
  return Object.hasOwn(CAUSES, key) ? known(key) : holdCause(key);
}

/**
 * What is wrong with the charge of a send-then-pay order, from `submissionCharge.status` (`held`, `unknown`,
 * `failed`) or the payment status `charge_failed`; null while the charge is on its way or went through
 * (`not_due`, `scheduled`, `charging`, `retry_wait`, `succeeded`) and for an order paid at checkout.
 * @returns {'failed'|'held'|'unknown'|null}
 */
export function chargeIssueOf(order, flow = null) {
  if (order?.paymentStatus === 'refunded') return null;
  const status = String(order?.submissionCharge?.status ?? '');
  if (status === 'held') return 'held';
  if (status === 'unknown') return 'unknown';
  if (status === 'failed') return 'failed';
  // A charge that is scheduled, running, waiting for its retry or done is on its way, whatever the payment status says.
  if (status) return null;
  if (order?.paymentStatus === 'charge_failed') return 'failed';
  const held = Array.isArray(flow?.heldBy) ? flow.heldBy : [];
  return held.includes('charge_failed') ? 'failed' : null;
}

// Why a charge is `held` (`submissionCharge.reason`, written by assistedApplicationSubmissionCharge.js): the owner
// reads the motive, not just «Addebito da decidere». A motive not listed keeps the generic cause.
const CHARGE_CHECK = 'Controlla l’ordine e il checkout sul provider di pagamento prima di decidere';
const CHARGE_HOLD_REASONS = Object.freeze({
  submitted_via_whatsapp: ['Addebito trattenuto: inviata via WhatsApp', 'Non abbiamo prova che sia partita: decidi tu se addebitare'],
  submitted_via_postal: ['Addebito trattenuto: spedita per posta', 'La spedisce il candidato e non abbiamo prova: decidi tu se addebitare'],
  authorization_missing: ['Addebito trattenuto: consenso all’importo mancante', 'Il consenso non è valido: non addebitare, scrivi al candidato'],
  ambiguous_submit: ['Addebito trattenuto: invio con esito incerto', 'Verifica se l’invio è avvenuto (vedi l’invio incerto) prima di addebitare'],
  receipt_needs_review: ['Addebito trattenuto: ricevuta da rivedere', 'Controlla la ricevuta d’invio, poi decidi'],
  flow_not_submitted: ['Addebito trattenuto: il flusso non risulta inviato', 'Controlla lo stato dell’automazione: l’ordine risulta inviato ma il flusso no'],
  submission_unconfirmed: ['Addebito trattenuto: invio non confermato', 'Verifica se l’invio è avvenuto prima di addebitare'],
  charge_outcome_unknown: ['Addebito trattenuto: esito incerto da oltre un giorno', 'Controlla sul provider se l’addebito è andato a buon fine; non rilanciarlo a mano senza guardare'],
  provider_unavailable: ['Addebito trattenuto: provider non raggiungibile', 'Riprova più tardi o controlla il provider di pagamento'],
  checkout_mismatch: ['Addebito trattenuto: checkout non corrispondente', CHARGE_CHECK],
  charge_amount_mismatch: ['Addebito trattenuto: importo non corrispondente', CHARGE_CHECK],
  unexpected_checkout_state: ['Addebito trattenuto: stato del checkout inatteso', CHARGE_CHECK],
  card_missing: ['Addebito trattenuto: carta non trovata', 'La carta registrata non c’è più: scrivi al candidato per un altro metodo'],
  charge_state_inconsistent: ['Addebito trattenuto: stato incoerente', CHARGE_CHECK],
  attempts_exhausted: ['Addebito trattenuto: tentativi esauriti', CHARGE_CHECK],
});

/** The specific cause of a `held` charge from its reason, or null (the caller falls back to the generic one). */
export function chargeHoldCause(order) {
  const reason = String(order?.submissionCharge?.reason ?? '').replace(/^closed_/, '');
  const entry = Object.hasOwn(CHARGE_HOLD_REASONS, reason) ? CHARGE_HOLD_REASONS[reason]
    : /^provider_rejected_\d{3}$/.test(reason) ? ['Addebito trattenuto: richiesta rifiutata dal provider', CHARGE_CHECK]
      : null;
  return entry ? { key: `charge_held:${reason}`, label: entry[0], action: entry[1], known: true } : null;
}

const TERMINAL_STATUSES = new Set(['submitted', 'refunded', 'withdrawn']);
const ROBOT_STATES = new Set(['drafting', 'regenerating', 'submitting']);
const CANDIDATE_STATES = new Set(['candidate_review', 'needs_candidate_action', 'candidate_handoff']);
// Holds the robot or the closing routine settles by itself: the owner has nothing to do (NextStep: robot, done).
const SELF_SETTLING_HOLDS = new Set(['fact_check_not_acknowledged', 'posting_closed']);

/**
 * The cause an order is stuck on, or null when it is not stuck (finished, or the robot is working or has a retry
 * scheduled). Mirrors the groups of services/assistedApplicationNextStep.ts: null where that says `done` or `robot`.
 * @param {object} order submissionStatus, hasCv, candidateStaleArchivedAt, automation.flow (the admin view's flow or a raw flow doc)
 */
export function stuckCauseFor(order) {
  const status = String(order?.submissionStatus || '');
  const flow = order?.automation?.flow ?? order?.flow ?? null;
  // A charge the owner has to look at stays in the queue even after the application left.
  const charge = chargeIssueOf(order, flow);
  if (charge && status !== 'refunded') return (charge === 'held' && chargeHoldCause(order)) || causeByKey(`charge_${charge}`);
  if (status === 'refunded' || status === 'submitted' || status === 'withdrawn') return null;
  if (flow?.state && TERMINAL_STATUSES.has(flow.state)) return null;
  if (status === 'blocked') return causeByKey('blocked_by_owner');
  const staleArchived = Boolean(order?.candidateStaleArchivedAt || flow?.candidateStaleArchivedAt);
  if (!flow?.state) {
    if (!order?.hasCv) return causeByKey(staleArchived ? 'archived_waiting_cv' : 'waiting_cv');
    return causeByKey('not_started');
  }
  const held = Array.isArray(flow.heldBy) ? flow.heldBy : [];
  if (ROBOT_STATES.has(flow.state)) return null;
  switch (flow.state) {
    case 'operator_expedited_review':
      return causeByKey('unpredicted_ats_field');
    case 'owner_review':
      if (held.includes('fact_check')) return null;
      return held.length ? holdCause(held[0]) : causeByKey('owner_review');
    case 'owner_takeover': {
      if (draftRetryDueAt(flow) || portalRetryDueAt(flow)) return null;
      if (!held.length) return causeByKey('retry_or_complete');
      if (SELF_SETTLING_HOLDS.has(bareCode(held[0]))) return null;
      return holdCause(held[0]);
    }
    case 'candidate_review':
    case 'needs_candidate_action': {
      if (staleArchived && (flow.state === 'needs_candidate_action' || held.some((item) => /^(question|document):/.test(String(item))) || !flow.deadlineAt)) {
        return causeByKey('archived_waiting_candidate');
      }
      if (held.some((item) => String(item).startsWith('question:'))) return causeByKey('candidate_answers');
      if (held.some((item) => String(item).startsWith('document:'))) return causeByKey('candidate_documents');
      return causeByKey(flow.state === 'needs_candidate_action' ? 'candidate_portal' : 'candidate_approval');
    }
    case 'candidate_handoff':
      return causeByKey(staleArchived ? 'archived_waiting_candidate' : 'candidate_handoff');
    case 'failed':
      return causeByKey('flow_failed');
    default: {
      const shown = safeCode(`stato ${flow.state}`);
      return { key: `unknown:${shown}`, label: `Causa non riconosciuta: ${shown}`, action: 'Apri l’ordine e leggi lo stato', known: false };
    }
  }
}

/** When the flow entered its current state (history is {at, event, state}). */
function enteredAt(flow) {
  const history = Array.isArray(flow?.history) ? flow.history : [];
  for (let index = history.length - 1; index >= 0; index -= 1) {
    if (history[index]?.state !== flow.state) return Number(history[index + 1]?.at) || null;
  }
  return Number(history[0]?.at) || null;
}

/** Since when the order has been waiting, in epoch ms, or null when nothing says. */
export function stuckSinceMs(order) {
  const flow = order?.automation?.flow ?? order?.flow ?? null;
  const paid = order?.paidAt ? Date.parse(order.paidAt) : 0;
  return Number(flow?.heldSince) || enteredAt(flow) || (Number.isFinite(paid) && paid > 0 ? paid : null);
}

/**
 * The orders that are stuck, grouped by cause: count, the oldest wait and the action, biggest group first.
 * @param {Array<object>} orders
 * @param {number} nowMs
 */
export function groupStuckByCause(orders, nowMs = Date.now()) {
  const groups = new Map();
  for (const order of orders || []) {
    const cause = stuckCauseFor(order);
    if (!cause) continue;
    const since = stuckSinceMs(order);
    const group = groups.get(cause.key) || { ...cause, count: 0, oldestSinceMs: null, orderIds: [] };
    group.count += 1;
    if (since && (!group.oldestSinceMs || since < group.oldestSinceMs)) group.oldestSinceMs = since;
    if (order.orderId) group.orderIds.push(String(order.orderId));
    groups.set(cause.key, group);
  }
  return [...groups.values()]
    .map((group) => ({ ...group, oldestAgeMs: group.oldestSinceMs ? Math.max(0, nowMs - group.oldestSinceMs) : null }))
    .sort((left, right) => right.count - left.count || (right.oldestAgeMs || 0) - (left.oldestAgeMs || 0) || left.label.localeCompare(right.label, 'it'));
}
