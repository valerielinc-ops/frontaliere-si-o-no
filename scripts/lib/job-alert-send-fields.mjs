/**
 * I campi di `job_alert_subscribers/{email}/alerts/{id}` che il sender dei job alert
 * legge, cioè la proiezione (`select`) della sua query di caricamento.
 *
 * Perché. Ogni invio carica TUTTI gli alert attivi, e quasi tutto il peso di un
 * documento è `ranking_stats` (contatori per annuncio, scritti a ogni invio e a ogni
 * clic, che il sender non legge): misura del 2026-12-26, 18 KB su 21 in media. Senza
 * proiezione due invii al giorno scaricano quel campo per intero, e cresce.
 *
 * Attenzione: un campo letto ma non elencato qui vale `undefined` SENZA errore.
 * `tests/job-alert-send-fields.test.ts` ricava dal codice i campi letti, anche nelle
 * funzioni importate, e fallisce se ne manca uno.
 *
 * I nomi in camelCase accanto a quelli in snake_case sono alias storici che i lettori
 * accettano ancora: chiedere un campo assente non costa nulla.
 */
export const JOB_ALERT_SEND_FIELDS = Object.freeze([
  // identità e stato
  'id', 'email', 'userId', 'user_id', 'active', 'paused', 'locale', 'createdAt',
  'source', 'acquisitionSource',
  // criteri di abbinamento
  'keywords', 'locations', 'cantonFilter', 'sectors', 'contractTypes',
  'specificJobId', 'specificJobIds', 'specificCompanyKey', 'sourceJobSlug', 'sourceJobTitle',
  // base di iscrizione
  'backfilled_from', 'backfilledFrom', 'consent_act', 'consentAct', 'consent_origin', 'consentOrigin',
  'consent_text', 'consentText', 'consent_text_displayed',
  // cadenza
  'frequency', 'frequencyOverride', 'lastMatchedAt', 'last_matched_at',
  'cadence_state', 'cadenceState', 'cadence_scheduled_for', 'cadenceScheduledFor',
  'cadence_decayed_at', 'cadenceDecayedAt', 'cadence_reactivated_at', 'cadenceReactivatedAt',
  'cadence_next_eligible_on',
  // registro di consegna
  'sentJobIds', 'deliveryLedger',
]);
