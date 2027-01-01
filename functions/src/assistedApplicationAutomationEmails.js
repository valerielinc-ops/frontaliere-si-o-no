/**
 * E-mails of the automated assisted-application flow.
 *
 * Owner (Valerie, Italian): the review notice with the automatic approval
 * time, or the reason the flow is held; the takeover notice.
 * Candidate (it/de/fr/en, same register as the concierge e-mails: "tu" in
 * Italian and German, "vous" in French): the draft to review with the EXACT
 * time of the automatic approval (owner decision 2026-09-30: the e-mail must
 * say it), the reminder, the portal handoff, the extra questions, the closed
 * ad and its refund (an order under the Terms before 2026-11-11), the posting
 * the employer withdrew (no refund).
 */

import {
  buildAuthenticatedJobUrl,
  buildAuthenticatedOrderPageUrl,
} from './assistedApplicationNotifications.js';
import { isCaptchaHandoffReason, isInfrastructureRetryHold, isRateLimitRetryHold } from './assistedApplicationPortalRetryPolicy.js';
import { isPortalNeedsCandidateHold, portalStopContract } from './lib/portalStopCodes.js';
import {
  brandButton,
  brandCallout,
  brandChecklist,
  brandFinePrint,
  brandInfoCard,
  brandJobCard,
  brandParagraph,
  brandSectionLabel,
  brandSignature,
  renderBrandedEmail,
} from './assistedApplicationEmailLayout.js';
import { isTransientRunError } from './assistedApplicationFlow.js';
import { ADMIN_QUEUE_URL } from './assistedApplicationNotifications.js';
import { PAY_LATER_COPY } from './assistedApplicationPaymentCopy.js';
import { ASSISTED_APPLICATION_PRICE_EUR_CENTS } from './assistedApplicationConstants.js';


const INTL = { it: 'it-CH', de: 'de-CH', fr: 'fr-CH', en: 'en-GB' };

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function clean(value, max = 300) {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
}

function fill(template, vars) {
  return String(template).replace(/\{(\w+)\}/g, (_, key) => (vars[key] ?? ''));
}

/** "mercoledì 30 settembre alle 21:30" in the reader's language, Swiss time. */
export function formatDeadline(ms, locale = 'it') {
  if (!ms) return '';
  const date = new Date(ms);
  try {
    const day = new Intl.DateTimeFormat(INTL[locale] || INTL.it, { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'Europe/Zurich' }).format(date);
    const time = new Intl.DateTimeFormat(INTL[locale] || INTL.it, { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Zurich' }).format(date);
    const joiner = { it: 'alle', de: 'um', fr: 'à', en: 'at' }[locale] || 'alle';
    return `${day} ${joiner} ${time}`;
  } catch {
    return date.toISOString();
  }
}

const CANDIDATE_COPY = {
  it: {
    greeting: (name) => (name ? `Ciao ${name},` : 'Ciao,'),
    badge: 'Candidatura assistita',
    waitTerms: 'Tieni presente che, se nel frattempo l’annuncio viene chiuso o ritirato, la candidatura non potrà più partire e l’importo non è rimborsato (Termini, punto 6.5).',
    signature: 'Valerie',
    signatureRole: 'Frontaliere Ticino · candidatura assistita',
    jobLink: "Vedi l'annuncio",
    reviewCta: 'Rivedi e approva',
    openCta: 'Apri la tua candidatura',
    review: {
      subject: 'Controlla la tua candidatura per {job} prima dell’invio',
      hero: 'La tua candidatura è pronta',
      preheader: 'Approvala o chiedi modifiche: se non rispondi entro 12 ore parte da sola.',
      heldPreheader: 'Mancano {count} informazioni o documenti: senza di te la candidatura non parte.',
      lead: 'ho preparato la tua candidatura per {job} presso {company}: la lettera di presentazione, i testi per l’azienda e i documenti da allegare. Rivedila e approvala con un clic, oppure dimmi cosa cambiare.',
      auto: 'Se non rispondi entro {deadline}, la candidatura partirà automaticamente così com’è.',
      held: 'Prima dell’invio mi servono alcune informazioni o documenti che solo tu puoi darmi ({count}). Finché non rispondi, la candidatura non parte.',
      // A profile that is not a full match goes on: the candidate is told here and on the page (assistedApplicationFitNotice.js).
      fitPartial: 'Nota: alcuni requisiti dell’annuncio non risultano dal tuo CV. Nella pagina trovi quali: se li soddisfi, precisalo nelle risposte prima dell’invio.',
      fitLow: 'Attenzione: l’annuncio indica come indispensabile un requisito che dal tuo CV non risulta, e l’azienda potrebbe scartare la candidatura. Nella pagina trovi quale: se lo soddisfi, precisalo nelle risposte prima dell’invio.',
      // A verdict «poor» with no requirement to list; then the three for a page with no questions (fitNoticeWording).
      fitFar: 'Attenzione: nel complesso il tuo profilo sembra lontano da quello che chiede l’annuncio, e l’azienda potrebbe scartare la candidatura. Se il CV non dice tutto quello che sai fare, precisalo nelle risposte prima dell’invio.',
      fitPartialEdit: 'Nota: alcuni requisiti dell’annuncio non risultano dal tuo CV. Nella pagina trovi quali: se li soddisfi, scrivilo nella lettera con «Modifica» o chiedi una nuova versione con «Chiedi modifiche» prima dell’invio.',
      fitLowEdit: 'Attenzione: l’annuncio indica come indispensabile un requisito che dal tuo CV non risulta, e l’azienda potrebbe scartare la candidatura. Nella pagina trovi quale: se lo soddisfi, scrivilo nella lettera con «Modifica» o chiedi una nuova versione con «Chiedi modifiche» prima dell’invio.',
      fitFarEdit: 'Attenzione: nel complesso il tuo profilo sembra lontano da quello che chiede l’annuncio, e l’azienda potrebbe scartare la candidatura. Se il CV non dice tutto quello che sai fare, scrivilo nella lettera con «Modifica» o chiedi una nuova versione con «Chiedi modifiche» prima dell’invio.',
      feedbackNote: 'Se qualcosa non ti convince, scrivimelo nella pagina: preparo una nuova versione e te la rimando.',
    },
    reminder: {
      subject: 'Tra poche ore parte la tua candidatura per {job}',
      hero: 'Ultime ore per le modifiche',
      preheader: 'Se va bene così non devi fare nulla.',
      lead: 'la tua candidatura per {job} presso {company} partirà automaticamente {deadline}. Se va bene così non devi fare nulla; se vuoi modificare qualcosa, fallo prima di quell’ora.',
    },
    handoff: {
      subject: 'Ultimo passaggio per inviare la candidatura a {job}',
      hero: 'Manca solo il tuo clic finale',
      preheader: 'Tutto è pronto: ti servono 2 minuti.',
      lead: 'il portale di {company} richiede un passaggio che deve fare una persona ({reason}). Ho preparato tutto: link diretto, risposte da copiare nell’ordine giusto e documenti da allegare.',
      steps: ['apri la pagina della tua candidatura;', 'segui il link al portale e incolla le risposte nell’ordine indicato;', 'allega i documenti e invia;', 'torna sulla pagina e premi «Ho inviato la candidatura».'],
      after: 'La candidatura risulta inviata solo quando lo confermi tu: così sappiamo che il portale l’ha davvero ricevuta.',
    },
    handoffReminder: {
      subject: 'Promemoria: la tua candidatura a {job} aspetta l’ultimo passaggio',
      hero: 'La candidatura non è ancora partita',
      preheader: 'Ti servono 2 minuti: è già tutto pronto.',
      lead: 'la tua candidatura per {job} presso {company} è pronta ma non è ancora stata inviata: il portale richiede il tuo passaggio finale.',
    },
    questionsReminder: {
      subject: 'Promemoria: la tua candidatura per {job} aspetta le tue risposte',
      hero: 'Mancano solo le tue risposte',
      preheader: 'Senza le tue risposte la candidatura non può partire.',
      lead: 'la tua candidatura per {job} presso {company} è pronta, ma non può partire finché non mi dai alcune informazioni o documenti che solo tu puoi darmi. Bastano pochi minuti: completali dalla pagina della candidatura e il resto riparte automaticamente.',
    },
    action: {
      subject: 'Il portale di {company} chiede un’informazione in più',
      hero: 'Ci serve una tua risposta',
      preheader: 'Rispondi e l’invio riprende da solo.',
      lead: 'durante l’invio della candidatura per {job} il portale di {company} ha chiesto informazioni che solo tu puoi darmi. Rispondi dalla pagina della candidatura e l’invio riprende automaticamente.',
    },
    // Owner decision 2026-11-11 (assistedApplicationEmployerWithdrawal.js): the employer withdrew the posting
    // while the round waited for the candidate. Withdrawn and archived, nothing refunded (Terms 6.5).
    withdrawn: {
      subject: 'La posizione {job} è stata ritirata dal datore di lavoro',
      hero: 'Posizione ritirata dal datore di lavoro',
      preheader: 'La candidatura è stata ritirata e archiviata.',
      lead: '{company} ha ritirato la posizione {job}. La candidatura non può più essere inviata ed è stata quindi ritirata: la trovi archiviata tra le tue candidature, con lo stato «Ritirata».',
      terms: 'Per i Termini (punto 6.5), quando l’annuncio viene ritirato mentre la candidatura attende documenti o risposte che solo tu puoi fornire, l’importo non è rimborsato.',
      // Owner decision 2026-11-11: Terms 6.5 after start apply to assisted or concierge mandate v3.
      termsAfterStart: 'Per i Termini (punto 6.5), una volta avviata la preparazione della candidatura l’importo non è rimborsabile, anche quando l’annuncio viene chiuso o ritirato dal datore di lavoro.',
    },
    // Owner decision 2026-11-27 (assistedApplicationCandidateWaitExpiry.js): 30 days without the documents or
    // answers only the candidate can give close the order; refunded only where the accepted Terms promise it.
    expired: {
      subject: 'La candidatura per {job} è stata chiusa: mancavano le tue informazioni',
      hero: 'Candidatura chiusa per mancanza di informazioni',
      preheader: 'Sono passati 30 giorni senza i documenti o le risposte richiesti.',
      lead: 'sono passati 30 giorni senza i documenti o le risposte che solo tu potevi fornire per la candidatura a {job} presso {company}. Per questo l’abbiamo chiusa e non è stata inviata al datore di lavoro: la trovi archiviata tra le tue candidature, con lo stato «Ritirata».',
      terms: 'Per i Termini (punto 6.5), una volta avviata la preparazione della candidatura, e quando restano senza risposta i documenti o le informazioni richiesti, l’importo non è rimborsato.',
    },
    expiredRefunded: {
      subject: 'La candidatura per {job} è stata chiusa: ti abbiamo rimborsato',
      hero: 'Candidatura chiusa e rimborsata',
      preheader: 'Il rimborso è già partito.',
      lead: 'sono passati 30 giorni senza i documenti o le risposte che solo tu potevi fornire per la candidatura a {job} presso {company}. L’abbiamo chiusa senza inviarla al datore di lavoro e, come previsto dal mandato che hai accettato, ti abbiamo rimborsato {price}: lo vedrai sulla carta nei prossimi giorni.',
    },
    closed: {
      subject: 'L’annuncio {job} è stato chiuso: ti abbiamo rimborsato',
      hero: 'Annuncio chiuso prima dell’invio',
      preheader: 'Il rimborso è già partito.',
      lead: 'l’annuncio per {job} presso {company} è stato chiuso prima che riuscissimo a inviare la candidatura. Come promesso ti abbiamo rimborsato {price}: lo vedrai sulla carta nei prossimi giorni.',
    },
    followup: {
      subject: 'Sollecito per {job}: parte tra 12 ore',
      hero: 'Un breve sollecito all’azienda',
      preheader: 'Se va bene così non devi fare nulla.',
      lead: 'sono passati {days} giorni da quando abbiamo inviato la tua candidatura per {job} presso {company} e non ha ancora risposto nessuno. Ho preparato un breve messaggio di sollecito, qui sotto.',
      auto: 'Se non rispondi entro {deadline}, il sollecito partirà così com’è, a tuo nome come la candidatura. Dalla pagina puoi anche inviarlo subito o fermarlo.',
      cta: 'Invia o ferma il sollecito',
    },
    reasons: { account: 'la creazione o la verifica di un account', rejected: 'un controllo del sito sull’invio automatico', portal_needs_candidate: 'un controllo del sito', whatsapp: 'la candidatura si fa solo via WhatsApp, dal tuo telefono' },
  },
  de: {
    greeting: (name) => (name ? `Hallo ${name},` : 'Hallo,'),
    badge: 'Begleitete Bewerbung',
    waitTerms: 'Bitte beachte: Wird die Stelle in der Zwischenzeit geschlossen oder zurückgezogen, kann die Bewerbung nicht mehr rausgehen und der Betrag wird nicht erstattet (Nutzungsbedingungen, Ziffer 6.5).',
    signature: 'Valerie',
    signatureRole: 'Frontaliere Ticino · begleitete Bewerbung',
    jobLink: 'Inserat ansehen',
    reviewCta: 'Prüfen und freigeben',
    openCta: 'Bewerbung öffnen',
    review: {
      subject: 'Prüfe deine Bewerbung für {job} vor dem Versand',
      hero: 'Deine Bewerbung ist bereit',
      preheader: 'Freigeben oder Änderungen wünschen: ohne Antwort geht sie nach 12 Stunden raus.',
      heldPreheader: 'Es fehlen {count} Angaben oder Unterlagen: Ohne dich geht die Bewerbung nicht raus.',
      lead: 'ich habe deine Bewerbung für {job} bei {company} vorbereitet: Motivationsschreiben, Texte für das Unternehmen und die Unterlagen. Prüfe sie und gib sie mit einem Klick frei, oder sag mir, was ich ändern soll.',
      auto: 'Antwortest du nicht bis {deadline}, wird die Bewerbung automatisch so versendet.',
      held: 'Vor dem Versand brauche ich noch Angaben oder Unterlagen, die nur du mir geben kannst ({count}). Solange du nicht antwortest, geht die Bewerbung nicht raus.',
      fitPartial: 'Hinweis: Einige Anforderungen der Stelle gehen aus deinem Lebenslauf nicht hervor. Auf der Seite siehst du, welche: Erfüllst du sie, ergänze es vor dem Versand in den Antworten.',
      fitLow: 'Achtung: Die Stelle nennt eine Anforderung als zwingend, die aus deinem Lebenslauf nicht hervorgeht; das Unternehmen könnte die Bewerbung aussortieren. Auf der Seite siehst du, welche: Erfüllst du sie, ergänze es vor dem Versand in den Antworten.',
      fitFar: 'Achtung: Insgesamt wirkt dein Profil weit entfernt von dem, was die Stelle verlangt; das Unternehmen könnte die Bewerbung aussortieren. Zeigt dein Lebenslauf nicht alles, was du kannst, ergänze es vor dem Versand in den Antworten.',
      fitPartialEdit: 'Hinweis: Einige Anforderungen der Stelle gehen aus deinem Lebenslauf nicht hervor. Auf der Seite siehst du, welche: Erfüllst du sie, schreib es vor dem Versand mit «Bearbeiten» ins Anschreiben oder bitte mit «Änderungen wünschen» um eine neue Version.',
      fitLowEdit: 'Achtung: Die Stelle nennt eine Anforderung als zwingend, die aus deinem Lebenslauf nicht hervorgeht; das Unternehmen könnte die Bewerbung aussortieren. Auf der Seite siehst du, welche: Erfüllst du sie, schreib es vor dem Versand mit «Bearbeiten» ins Anschreiben oder bitte mit «Änderungen wünschen» um eine neue Version.',
      fitFarEdit: 'Achtung: Insgesamt wirkt dein Profil weit entfernt von dem, was die Stelle verlangt; das Unternehmen könnte die Bewerbung aussortieren. Zeigt dein Lebenslauf nicht alles, was du kannst, schreib es vor dem Versand mit «Bearbeiten» ins Anschreiben oder bitte mit «Änderungen wünschen» um eine neue Version.',
      feedbackNote: 'Wenn dir etwas nicht passt, schreib es mir auf der Seite: Ich bereite eine neue Version vor und schicke sie dir.',
    },
    reminder: {
      subject: 'In wenigen Stunden geht deine Bewerbung für {job} raus',
      hero: 'Letzte Stunden für Änderungen',
      preheader: 'Wenn alles passt, musst du nichts tun.',
      lead: 'deine Bewerbung für {job} bei {company} wird {deadline} automatisch versendet. Wenn alles passt, musst du nichts tun; Änderungen bitte vorher.',
    },
    handoff: {
      subject: 'Letzter Schritt für deine Bewerbung auf {job}',
      hero: 'Es fehlt nur dein letzter Klick',
      preheader: 'Alles ist vorbereitet: du brauchst 2 Minuten.',
      lead: 'das Portal von {company} verlangt einen Schritt, den ein Mensch machen muss ({reason}). Ich habe alles vorbereitet: direkter Link, Antworten zum Kopieren in der richtigen Reihenfolge und die Unterlagen.',
      steps: ['öffne die Seite deiner Bewerbung;', 'folge dem Link zum Portal und füge die Antworten in der angegebenen Reihenfolge ein;', 'lade die Unterlagen hoch und sende ab;', 'klicke danach auf der Seite auf «Ich habe die Bewerbung gesendet».'],
      after: 'Die Bewerbung gilt erst als gesendet, wenn du es bestätigst: So wissen wir, dass das Portal sie wirklich erhalten hat.',
    },
    handoffReminder: {
      subject: 'Erinnerung: deine Bewerbung auf {job} wartet auf den letzten Schritt',
      hero: 'Die Bewerbung ist noch nicht raus',
      preheader: 'Du brauchst 2 Minuten, alles ist bereit.',
      lead: 'deine Bewerbung für {job} bei {company} ist bereit, aber noch nicht gesendet: das Portal verlangt deinen letzten Schritt.',
    },
    questionsReminder: {
      subject: 'Erinnerung: deine Bewerbung für {job} wartet auf deine Antworten',
      hero: 'Es fehlen nur deine Antworten',
      preheader: 'Ohne deine Antworten kann die Bewerbung nicht raus.',
      lead: 'deine Bewerbung für {job} bei {company} ist bereit, kann aber erst raus, wenn du mir ein paar Angaben oder Unterlagen gibst, die nur du hast. Es dauert nur wenige Minuten: Ergänze sie auf der Seite deiner Bewerbung, der Rest läuft automatisch weiter.',
    },
    action: {
      subject: 'Das Portal von {company} braucht eine weitere Angabe',
      hero: 'Wir brauchen deine Antwort',
      preheader: 'Antworte und der Versand läuft automatisch weiter.',
      lead: 'beim Versand deiner Bewerbung für {job} hat das Portal von {company} Angaben verlangt, die nur du machen kannst. Antworte auf der Seite deiner Bewerbung, dann läuft der Versand automatisch weiter.',
    },
    withdrawn: {
      subject: 'Die Stelle {job} wurde vom Arbeitgeber zurückgezogen',
      hero: 'Stelle vom Arbeitgeber zurückgezogen',
      preheader: 'Die Bewerbung wurde zurückgezogen und archiviert.',
      lead: '{company} hat die Stelle {job} zurückgezogen. Die Bewerbung kann nicht mehr versendet werden und wurde deshalb zurückgezogen: Du findest sie archiviert bei deinen Bewerbungen, mit dem Status «Zurückgezogen».',
      terms: 'Gemäss den Nutzungsbedingungen (Ziffer 6.5) wird der Betrag nicht erstattet, wenn die Stelle zurückgezogen wird, während die Bewerbung auf Unterlagen oder Antworten wartet, die nur du geben kannst.',
      termsAfterStart: 'Gemäss den Nutzungsbedingungen (Ziffer 6.5) ist der Betrag nicht erstattungsfähig, sobald die Vorbereitung der Bewerbung begonnen hat, auch wenn das Unternehmen die Stelle schliesst oder zurückzieht.',
    },
    expired: {
      subject: 'Die Bewerbung für {job} wurde geschlossen: deine Angaben fehlten',
      hero: 'Bewerbung wegen fehlender Angaben geschlossen',
      preheader: 'Seit 30 Tagen fehlen die verlangten Unterlagen oder Antworten.',
      lead: 'seit 30 Tagen fehlen die Unterlagen oder Antworten, die nur du für die Bewerbung auf {job} bei {company} liefern konntest. Deshalb haben wir sie geschlossen; sie wurde nicht an den Arbeitgeber gesendet. Du findest sie archiviert bei deinen Bewerbungen, mit dem Status «Zurückgezogen».',
      terms: 'Gemäss den Nutzungsbedingungen (Ziffer 6.5) ist der Betrag nicht erstattungsfähig, sobald die Vorbereitung der Bewerbung begonnen hat und die verlangten Unterlagen oder Angaben ausbleiben.',
    },
    expiredRefunded: {
      subject: 'Die Bewerbung für {job} wurde geschlossen: Rückerstattung veranlasst',
      hero: 'Bewerbung geschlossen und erstattet',
      preheader: 'Die Rückerstattung ist bereits unterwegs.',
      lead: 'seit 30 Tagen fehlen die Unterlagen oder Antworten, die nur du für die Bewerbung auf {job} bei {company} liefern konntest. Wir haben sie geschlossen, ohne sie an den Arbeitgeber zu senden, und dir gemäss dem von dir akzeptierten Mandat {price} erstattet: Du siehst den Betrag in den nächsten Tagen auf deiner Karte.',
    },
    closed: {
      subject: 'Das Inserat {job} wurde geschlossen: Rückerstattung veranlasst',
      hero: 'Inserat vor dem Versand geschlossen',
      preheader: 'Die Rückerstattung ist bereits unterwegs.',
      lead: 'das Inserat für {job} bei {company} wurde geschlossen, bevor wir die Bewerbung senden konnten. Wie versprochen haben wir dir {price} zurückerstattet; der Betrag erscheint in den nächsten Tagen auf deiner Karte.',
    },
    followup: {
      subject: 'Nachfrage zu {job}: sie geht in 12 Stunden raus',
      hero: 'Eine kurze Nachfrage beim Arbeitgeber',
      preheader: 'Wenn es so passt, musst du nichts tun.',
      lead: 'vor {days} Tagen haben wir deine Bewerbung für {job} bei {company} gesendet, und bisher hat niemand geantwortet. Ich habe eine kurze Nachfrage vorbereitet, siehe unten.',
      auto: 'Wenn du bis {deadline} nicht antwortest, geht die Nachfrage so in deinem Namen raus, wie die Bewerbung. Auf der Seite kannst du sie auch sofort senden oder stoppen.',
      cta: 'Nachfrage senden oder stoppen',
    },
    reasons: { account: 'das Erstellen oder Bestätigen eines Kontos', rejected: 'eine Prüfung der Website beim automatischen Versand', portal_needs_candidate: 'eine Prüfung der Website', whatsapp: 'die Bewerbung läuft nur über WhatsApp, von deinem Handy aus' },
  },
  fr: {
    greeting: (name) => (name ? `Bonjour ${name},` : 'Bonjour,'),
    badge: 'Candidature assistée',
    waitTerms: 'À noter : si l’annonce est fermée ou retirée entre-temps, la candidature ne pourra plus partir et le montant n’est pas remboursé (Conditions, point 6.5).',
    signature: 'Valerie',
    signatureRole: 'Frontaliere Ticino · candidature assistée',
    jobLink: "Voir l'annonce",
    reviewCta: 'Relire et approuver',
    openCta: 'Ouvrir votre candidature',
    review: {
      subject: 'Relisez votre candidature pour {job} avant l’envoi',
      hero: 'Votre candidature est prête',
      preheader: 'Approuvez-la ou demandez des modifications : sans réponse, elle part après 12 heures.',
      heldPreheader: 'Il manque {count} informations ou documents : sans vous, la candidature ne part pas.',
      lead: 'j’ai préparé votre candidature pour {job} chez {company} : la lettre de motivation, les textes pour l’entreprise et les documents à joindre. Relisez-la et approuvez-la d’un clic, ou dites-moi quoi modifier.',
      auto: 'Sans réponse de votre part d’ici {deadline}, la candidature partira automatiquement telle quelle.',
      held: 'Avant l’envoi, j’ai besoin d’informations ou de documents que vous seul pouvez me donner ({count}). Tant que vous n’avez pas répondu, la candidature ne part pas.',
      fitPartial: 'À noter : certaines exigences de l’annonce ne ressortent pas de votre CV. La page indique lesquelles : si vous les remplissez, précisez-le dans vos réponses avant l’envoi.',
      fitLow: 'Attention : l’annonce présente comme indispensable une exigence qui ne ressort pas de votre CV, et l’entreprise pourrait écarter la candidature. La page indique laquelle : si vous la remplissez, précisez-le dans vos réponses avant l’envoi.',
      fitFar: 'Attention : dans l’ensemble, votre profil semble éloigné de ce que demande l’annonce, et l’entreprise pourrait écarter la candidature. Si votre CV ne dit pas tout ce que vous savez faire, précisez-le dans vos réponses avant l’envoi.',
      fitPartialEdit: 'À noter : certaines exigences de l’annonce ne ressortent pas de votre CV. La page indique lesquelles : si vous les remplissez, précisez-le dans la lettre avec « Modifier » ou demandez une nouvelle version avec « Demander des modifications » avant l’envoi.',
      fitLowEdit: 'Attention : l’annonce présente comme indispensable une exigence qui ne ressort pas de votre CV, et l’entreprise pourrait écarter la candidature. La page indique laquelle : si vous la remplissez, précisez-le dans la lettre avec « Modifier » ou demandez une nouvelle version avec « Demander des modifications » avant l’envoi.',
      fitFarEdit: 'Attention : dans l’ensemble, votre profil semble éloigné de ce que demande l’annonce, et l’entreprise pourrait écarter la candidature. Si votre CV ne dit pas tout ce que vous savez faire, précisez-le dans la lettre avec « Modifier » ou demandez une nouvelle version avec « Demander des modifications » avant l’envoi.',
      feedbackNote: 'Si quelque chose ne vous convient pas, écrivez-le sur la page : je prépare une nouvelle version et vous la renvoie.',
    },
    reminder: {
      subject: 'Votre candidature pour {job} part dans quelques heures',
      hero: 'Dernières heures pour modifier',
      preheader: 'Si tout vous convient, vous n’avez rien à faire.',
      lead: 'votre candidature pour {job} chez {company} partira automatiquement {deadline}. Si tout vous convient, vous n’avez rien à faire ; pour modifier quelque chose, faites-le avant.',
    },
    handoff: {
      subject: 'Dernière étape pour envoyer votre candidature à {job}',
      hero: 'Il ne manque que votre dernier clic',
      preheader: 'Tout est prêt : il vous faut 2 minutes.',
      lead: 'le portail de {company} demande une étape qui doit être faite par une personne ({reason}). J’ai tout préparé : lien direct, réponses à copier dans le bon ordre et documents à joindre.',
      steps: ['ouvrez la page de votre candidature ;', 'suivez le lien vers le portail et collez les réponses dans l’ordre indiqué ;', 'joignez les documents et envoyez ;', 'revenez sur la page et cliquez sur « J’ai envoyé la candidature ».'],
      after: 'La candidature n’est considérée comme envoyée que lorsque vous le confirmez : ainsi nous savons que le portail l’a bien reçue.',
    },
    handoffReminder: {
      subject: 'Rappel : votre candidature à {job} attend la dernière étape',
      hero: 'La candidature n’est pas encore partie',
      preheader: 'Il vous faut 2 minutes, tout est prêt.',
      lead: 'votre candidature pour {job} chez {company} est prête mais pas encore envoyée : le portail demande votre dernière étape.',
    },
    questionsReminder: {
      subject: 'Rappel : votre candidature pour {job} attend vos réponses',
      hero: 'Il ne manque que vos réponses',
      preheader: 'Sans vos réponses, la candidature ne peut pas partir.',
      lead: 'votre candidature pour {job} chez {company} est prête, mais elle ne peut pas partir tant que vous ne m’avez pas donné quelques informations ou documents que vous seul avez. Cela ne prend que quelques minutes : complétez-les depuis la page de votre candidature et la suite repart automatiquement.',
    },
    action: {
      subject: 'Le portail de {company} demande une information supplémentaire',
      hero: 'Nous avons besoin de votre réponse',
      preheader: 'Répondez et l’envoi reprend automatiquement.',
      lead: 'pendant l’envoi de votre candidature pour {job}, le portail de {company} a demandé des informations que vous seul pouvez donner. Répondez depuis la page de votre candidature et l’envoi reprend automatiquement.',
    },
    withdrawn: {
      subject: 'Le poste {job} a été retiré par l’employeur',
      hero: 'Poste retiré par l’employeur',
      preheader: 'La candidature a été retirée et archivée.',
      lead: '{company} a retiré le poste {job}. La candidature ne peut plus être envoyée et a donc été retirée : vous la trouvez archivée parmi vos candidatures, avec le statut « Retirée ».',
      terms: 'Selon les Conditions (point 6.5), lorsque l’annonce est retirée pendant que la candidature attend des documents ou des réponses que vous seul pouvez fournir, le montant n’est pas remboursé.',
      termsAfterStart: 'Selon les Conditions (point 6.5), une fois la préparation de la candidature commencée, le montant n’est pas remboursable, même lorsque l’employeur ferme ou retire l’annonce.',
    },
    expired: {
      subject: 'La candidature pour {job} a été clôturée : vos informations manquaient',
      hero: 'Candidature clôturée faute d’informations',
      preheader: 'Cela fait 30 jours que les documents ou réponses demandés manquent.',
      lead: 'cela fait 30 jours que manquent les documents ou les réponses que vous seul pouviez fournir pour la candidature à {job} chez {company}. Nous l’avons donc clôturée et elle n’a pas été envoyée à l’employeur : vous la trouvez archivée parmi vos candidatures, avec le statut « Retirée ».',
      terms: 'Selon les Conditions (point 6.5), une fois la préparation de la candidature commencée, le montant n’est pas remboursable lorsque les documents ou informations demandés restent sans réponse.',
    },
    expiredRefunded: {
      subject: 'La candidature pour {job} a été clôturée : vous êtes remboursé',
      hero: 'Candidature clôturée et remboursée',
      preheader: 'Le remboursement est déjà en cours.',
      lead: 'cela fait 30 jours que manquent les documents ou les réponses que vous seul pouviez fournir pour la candidature à {job} chez {company}. Nous l’avons clôturée sans l’envoyer à l’employeur et, comme le prévoit le mandat que vous avez accepté, nous vous avons remboursé {price} : vous le verrez sur votre carte dans les prochains jours.',
    },
    closed: {
      subject: 'L’annonce {job} a été fermée : vous êtes remboursé',
      hero: 'Annonce fermée avant l’envoi',
      preheader: 'Le remboursement est déjà en cours.',
      lead: 'l’annonce pour {job} chez {company} a été fermée avant que nous puissions envoyer la candidature. Comme promis, nous vous avons remboursé {price} ; le montant apparaîtra sur votre carte dans les prochains jours.',
    },
    followup: {
      subject: 'Relance pour {job} : elle part dans 12 heures',
      hero: 'Une courte relance à l’employeur',
      preheader: 'Si cela vous convient, vous n’avez rien à faire.',
      lead: 'il y a {days} jours, nous avons envoyé votre candidature pour {job} chez {company}, et personne n’a encore répondu. J’ai préparé un court message de relance, ci-dessous.',
      auto: 'Sans réponse de votre part avant {deadline}, la relance partira telle quelle, en votre nom comme la candidature. Depuis la page, vous pouvez aussi l’envoyer tout de suite ou l’arrêter.',
      cta: 'Envoyer ou arrêter la relance',
    },
    reasons: { account: 'la création ou la vérification d’un compte', rejected: 'un contrôle du site sur l’envoi automatique', portal_needs_candidate: 'un contrôle du site', whatsapp: 'la candidature se fait uniquement par WhatsApp, depuis votre téléphone' },
  },
  en: {
    greeting: (name) => (name ? `Hi ${name},` : 'Hi,'),
    badge: 'Assisted application',
    waitTerms: 'Please note: if the ad is closed or withdrawn in the meantime, the application can no longer go out and the amount is not refunded (Terms, section 6.5).',
    signature: 'Valerie',
    signatureRole: 'Frontaliere Ticino · assisted application',
    jobLink: 'See the ad',
    reviewCta: 'Review and approve',
    openCta: 'Open your application',
    review: {
      subject: 'Check your application for {job} before it is sent',
      hero: 'Your application is ready',
      preheader: 'Approve it or ask for changes: without a reply it goes out after 12 hours.',
      heldPreheader: 'We still need {count} answers or documents from you: the application cannot go out without you.',
      lead: 'I have prepared your application for {job} at {company}: the cover letter, the texts for the company and the documents to attach. Review it and approve it with one click, or tell me what to change.',
      auto: 'If you do not reply by {deadline}, the application will be sent automatically as it is.',
      held: 'Before sending I need some information or documents only you can give me ({count}). Until you reply, the application does not go out.',
      fitPartial: 'Note: some requirements of the posting do not show in your CV. The page lists them: if you meet them, say so in your answers before it is sent.',
      fitLow: 'Please note: the posting lists as essential a requirement your CV does not show, and the company may turn the application down. The page says which: if you meet it, say so in your answers before it is sent.',
      fitFar: 'Please note: overall your profile looks far from what the posting asks for, and the company may turn the application down. If your CV does not show everything you can do, say so in your answers before it is sent.',
      fitPartialEdit: 'Note: some requirements of the posting do not show in your CV. The page lists them: if you meet them, say so in the letter with “Edit” or ask for a new version with “Ask for changes” before it is sent.',
      fitLowEdit: 'Please note: the posting lists as essential a requirement your CV does not show, and the company may turn the application down. The page says which: if you meet it, say so in the letter with “Edit” or ask for a new version with “Ask for changes” before it is sent.',
      fitFarEdit: 'Please note: overall your profile looks far from what the posting asks for, and the company may turn the application down. If your CV does not show everything you can do, say so in the letter with “Edit” or ask for a new version with “Ask for changes” before it is sent.',
      feedbackNote: 'If something is not right, write it on the page: I will prepare a new version and send it back to you.',
    },
    reminder: {
      subject: 'Your application for {job} goes out in a few hours',
      hero: 'Last hours for changes',
      preheader: 'If it is fine as it is, you do not need to do anything.',
      lead: 'your application for {job} at {company} will be sent automatically {deadline}. If it is fine as it is, you do not need to do anything; to change something, do it before then.',
    },
    handoff: {
      subject: 'One last step to send your application to {job}',
      hero: 'Only your final click is missing',
      preheader: 'Everything is ready: it takes 2 minutes.',
      lead: 'the {company} portal asks for a step that a person must do ({reason}). I have prepared everything: direct link, answers to paste in the right order and the documents to attach.',
      steps: ['open your application page;', 'follow the link to the portal and paste the answers in the order shown;', 'attach the documents and submit;', 'come back to the page and press “I have sent the application”.'],
      after: 'The application counts as sent only when you confirm it: that is how we know the portal really received it.',
    },
    handoffReminder: {
      subject: 'Reminder: your application to {job} is waiting for the last step',
      hero: 'The application has not gone out yet',
      preheader: 'It takes 2 minutes, everything is ready.',
      lead: 'your application for {job} at {company} is ready but not sent yet: the portal needs your final step.',
    },
    questionsReminder: {
      subject: 'Reminder: your application for {job} is waiting for your answers',
      hero: 'Only your answers are missing',
      preheader: 'Without your answers the application cannot go out.',
      lead: 'your application for {job} at {company} is ready, but it cannot go out until you give me a few answers or documents only you have. It takes a few minutes: complete them on your application page and the rest resumes automatically.',
    },
    action: {
      subject: 'The {company} portal needs one more answer',
      hero: 'We need your answer',
      preheader: 'Answer and the submission resumes on its own.',
      lead: 'while sending your application for {job}, the {company} portal asked for information only you can give. Answer on your application page and the submission resumes automatically.',
    },
    withdrawn: {
      subject: 'The {job} position was withdrawn by the employer',
      hero: 'Position withdrawn by the employer',
      preheader: 'The application has been withdrawn and archived.',
      lead: '{company} withdrew the {job} position. The application can no longer be sent and has therefore been withdrawn: you will find it archived among your applications, with the status “Withdrawn”.',
      terms: 'Under the Terms (section 6.5), when the job listing is withdrawn while the application is waiting for documents or answers only you can provide, the amount is not refunded.',
      termsAfterStart: 'Under the Terms (section 6.5), once the preparation of the application has started the amount is non-refundable, including when the employer closes or withdraws the job listing.',
    },
    expired: {
      subject: 'The application for {job} was closed: your information was missing',
      hero: 'Application closed for missing information',
      preheader: 'The requested documents or answers have been missing for 30 days.',
      lead: 'for 30 days the documents or answers only you could provide for your application to {job} at {company} have been missing. We have therefore closed it and it was not sent to the employer: you will find it archived among your applications, with the status “Withdrawn”.',
      terms: 'Under the Terms (section 6.5), once the preparation of the application has started the amount is non-refundable when the requested documents or information remain unanswered.',
    },
    expiredRefunded: {
      subject: 'The application for {job} was closed: you have been refunded',
      hero: 'Application closed and refunded',
      preheader: 'The refund is already on its way.',
      lead: 'for 30 days the documents or answers only you could provide for your application to {job} at {company} have been missing. We closed it without sending it to the employer and, as the mandate you accepted provides, refunded your {price}; you will see it on your card in the next few days.',
    },
    closed: {
      subject: 'The {job} ad was closed: you have been refunded',
      hero: 'Ad closed before sending',
      preheader: 'The refund is already on its way.',
      lead: 'the ad for {job} at {company} was closed before we could send the application. As promised we refunded your {price}; you will see it on your card in the next few days.',
    },
    followup: {
      subject: 'Follow-up for {job}: it goes out in 12 hours',
      hero: 'A short follow-up to the employer',
      preheader: 'If it looks right, you don’t need to do anything.',
      lead: 'it has been {days} days since we sent your application for {job} at {company}, and nobody has replied yet. I prepared a short follow-up message, below.',
      auto: 'If you don’t reply by {deadline}, the follow-up goes out as it is, in your name like the application. From the page you can also send it now or stop it.',
      cta: 'Send or stop the follow-up',
    },
    reasons: { account: 'creating or verifying an account', rejected: 'a site check on automated submissions', portal_needs_candidate: 'a site check', whatsapp: 'the application goes through WhatsApp only, from your phone' },
  },
};

// Postal applications use the same signed candidate page for requests and
// answers. E-mail only points to that page; it never asks the candidate to
// send documents or sensitive answers by e-mail.
const POSTAL_COPY = {
  it: {
    review: {
      subject: 'Rivedi la candidatura cartacea per {job}', hero: 'La candidatura cartacea è pronta per la revisione',
      preheader: 'Completa la richiesta nella pagina; la busta non parte in automatico.',
      heldPreheader: 'Completa nella pagina {count} risposte o documenti richiesti.',
      lead: 'ho preparato la bozza per {job} presso {company}. Apri la pagina per rivederla e rispondere alle richieste di documenti nello stesso spazio: dopo l’approvazione troverai lì i materiali e le istruzioni postali.',
      auto: 'Entro {deadline} prepara o approva la candidatura nella pagina. Se non intervieni, i materiali e le istruzioni saranno resi disponibili lì, ma la busta non verrà spedita automaticamente.',
      held: 'Prima di preparare il pacchetto servono alcune risposte o documenti ({count}). Completa la richiesta nella pagina della candidatura; non inviare documenti via e-mail.',
    },
    reminder: {
      subject: 'Promemoria: rivedi i materiali per {job}', hero: 'La candidatura cartacea ti aspetta',
      preheader: 'Apri la pagina per completare i passaggi; la posta non parte da sola.',
      lead: 'la candidatura per {job} presso {company} aspetta la tua revisione. Completa le richieste dalla pagina; i materiali e le istruzioni per spedire saranno disponibili lì. La busta non viene inviata automaticamente {deadline}.',
    },
    handoff: {
      subject: 'Materiali e istruzioni postali per {job}', hero: 'Prepara e spedisci la candidatura',
      preheader: 'Apri la pagina per scaricare i materiali e consultare l’indirizzo.',
      lead: 'i materiali per la candidatura a {job} presso {company} sono disponibili nella pagina protetta. Aprila per controllare la lista, stampare ciò che serve e leggere destinatario, scadenza e istruzioni.',
      steps: ['apri la pagina della candidatura;', 'scarica e stampa i materiali indicati;', 'aggiungi gli originali o i moduli che la pagina segnala come da preparare su carta;', 'spedisci la busta all’indirizzo indicato e poi conferma la spedizione nella pagina.'],
      after: 'La candidatura cartacea risulta spedita solo dopo la tua conferma nella pagina.',
    },
    handoffReminder: {
      subject: 'Promemoria: completa la spedizione per {job}', hero: 'La busta aspetta il tuo invio',
      preheader: 'Materiali, destinatario e istruzioni sono nella pagina.',
      lead: 'i materiali per {job} presso {company} sono pronti nella pagina della candidatura. Controlla l’indirizzo e la scadenza, poi spedisci la busta e confermalo lì.',
    },
    questionsReminder: {
      subject: 'Promemoria: completa la richiesta per {job}', hero: 'Mancano risposte o documenti',
      preheader: 'Completa la richiesta nella pagina della candidatura.',
      lead: 'per preparare i materiali cartacei di {job} presso {company} mancano alcune risposte o documenti. Apri la pagina e completa la richiesta lì; non inviare documenti via e-mail.',
    },
    action: {
      subject: 'Completa un passaggio per la candidatura a {job}', hero: 'Serve un tuo passaggio',
      preheader: 'Apri la pagina per vedere cosa manca.',
      lead: 'per la candidatura a {job} presso {company} serve una tua risposta. Apri la pagina e completa il passaggio richiesto lì.',
    },
  },
  en: {
    review: {
      subject: 'Review the paper application for {job}', hero: 'Your paper application is ready to review',
      preheader: 'Complete requests on the page; the envelope will not be mailed automatically.',
      heldPreheader: 'Complete {count} requested answers or documents on the page.',
      lead: 'I have prepared a draft for {job} at {company}. Open the page to review it and respond to document requests there; after approval, the materials and postal instructions will be available in the same place.',
      auto: 'Please prepare or approve the application by {deadline}. If you do not act, the materials and instructions will be made available on the page, but the envelope will not be mailed automatically.',
      held: 'A few answers or documents ({count}) are needed before the packet can be prepared. Complete the request on the application page; do not send documents by e-mail.',
    },
    reminder: {
      subject: 'Reminder: review the materials for {job}', hero: 'Your paper application is waiting',
      preheader: 'Open the page to complete the steps; nothing is mailed automatically.',
      lead: 'your application for {job} at {company} is waiting for your review. Complete the requests on the page; the materials and mailing instructions will be there. The envelope will not be mailed automatically {deadline}.',
    },
    handoff: {
      subject: 'Postal materials and instructions for {job}', hero: 'Prepare and mail your application',
      preheader: 'Open the page for the files and mailing address.',
      lead: 'the materials for your application to {job} at {company} are available on the secure page. Open it to check the list, print what is needed and read the recipient, deadline and instructions.',
      steps: ['open your application page;', 'download and print the listed materials;', 'add the originals or forms the page says to prepare on paper;', 'mail the envelope to the listed address, then confirm the mailing on the page.'],
      after: 'The paper application is marked as mailed only after you confirm it on the page.',
    },
    handoffReminder: {
      subject: 'Reminder: finish mailing your application for {job}', hero: 'Your envelope is waiting to be mailed',
      preheader: 'Materials, recipient and instructions are on the page.',
      lead: 'the materials for {job} at {company} are ready on your application page. Check the address and deadline, mail the envelope and confirm it there.',
    },
    questionsReminder: {
      subject: 'Reminder: complete the request for {job}', hero: 'Answers or documents are missing',
      preheader: 'Complete the request on your application page.',
      lead: 'a few answers or documents are still needed to prepare the paper materials for {job} at {company}. Open the page and complete the request there; do not send documents by e-mail.',
    },
    action: {
      subject: 'Complete a step for your application to {job}', hero: 'We need one step from you',
      preheader: 'Open the page to see what is missing.',
      lead: 'your application for {job} at {company} needs an answer from you. Open the page and complete the requested step there.',
    },
  },
  de: {
    review: {
      subject: 'Prüfe die Papierbewerbung für {job}', hero: 'Deine Papierbewerbung ist bereit zur Prüfung',
      preheader: 'Erledige die Anfragen auf der Seite; der Brief wird nicht automatisch versandt.',
      heldPreheader: 'Beantworte {count} offene Fragen oder Dokumentenanfragen auf der Seite.',
      lead: 'ich habe den Entwurf für {job} bei {company} vorbereitet. Öffne die Seite, prüfe ihn und beantworte dort die Dokumentenanfragen. Nach deiner Freigabe findest du dort auch die Unterlagen und Versandhinweise.',
      auto: 'Bitte bereite die Bewerbung bis {deadline} vor oder gib sie frei. Wenn du nichts tust, werden die Unterlagen und Hinweise auf der Seite bereitgestellt; der Brief wird nicht automatisch versandt.',
      held: 'Vorbereitung und Versandhinweise brauchen noch einige Antworten oder Dokumente ({count}). Erledige die Anfrage auf der Bewerbungsseite und sende keine Dokumente per E-Mail.',
    },
    reminder: {
      subject: 'Erinnerung: Prüfe die Unterlagen für {job}', hero: 'Deine Papierbewerbung wartet',
      preheader: 'Öffne die Seite; der Brief geht nicht automatisch zur Post.',
      lead: 'deine Bewerbung für {job} bei {company} wartet auf deine Prüfung. Erledige die Anfragen auf der Seite; dort findest du die Unterlagen und Versandhinweise. Der Brief wird {deadline} nicht automatisch versandt.',
    },
    handoff: {
      subject: 'Unterlagen und Versandhinweise für {job}', hero: 'Bereite deine Bewerbung vor und sende sie ab',
      preheader: 'Dateien und Postadresse findest du auf der Seite.',
      lead: 'die Unterlagen für deine Bewerbung auf {job} bei {company} liegen auf der geschützten Seite bereit. Prüfe dort die Liste, drucke die nötigen Unterlagen und lies Empfänger, Frist und Hinweise.',
      steps: ['öffne deine Bewerbungsseite;', 'lade die aufgeführten Unterlagen herunter und drucke sie;', 'lege Originale oder Formulare bei, die laut Seite auf Papier vorbereitet werden müssen;', 'sende den Umschlag an die angegebene Adresse und bestätige den Versand auf der Seite.'],
      after: 'Die Papierbewerbung wird erst nach deiner Bestätigung auf der Seite als versandt markiert.',
    },
    handoffReminder: {
      subject: 'Erinnerung: Sende deine Bewerbung für {job} ab', hero: 'Dein Umschlag wartet auf den Versand',
      preheader: 'Unterlagen, Empfänger und Hinweise findest du auf der Seite.',
      lead: 'die Unterlagen für {job} bei {company} sind auf deiner Bewerbungsseite bereit. Prüfe Adresse und Frist, sende den Umschlag und bestätige es dort.',
    },
    questionsReminder: {
      subject: 'Erinnerung: Erledige die Anfrage für {job}', hero: 'Antworten oder Dokumente fehlen',
      preheader: 'Erledige die Anfrage auf deiner Bewerbungsseite.',
      lead: 'für die Papierunterlagen zu {job} bei {company} fehlen noch Antworten oder Dokumente. Öffne die Seite und erledige die Anfrage dort; sende keine Dokumente per E-Mail.',
    },
    action: {
      subject: 'Erledige einen Schritt für deine Bewerbung auf {job}', hero: 'Dein Schritt ist nötig',
      preheader: 'Öffne die Seite, um zu sehen, was fehlt.',
      lead: 'für deine Bewerbung auf {job} bei {company} brauchen wir noch eine Antwort. Öffne die Seite und erledige den angezeigten Schritt dort.',
    },
  },
  fr: {
    review: {
      subject: 'Relisez la candidature papier pour {job}', hero: 'Votre candidature papier est prête à relire',
      preheader: 'Répondez aux demandes sur la page ; l’enveloppe ne sera pas envoyée automatiquement.',
      heldPreheader: 'Complétez {count} réponses ou demandes de documents sur la page.',
      lead: 'j’ai préparé un projet pour {job} chez {company}. Ouvrez la page pour le relire et répondre aux demandes de documents au même endroit ; après votre approbation, les documents et les instructions postales y seront disponibles.',
      auto: 'Veuillez préparer ou approuver la candidature avant {deadline}. Sans action de votre part, les documents et les instructions seront disponibles sur la page, mais l’enveloppe ne sera pas envoyée automatiquement.',
      held: 'Quelques réponses ou documents ({count}) sont nécessaires avant de préparer le dossier. Complétez la demande sur la page de candidature ; n’envoyez pas de documents par e-mail.',
    },
    reminder: {
      subject: 'Rappel : relisez les documents pour {job}', hero: 'Votre candidature papier vous attend',
      preheader: 'Ouvrez la page ; le courrier ne part pas automatiquement.',
      lead: 'votre candidature pour {job} chez {company} attend votre relecture. Complétez les demandes sur la page ; les documents et les instructions d’envoi s’y trouvent. L’enveloppe ne sera pas envoyée automatiquement {deadline}.',
    },
    handoff: {
      subject: 'Documents et instructions postales pour {job}', hero: 'Préparez et envoyez votre candidature',
      preheader: 'Ouvrez la page pour les fichiers et l’adresse postale.',
      lead: 'les documents pour votre candidature à {job} chez {company} sont disponibles sur la page sécurisée. Ouvrez-la pour vérifier la liste, imprimer les documents nécessaires et lire le destinataire, le délai et les instructions.',
      steps: ['ouvrez la page de candidature ;', 'téléchargez et imprimez les documents indiqués ;', 'ajoutez les originaux ou formulaires que la page demande de préparer sur papier ;', 'envoyez l’enveloppe à l’adresse indiquée, puis confirmez l’envoi sur la page.'],
      after: 'La candidature papier est marquée comme envoyée uniquement après votre confirmation sur la page.',
    },
    handoffReminder: {
      subject: 'Rappel : terminez l’envoi de votre candidature pour {job}', hero: 'Votre enveloppe attend son envoi',
      preheader: 'Les documents, le destinataire et les instructions sont sur la page.',
      lead: 'les documents pour {job} chez {company} sont prêts sur votre page de candidature. Vérifiez l’adresse et le délai, envoyez l’enveloppe puis confirmez-le sur la page.',
    },
    questionsReminder: {
      subject: 'Rappel : complétez la demande pour {job}', hero: 'Des réponses ou documents manquent',
      preheader: 'Complétez la demande sur votre page de candidature.',
      lead: 'quelques réponses ou documents sont encore nécessaires pour préparer le dossier papier de {job} chez {company}. Ouvrez la page et complétez la demande à cet endroit ; n’envoyez pas de documents par e-mail.',
    },
    action: {
      subject: 'Complétez une étape pour votre candidature à {job}', hero: 'Une étape est nécessaire',
      preheader: 'Ouvrez la page pour voir ce qui manque.',
      lead: 'votre candidature pour {job} chez {company} nécessite une réponse de votre part. Ouvrez la page et complétez l’étape demandée à cet endroit.',
    },
  },
};

const OWNER_FLAG_LABELS = {
  fact_check: 'nei testi ci sono numeri, date o contatti che non compaiono nel CV o nell’annuncio',
  no_posting: 'il testo dell’annuncio non è stato recuperato',
  channel_unknown: 'non è chiaro come candidarsi (nessun link o indirizzo valido)',
  legitimacy: 'l’annuncio ha più segnali di posizione fantasma (vecchio, generico o contraddittorio): verifica prima di inviare',
};

const TAKEOVER_REASONS = {
  draft_failed: 'la bozza non è stata generata (errore del runner o di Codex)',
  runner_timeout: 'il runner non ha dato notizie per due volte di seguito',
  max_rounds: 'il candidato ha rifiutato la bozza per 3 volte',
  posting_closed: 'l’annuncio risulta chiuso: rimborso automatico avviato (se non riesce ricevi un secondo avviso)',
  // Owner decision 2026-11-11 (Terms 6.5, mandate v3 or a concierge application): nothing is refunded once the
  // process started. Only a closure without the posting's own proof, or a send that may have left, reaches her.
  posting_closed_after_start: 'l’annuncio risulta chiuso secondo una nostra lettura (non c’è la prova della pagina, dell’ATS o del datore) oppure un invio potrebbe essere partito: NESSUN rimborso automatico, perché per i Termini accettati dal candidato (punto 6.5) dopo l’avvio del processo l’importo non è rimborsabile. Verifica l’annuncio e decidi dalla coda come chiudere l’ordine',
  // Terms 6.5: no automatic refund when the round waited for the candidate (assistedApplicationFlow.js).
  posting_closed_waited: 'l’annuncio risulta chiuso, e in questo giro la candidatura ha atteso documenti o risposte del candidato: NESSUN rimborso automatico. Per i Termini (punto 6.5) un annuncio ritirato durante quell’attesa non è rimborsato. Decidi tu come chiudere l’ordine e scrivi al candidato; se l’annuncio era già chiuso prima dell’attesa, rimborsa dalla coda',
  refund_failed: 'il rimborso automatico non è riuscito: va fatto a mano dalla coda (il candidato non ha ancora ricevuto l’email di rimborso)',
  submit_failed: 'l’invio non è riuscito',
};

// The runner's error codes (scripts/assisted-application), in words.
const RUNNER_ERRORS = [
  [/^cv_unavailable/, 'il CV non si scarica dallo Storage'],
  [/^cv_unreadable/, 'dal CV non si ricava testo leggibile (scansione, foto o file protetto)'],
  [/^attachments_too_large/, 'i documenti insieme superano la dimensione che le caselle email dei datori accettano'],
  [/^document_not_accepted/, 'il portale non accetta il formato di un documento del candidato e non siamo riusciti a convertirlo'],
  [/^documents_empty$/, 'Codex ha restituito una lettera o un’email vuota'],
  [/^draft_missing_for_round$/, 'manca la bozza del round approvato'],
  [/^fact_check_not_acknowledged$/, 'i testi richiedono una correzione automatica dei fatti'],
  [/^fact_repair_failed$/, 'la correzione automatica dei testi non è riuscita'],
  [/^email_failed$/, 'nessun provider ha accettato l’email al datore'],
  [/^email_ambiguous$/, 'non è certo che l’email al datore sia partita: controlla prima di reinviarla'],
  [/^portal_ambiguous$/, 'non è certo che il portale abbia ricevuto la candidatura: controlla prima di reinviarla'],
  // JOIN run 36846326334: the portal's own message after the final click.
  [/^portal_refused$/, 'il portale ha risposto che non è riuscito a inviare la candidatura (spesso per il suo controllo anti-robot): NON è partita'],
  // JOIN, giro di prova 2026-10-01: the page stayed on the send button, invisible reCAPTCHA v3 on the portal.
  [/^portal_antibot_ambiguous$/,'dopo il clic finale la pagina del portale non è cambiata e il portale usa un controllo anti-robot invisibile (reCAPTCHA): molto probabilmente la candidatura NON è arrivata. Controlla sul portale e, se manca, completala tu: il robot non la reinvia'],
  [/^portal_validation$/, 'il portale ha rifiutato i dati del modulo'],
  // The runner keeps what leaves next to the order before sending (submit.mjs).
  [/^sent_files_not_stored$/, 'lo Storage non ha salvato i file della candidatura, quindi l’email NON è partita'],
  [/^sent_attempt_not_stored$/, 'la bozza non ha registrato il tentativo d’invio, quindi la candidatura NON è partita'],
];
const STAGE_LABELS = { draft: 'la bozza non è stata generata', submit: 'l’invio non è riuscito' };
// Why the portal runner stopped (scripts/assisted-application/lib/portal/portal.mjs).
const PORTAL_STOPS = {
  captcha: 'il portale ha chiesto un controllo anti-robot (CAPTCHA), che il robot non aggira',
  captcha_provider_unavailable: 'il controllo anti-robot non è stato risolto dal runner',
  account: 'il portale chiede di creare o verificare un account e il robot non ci è riuscito',
  rejected: 'il portale ha rifiutato l’invio automatico',
  application_region_unsupported: 'il portale ha bloccato le candidature dalla regione della connessione del runner (geolocalizza l’indirizzo IP del runner, non il candidato)',
  portal_rate_limited: 'il portale ha limitato temporaneamente le richieste (HTTP 429): nulla è stato inviato',
  account_busy: 'un’altra candidatura dello stesso candidato sta usando il suo account su questo portale: il robot riprova più tardi',
  swiss_runner_offline: 'il portale accetta solo connessioni svizzere e nessun runner svizzero attivo ha preso la run',
  portal_needs_candidate: 'il robot non è riuscito a completare una pagina del portale',
  posting_mismatch: 'il modulo aperto dal link non nomina né l’azienda né il ruolo dell’annuncio: il robot non compila un modulo che potrebbe essere di un altro posto (se lo screenshot mostra quello giusto, «Riprova l’invio automatico» va avanti)',
  whatsapp: 'il datore accetta candidature solo via WhatsApp (PastaHR, gli apprendistati Coop): la chat parte dal telefono del candidato e nessun robot può inviarla',
};
// What to do when the stop says more than "complete it on the portal".
// whatsapp (#11161): a retry completes the order when the channel has a PastaHR https link (the
// candidate gets it by e-mail, with the steps); any other WhatsApp channel stops here again.
const PORTAL_STOP_HINTS = {
  account_busy: 'Il candidato non deve fare nulla e non è partito nulla: il robot riprova da solo (5 minuti, poi 30 minuti, poi 2 ore) appena l’altra candidatura libera l’account. Non serve inviare a mano né premere «Riprova l’invio automatico».',
  application_region_unsupported: 'Il candidato non deve fare nulla e non è partito nulla: la run si è fermata sulla pagina dell’annuncio, prima del modulo. Il blocco dipende dall’indirizzo IP del runner, quindi da ora l’ordine parte solo dal runner svizzero e riproviamo automaticamente da lì. Per chiudere subito, dalla coda premi «Compila con l’estensione» da una connessione svizzera.',
  captcha: 'Il candidato non deve fare nulla. Dalla coda premi «Compila con l’estensione»: si apre il portale con link, risposte e documenti già pronti. Se compare il CAPTCHA, risolvilo tu nella scheda e premi tu il pulsante d’invio; l’estensione non risolve i CAPTCHA e non invia da sola.',
  captcha_provider_unavailable: 'Il candidato non deve fare nulla. Dalla coda premi «Compila con l’estensione»: si apre il portale con link, risposte e documenti già pronti. Se compare il CAPTCHA, risolvilo tu nella scheda e premi tu il pulsante d’invio; l’estensione non risolve i CAPTCHA e non invia da sola.',
  whatsapp: 'Non c’è un modulo da compilare: il candidato deve completare la candidatura nella chat WhatsApp del datore, dal suo telefono. Se il canale ha un link PastaHR (https), dalla coda «Riprova l’invio automatico» chiude l’ordine: il candidato riceve per email il link e i passaggi. Altrimenti premi «Affida al candidato»: riceve il link WhatsApp, le risposte già pronte e i documenti, e conferma quando ha inviato.',
};
const PORTAL_HINT = 'Il candidato non deve fare nulla. Dalla coda completa tu l’invio sul portale (link, risposte e documenti sono nel pannello) e segnala la candidatura come inviata, oppure premi «Riprova l’invio automatico».';
const STAGE_HINTS = {
  draft: 'Dalla coda «Rigenera» o «Riprendi automazione» rifà la bozza nello stesso giro: il candidato non perde nessuno dei suoi giri.',
  submit: 'Controlla dalla coda se la candidatura è arrivata al datore prima di inviarla di nuovo.',
};
// What to do next when the runner's error says more than its stage. A refusal
// in words is not ambiguous: nothing to check, and on an anti-robot portal a
// new automatic send is refused again (JOIN, runs 36846326334 and 36859479435).
// The candidate paid for the sending: Valerie completes it, never the candidate
// (owner decision 2026-10-01).
const RUNNER_HINTS = {
  portal_refused: 'Non serve controllare il portale. Su un portale con controllo anti-robot (come JOIN) un nuovo invio automatico di solito viene rifiutato di nuovo: completala tu sul portale (link, risposte e documenti sono nel pannello) e poi premi «Segna come inviata».',
  portal_antibot_ambiguous: 'Il candidato non deve fare nulla. L’esito dell’invio è incerto: controlla prima se la candidatura è già arrivata, senza reinviarla. Se manca, dalla coda premi «Compila con l’estensione»: l’estensione prepara il modulo; risolvi tu il CAPTCHA nella scheda e invia dopo aver verificato il contenuto.',
  // The gate is run again right before sending: nothing left, there is nothing to check at the employer.
  fact_check_not_acknowledged: 'Non è partito nulla. L’automazione riscrive i passaggi non verificati e ripropone la bozza al candidato; non serve controllare i fatti a mano.',
  fact_repair_failed: 'Non è partito nulla. La correzione automatica dei testi ha esaurito i tentativi: serve una verifica tecnica del generatore. Non confermare fatti non supportati.',
  cv_unreadable: 'Il file è salvato e lo apri dalla scheda dell’ordine. Il candidato ha ricevuto un’email che gli chiede un’altra versione: appena la carica, l’automazione riparte da sola. Se il CV lo leggi tu, puoi anche caricare dalla scheda un PDF con il testo.',
  attachments_too_large: 'Non è partito nulla e nessun documento è stato tolto. Apri i documenti dalla scheda: riducili e ricaricali, oppure invia tu la candidatura.',
  document_not_accepted: 'Non è partito nulla e il documento resta nella scheda. Convertilo e ricaricalo, oppure completa tu l’invio sul portale.',
  // The files are kept before the send is claimed: nothing left either.
  sent_files_not_stored: 'Non è partito nulla e non c’è niente da controllare presso il datore: «Riprova l’invio automatico».',
  sent_attempt_not_stored: 'Non è partito nulla e non c’è niente da controllare presso il datore: «Riprova l’invio automatico».',
};

/**
 * Why the flow stopped, for Valerie: the step, the cause in words, how many
 * runs were tried; the runner's own message only as a technical detail.
 * @param {{reason?:string, stage?:string, attempts?:number, portalAutoRetryAt?:number}} vars
 * @returns {{reason:string, hint:string, detail:string}}
 */
export function describeTakeover({ reason, stage, attempts, portalAutoRetryAt }) {
  const raw = String(reason || '').trim();
  const stop = portalStopContract(reason);
  const normalizedReason = stop.normalized;
  // The order leaves only from the Swiss runner (assistedApplicationSwissRunner.js), and none took the run.
  if (normalizedReason === 'swiss_runner_offline' || normalizedReason === 'portal:swiss_runner_offline') {
    const retry = Number(portalAutoRetryAt) > 0
      ? ` La rimettiamo in coda per il runner svizzero ${formatDeadline(portalAutoRetryAt, 'it')}, senza passare da GitHub.`
      : ' Riaccodala dalla coda («Riprova l’invio automatico», o «Riprendi automazione» per una bozza) quando il runner è di nuovo attivo.';
    return {
      reason: `${STAGE_LABELS[stage] || 'il flusso automatico si è fermato'}: ${PORTAL_STOPS.swiss_runner_offline}`,
      hint: `Il candidato non deve fare nulla e non è partito nulla. Accendi il Mac con il runner svizzero (launch agent ch.frontaliere.swiss-runner, log in ~/Library/Logs/frontaliere/swiss-runner.log) e verifica che la sua uscita di rete sia svizzera.${retry}`,
      detail: '',
    };
  }
  if (stop.retryLane === 'rate_limit' && Number(portalAutoRetryAt) > 0) {
    return {
      reason: `l’invio sul portale si è fermato: ${PORTAL_STOPS.portal_rate_limited}`,
      hint: `Il candidato non deve fare nulla e non è partito nulla: il sito ha risposto «troppe richieste» alla pagina dell’annuncio e il robot ha smesso di navigare per non peggiorare il limite. Riproveremo automaticamente ${formatDeadline(portalAutoRetryAt, 'it')} (fino a tre tentativi a distanza crescente); al quarto «troppe richieste» di fila l’ordine passa a te.`,
      detail: '',
    };
  }
  if (stop.retryLane === 'transport' && Number(portalAutoRetryAt) > 0) {
    return {
      reason: normalizedReason === 'transport:codex_usage_limit' || normalizedReason === 'transport:codex_broker_unavailable'
        ? 'il servizio Codex AI ha raggiunto temporaneamente il limite d’uso o non era disponibile'
        : normalizedReason.startsWith('transport:') ? 'i provider email non hanno accettato l’invio'
          : normalizedReason === 'portal:account_busy' ? `l’invio sul portale è in attesa: ${PORTAL_STOPS.account_busy}`
            : normalizedReason === 'portal:application_region_unsupported' ? `l’invio sul portale si è fermato: ${PORTAL_STOPS.application_region_unsupported}`
            : 'la connessione al portale non è riuscita',
      hint: `La candidatura resta in coda. Riproveremo automaticamente ${formatDeadline(portalAutoRetryAt, 'it')} e i tentativi proseguiranno mentre l’annuncio è disponibile. Non serve intervenire sulla singola candidatura.`,
      detail: '',
    };
  }
  if (TAKEOVER_REASONS[normalizedReason]) return { reason: TAKEOVER_REASONS[normalizedReason], hint: '', detail: '' };
  if (normalizedReason.startsWith('portal:')) {
    const code = stop.code;
    const hint = code === 'portal_needs_candidate' && Number(portalAutoRetryAt) > 0
      ? `Il candidato non deve fare nulla. Riproveremo automaticamente ${formatDeadline(portalAutoRetryAt, 'it')}. Sono previsti al massimo due tentativi automatici; se il portale si ferma ancora, ti chiederemo di completare l’invio dalla coda.`
      : PORTAL_STOP_HINTS[code] || PORTAL_HINT;
    return { reason: `l’invio sul portale si è fermato: ${PORTAL_STOPS[code] || PORTAL_STOPS.portal_needs_candidate}`, hint, detail: '' };
  }
  const step = STAGE_LABELS[stage] || 'il flusso automatico si è fermato';
  const known = RUNNER_ERRORS.find(([pattern]) => pattern.test(normalizedReason));
  let cause = known?.[1] || '';
  if (!cause && isTransientRunError(normalizedReason)) {
    cause = stage === 'submit'
      ? 'Codex, la rete o il portale non hanno risposto in tempo'
      : 'Codex non ha risposto in tempo o non era raggiungibile';
  }
  const runs = Number(attempts) > 1 ? `, anche dopo ${Number(attempts)} tentativi automatici` : '';
  return {
    reason: cause ? `${step}: ${cause}${runs}` : `${step}${runs}`,
    // A code may carry a tail (`cv_unreadable:ocr`): the part before the colon has the hint.
    hint: RUNNER_HINTS[normalizedReason] || RUNNER_HINTS[String(normalizedReason).split(':')[0]] || STAGE_HINTS[stage] || '',
    detail: known ? '' : clean(raw, 300),
  };
}

/**
 * @param {string} kind candidate_review | candidate_reminder | candidate_handoff |
 *   candidate_handoff_reminder | candidate_action_needed | candidate_questions_reminder | candidate_posting_closed |
 *   candidate_posting_withdrawn | candidate_requirements_expired | candidate_requirements_expired_refunded |
 *   candidate_followup_review (vars.followupText, vars.days)
 * @param {{locale:string, name:string, job:string, company:string, jobUrl:string, reviewUrl:string,
 *   deadlineAt?:number, held?:boolean, fit?:'low'|'partial'|'far'|null, fitVia?:'answers'|'edit'|null,
 *   openQuestions?:number, reason?:string, price?:string, orderId:string, postalSubmission?:boolean,
 *   noRefundAfterStartConsent?:boolean, refundEndsAtStart?:boolean, payLater?:boolean,
 *   autologin?:{email:string, autologinCode:string}|null}} vars `autologin`: the candidate's own, for the ad and
 *   order links (never the token review link). `fit` and `fitVia` as fitNoticeWording
 *   (assistedApplicationFitNotice.js) gives them; production uses `noRefundAfterStartConsent` for accepted terms.
 *   `refundEndsAtStart` remains as a backwards-compatible alias for direct builder callers. `payLater`: the card is
 *   registered and nothing was charged («paga dopo»): every sentence about a refund becomes «non ti addebitiamo / non ti
 *   è stato addebitato nulla» (assistedApplicationPaymentCopy.js).
 */
export function buildCandidateAutomationEmail(kind, vars) {
  if (kind === 'candidate_handoff' && isCaptchaHandoffReason(vars.reason)) {
    throw new Error('captcha_requires_owner');
  }
  const locale = CANDIDATE_COPY[vars.locale] ? vars.locale : 'it';
  const copy = CANDIDATE_COPY[locale];
  const sectionBase = {
    candidate_review: copy.review,
    candidate_reminder: copy.reminder,
    candidate_handoff: copy.handoff,
    candidate_handoff_reminder: copy.handoffReminder,
    candidate_action_needed: copy.action,
    candidate_questions_reminder: copy.questionsReminder,
    candidate_posting_closed: copy.closed,
    candidate_posting_withdrawn: copy.withdrawn,
    candidate_requirements_expired: copy.expired,
    candidate_requirements_expired_refunded: copy.expiredRefunded,
    candidate_followup_review: copy.followup,
  }[kind];
  const payLaterCopy = vars.payLater === true ? PAY_LATER_COPY[locale] || PAY_LATER_COPY.it : null;
  const postalSection = sectionBase && vars.postalSubmission === true && POSTAL_COPY[locale]?.[kind]
    ? { ...sectionBase, ...POSTAL_COPY[locale][kind] }
    : sectionBase;
  // A closed ad or a 30-day wait never «refunds» a card that was not charged (the refund effect does not send these
  // for such an order): should one reach here, it says «nessun addebito».
  const section = payLaterCopy && kind === 'candidate_posting_closed' ? payLaterCopy.notCharged.postingClosed
    : payLaterCopy && kind === 'candidate_requirements_expired_refunded' ? payLaterCopy.notCharged.expired
      : postalSection;
  if (!section) throw new Error(`unknown_automation_email:${kind}`);
  const values = {
    job: clean(vars.job, 200) || '—',
    company: clean(vars.company, 200) || '—',
    deadline: formatDeadline(vars.deadlineAt, locale),
    count: String(vars.openQuestions || 0),
    reason: copy.reasons[vars.reason] || copy.reasons.portal_needs_candidate,
    // `price` is the order's own (the effect passes it); the default is the one-off price of a payment at checkout.
    price: vars.price || (payLaterCopy ? payLaterCopy.amountFallback
      : `${(ASSISTED_APPLICATION_PRICE_EUR_CENTS / 100).toFixed(2).replace('.', ',')} €`),
    days: String(vars.days || 7),
  };
  const greeting = copy.greeting(clean(vars.name, 80).split(' ')[0] || '');
  const html = [brandParagraph(esc(greeting)), brandParagraph(esc(fill(section.lead, values)))];
  const text = [greeting, fill(section.lead, values)];
  // Closed postings omit the job card and the review link.
  const postingGone = kind === 'candidate_posting_closed' || kind === 'candidate_posting_withdrawn'
    || kind === 'candidate_requirements_expired' || kind === 'candidate_requirements_expired_refunded';
  if (vars.job && !postingGone) {
    const jobUrl = buildAuthenticatedJobUrl(vars.jobUrl, vars.autologin);
    html.push(brandJobCard({ title: values.job, company: values.company, url: jobUrl || '', linkLabel: copy.jobLink }));
  }
  if (kind === 'candidate_review') {
    const clock = vars.held ? fill(section.held, values) : fill(section.auto, values);
    // Said before the button: the candidate opens the page knowing why it lists requirements. With
    // no questions on the page, the sentence points to the letter or to a new version instead.
    const fitKey = { low: 'fitLow', partial: 'fitPartial', far: 'fitFar' }[vars.fit];
    const fit = fitKey ? section[vars.fitVia === 'edit' ? `${fitKey}Edit` : fitKey] : '';
    html.push(brandCallout(`<strong>${esc(clock)}</strong>`), ...(fit ? [brandParagraph(esc(fit))] : []), brandButton(vars.reviewUrl, copy.reviewCta), brandParagraph(esc(section.feedbackNote)));
    text.push(clock, ...(fit ? [fit] : []), `${copy.reviewCta}: ${vars.reviewUrl}`, section.feedbackNote);
  } else if (kind === 'candidate_followup_review') {
    // The follow-up as the employer will read it, then the 12-hour clock.
    const followupText = String(vars.followupText || '').replace(/\r/g, '').replace(/\n{3,}/g, '\n\n').trim().slice(0, 2000);
    const quoted = esc(followupText).replace(/\n/g, '<br>');
    const clock = fill(section.auto, values);
    html.push(brandCallout(quoted), brandParagraph(`<strong>${esc(clock)}</strong>`), brandButton(vars.reviewUrl, section.cta));
    text.push(followupText, clock, `${section.cta}: ${vars.reviewUrl}`);
  } else if (kind === 'candidate_handoff') {
    html.push(brandChecklist(section.steps), brandButton(vars.reviewUrl, copy.openCta), brandFinePrint(esc(section.after)));
    text.push(section.steps.map((step, index) => `${index + 1}. ${step}`).join('\n'), `${copy.openCta}: ${vars.reviewUrl}`, section.after);
  } else if (kind === 'candidate_posting_withdrawn') {
    // The clause the candidate accepted: no refund once started under assisted or concierge v3, or the older
    // exception of a round that waited for them.
    const terms = payLaterCopy ? payLaterCopy.automation.withdrawnTerms
      : (vars.noRefundAfterStartConsent ?? vars.refundEndsAtStart) ? section.termsAfterStart : section.terms;
    html.push(brandFinePrint(esc(terms)));
    text.push(terms);
  } else if (kind === 'candidate_requirements_expired') {
    // Refunded only where the accepted Terms promise it: this one is the e-mail of an order that is not.
    const terms = payLaterCopy ? payLaterCopy.automation.expiredTerms : section.terms;
    html.push(brandFinePrint(esc(terms)));
    text.push(terms);
  } else if (!postingGone) {
    html.push(brandButton(vars.reviewUrl, kind === 'candidate_reminder' ? copy.reviewCta : copy.openCta));
    text.push(`${kind === 'candidate_reminder' ? copy.reviewCta : copy.openCta}: ${vars.reviewUrl}`);
  }
  // Whoever is awaited reads what the wait may cost them (Terms 6.5): the review held by questions or
  // documents, its reminders, and the portal waiting for an answer.
  const awaited = (kind === 'candidate_review' && vars.held) || kind === 'candidate_questions_reminder' || kind === 'candidate_action_needed';
  if (awaited) {
    const waitTerms = payLaterCopy ? payLaterCopy.automation.waitTerms : copy.waitTerms;
    html.push(brandFinePrint(esc(waitTerms)));
    text.push(waitTerms);
  }
  if (payLaterCopy && postingGone && vars.orderId) {
    const pageUrl = buildAuthenticatedOrderPageUrl(vars, vars.orderId, locale, vars.autologin);
    const cta = fill(payLaterCopy.chargeFailed.cta, values);
    html.push(brandButton(pageUrl, cta));
    text.push(`${cta}: ${pageUrl}`);
  }
  html.push(brandSignature(copy.signature, copy.signatureRole));
  text.push(copy.signature);
  const preheader = kind === 'candidate_review' && vars.held
    ? fill(section.heldPreheader, values)
    : fill(section.preheader, values);
  return {
    subject: clean(fill(section.subject, values), 180),
    html: renderBrandedEmail({
      locale,
      preheader,
      badge: copy.badge,
      heroTitle: fill(section.hero, values),
      heroSubtitle: `${values.job} — ${values.company}`,
      bodyHtml: html.join(''),
      footerLines: [`Ordine / Order: ${vars.orderId}`],
    }),
    text: text.join('\n\n'),
  };
}

// A text that says the page or a file did not work, in the four languages of the site. It only changes how the
// e-mail is headed: every text reaches the owner, recognised or not.
const TECHNICAL_HELP_RE = new RegExp([
  '(?<!\\p{L})(?:allegar|caricar|caricament)|non (?:riesc|funzion|carica|si (?:apre|carica))|aiut(?:o|atemi|arm)(?!\\p{L})',
  '(?<!\\p{L})upload|(?:can(?:not|[’\']t)|unable to|how (?:do|can) I) (?:attach|add|send|open|save)|(?:does|do|did)(?:n[’\']t| not) work|(?<!\\p{L})help(?!\\p{L})',
  'hoch(?:zu)?lad|hochgeladen|anhängen|funktioniert nicht|geht nicht|(?<!\\p{L})hilfe(?!\\p{L})',
  'télécharg|télévers|joindre|(?:marche|fonctionne) pas|(?<!\\p{L})aide(?!\\p{L})',
].join('|'), 'iu');

/** The candidate says they are stuck (a file, the page, an error) instead of asking for other words. */
export function asksForTechnicalHelp(text) {
  return TECHNICAL_HELP_RE.test(String(text || '').normalize('NFC'));
}

/**
 * @param {'owner_review'|'owner_takeover'|'owner_candidate_silent'|'owner_candidate_feedback'|'owner_posting_expired'|'owner_documents_left'} kind
 * @param {{job:string, company:string, orderId:string, deadlineAt?:number, flags?:string[], reason?:string,
 *   verdict?:string, summary?:string, channel?:string, candidateEmail?:string, days?:number, nudges?:number,
 *   portalAutoRetryAt?:number, noRefundAfterStartConsent?:boolean, refundEndsAtStart?:boolean,
 *   conciergeChild?:boolean}} vars
 *   `noRefundAfterStartConsent`: the candidate accepted Terms 6.5 of 2026-11-11; `conciergeChild` has no
 *   standalone payment, so any refund must be handled through its parent service. `refundEndsAtStart` remains as
 *   a backwards-compatible alias for direct builder callers.
 */
export function buildOwnerAutomationEmail(kind, vars) {
  const job = clean(vars.job, 200) || '—';
  const company = clean(vars.company, 200) || '—';
  const html = [];
  const text = [];
  let subject;
  let hero;
  if (kind === 'owner_review') {
    const held = (vars.flags || []).length > 0;
    subject = held ? `[Candidatura] Serve il tuo intervento: ${job} — ${company}` : `[Candidatura] Bozza pronta: ${job} — ${company}`;
    hero = held ? 'Bozza ferma: serve il tuo intervento' : 'Bozza pronta per la tua revisione';
    const lead = held
      ? 'La bozza AI è pronta ma NON parte da sola finché non intervieni:'
      : `La bozza AI è pronta. Se non intervieni, si approva da sola ${formatDeadline(vars.deadlineAt, 'it')} e passa al candidato per la sua approvazione (12 ore).`;
    html.push(brandParagraph(esc(lead)));
    text.push(lead);
    if (held) {
      const items = (vars.flags || []).map((flag) => OWNER_FLAG_LABELS[flag] || flag);
      html.push(brandChecklist(items));
      text.push(items.map((item) => `- ${item}`).join('\n'));
    }
    const facts = [`Verdetto: ${vars.verdict || '—'}`, `Canale: ${vars.channel || '—'}`];
    html.push(brandInfoCard('Sintesi', esc(vars.summary || '—')), brandParagraph(esc(facts.join(' · '))));
    text.push(`Sintesi: ${vars.summary || '—'}`, facts.join(' · '));
  } else if (kind === 'owner_takeover') {
    const retryPending = (isPortalNeedsCandidateHold(vars.reason)
      || isInfrastructureRetryHold({ heldBy: [String(vars.reason || '')] })
      || isRateLimitRetryHold({ heldBy: [String(vars.reason || '')] })) && Number(vars.portalAutoRetryAt) > 0;
    subject = retryPending
      ? `[Candidatura] Nuovo tentativo automatico previsto: ${job} — ${company}`
      : `[Candidatura] Presa in carico necessaria: ${job} — ${company}`;
    hero = retryPending ? 'Nuovo tentativo automatico pianificato' : 'Il flusso automatico si è fermato';
    const { reason, hint, detail } = describeTakeover(vars);
    html.push(brandParagraph(esc(`Motivo: ${reason}.`)));
    text.push(`Motivo: ${reason}.`);
    if (hint) {
      html.push(brandParagraph(esc(hint)));
      text.push(hint);
    }
    if (detail) {
      html.push(brandFinePrint(esc(`Dettaglio tecnico: ${detail}`)));
      text.push(`Dettaglio tecnico: ${detail}`);
    }
  } else if (kind === 'owner_documents_left') {
    const count = Number(vars.count) || 1;
    subject = `[Candidatura] Documenti da mandare a parte: ${job} — ${company}`;
    hero = 'Inviata, ma il portale non aveva posto per tutti i documenti';
    const lead = count === 1
      ? 'La candidatura è partita. Un documento del candidato non è stato caricato, perché nel modulo del portale non c’era un campo adatto.'
      : `La candidatura è partita. ${count} file del candidato non sono stati caricati, perché nel modulo del portale non c’era un campo adatto.`;
    const next = 'Li trovi nella scheda dell’ordine, alla voce «Dopo l’invio». Se servono al datore, mandali tu o scrivi al candidato.';
    html.push(brandParagraph(esc(lead)), brandParagraph(esc(next)));
    text.push(lead, next);
  } else if (kind === 'owner_candidate_silent') {
    subject = `[Candidatura] Il candidato non risponde: ${job} — ${company}`;
    hero = 'Il candidato non ha ancora risposto';
    const lead = `Da ${Number(vars.days) || 5} giorni la candidatura aspetta risposte che solo il candidato può dare, e ha già ricevuto ${Number(vars.nudges) || 2} promemoria. Senza quelle risposte non parte nulla: puoi scrivergli (l’indirizzo è qui sotto) o decidere dalla coda come chiudere l’ordine.`;
    html.push(brandParagraph(esc(lead)));
    text.push(lead);
    // The address in the HTML too: the lead points to it (review of #10803).
    const email = clean(vars.candidateEmail, 200);
    if (email) html.push(brandParagraph(`Candidato: <a href="mailto:${esc(email)}">${esc(email)}</a>`));
  } else if (kind === 'owner_candidate_feedback') {
    const help = asksForTechnicalHelp(vars.feedback);
    subject = help
      ? `[Candidatura] Il candidato chiede aiuto: ${job} — ${company}`
      : `[Candidatura] Il candidato ha chiesto modifiche: ${job} — ${company}`;
    hero = help ? 'Il candidato chiede aiuto' : 'Il candidato ha chiesto modifiche';
    const lead = `Ha rimandato indietro la versione ${Number(vars.feedbackRound) || 1} e ha scritto il testo qui sotto.${vars.regenerating ? ' La nuova versione è già in preparazione.' : ''}`;
    const next = help
      ? 'Sembra un problema con la pagina o con un file, che una nuova versione non risolve: rispondi alla persona.'
      : 'Se descrive un problema con la pagina o con un file, una nuova versione non lo risolve: rispondi alla persona.';
    html.push(brandParagraph(esc(lead)), brandInfoCard('Che cosa ha scritto', esc(vars.feedback || '—').replace(/\n/g, '<br>')), brandParagraph(esc(next)));
    text.push(lead, String(vars.feedback || '—'), next);
    const email = clean(vars.candidateEmail, 200);
    if (email) html.push(brandParagraph(`Candidato: <a href="mailto:${esc(email)}">${esc(email)}</a>`));
  } else if (kind === 'owner_posting_expired') {
    // The ad closed while the candidate was awaited (owner decision 2026-10-08): no reminder went out.
    subject = `[Candidatura] Annuncio chiuso durante l’attesa del candidato: ${job} — ${company}`;
    hero = 'L’annuncio risulta chiuso: solleciti sospesi';
    const lead = 'Prima di sollecitare il candidato ho controllato l’annuncio: risulta chiuso o ritirato. Il sollecito NON è partito e non ne partiranno altri, perché la candidatura non potrebbe più essere inviata; anche l’approvazione automatica dopo 12 ore è sospesa. L’ordine resta in attesa e non è stato rimborsato nulla: verifica l’annuncio e decidi dalla coda come chiuderlo.';
    // The candidate's accepted mandate governs the legal wording. A concierge child has no standalone payment;
    // never direct the owner to the child-order refund button, whatever version the parent accepted.
    const noRefundAfterStartConsent = vars.noRefundAfterStartConsent ?? vars.refundEndsAtStart;
    const owed = vars.conciergeChild
      ? noRefundAfterStartConsent
        ? 'Per i Termini concierge accettati (punto 6.5), una volta avviata la preparazione l’importo non è rimborsabile, anche se l’annuncio viene chiuso o ritirato. Questa candidatura è coperta dal servizio concierge e non ha un pagamento autonomo: non usare il pulsante rimborso della candidatura; verifica il servizio padre prima di intervenire.'
        : 'Questa candidatura è coperta dal servizio concierge e non ha un pagamento autonomo. Il mandato accettato è precedente ai Termini concierge del 2026-11-11: verifica il servizio padre e le condizioni accettate prima di intervenire; non usare il pulsante rimborso della candidatura.'
      : noRefundAfterStartConsent
        ? 'Per i Termini accettati dal candidato (punto 6.5) dopo l’avvio del processo l’importo non è rimborsabile, nemmeno se l’annuncio è stato chiuso o ritirato: non rimborsare.'
        : 'Per i Termini (punto 6.5) un annuncio ritirato mentre aspettiamo documenti o risposte del candidato non è rimborsato. Se invece era già chiuso prima che glieli chiedessimo, rimborsa dalla coda.';
    html.push(brandParagraph(esc(lead)), brandParagraph(esc(owed)));
    text.push(lead, owed);
    const email = clean(vars.candidateEmail, 200);
    if (email) html.push(brandParagraph(`Candidato: <a href="mailto:${esc(email)}">${esc(email)}</a>`));
  } else {
    throw new Error(`unknown_owner_automation_email:${kind}`);
  }
  html.push(brandJobCard({ title: job, company, url: '', linkLabel: '' }), brandSectionLabel('Coda candidature'), brandButton(ADMIN_QUEUE_URL, 'Apri la coda'));
  text.push(`${job} — ${company}`, `Coda: ${ADMIN_QUEUE_URL}`);
  if (vars.candidateEmail) text.push(`Candidato: ${vars.candidateEmail}`);
  return {
    subject: clean(subject, 180),
    html: renderBrandedEmail({
      locale: 'it',
      preheader: hero,
      badge: 'Candidatura assistita · automazione',
      heroTitle: hero,
      heroSubtitle: `${job} — ${company}`,
      bodyHtml: html.join(''),
      footerLines: [`Ordine: ${vars.orderId}`],
    }),
    text: text.join('\n\n'),
  };
}
