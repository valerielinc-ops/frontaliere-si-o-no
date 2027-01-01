/**
 * Compila candidatura — the page engine of the owner's fill extension.
 *
 * Owner decision 2026-10-01: when a portal refuses the robot (JOIN's
 * invisible reCAPTCHA), Valerie sends the application from her own browser.
 * This engine types what the portal runner would have typed — the fill kit
 * (functions/src/assistedApplicationFillKit.js): first the answers the runner
 * put on this very portal, worded as the portal asks, then the candidate's
 * identity, birth date and documents — and moves through the steps with the
 * portal's own "next" buttons.
 *
 * It never presses a send button. SUBMIT_RE marks the final one, which the
 * extension only highlights: the human click is what makes the application
 * Valerie's and not a robot's, the very thing an anti-bot check asks.
 *
 * The patterns are the runner's (lib/portal/fill.mjs, portal.mjs, agent.mjs);
 * tests/assisted-application-fill-extension.test.ts fails when they drift.
 * A classic script (no import/export): the extension injects it before
 * content.js, which reads `globalThis.CompilaCandidatura`.
 */
(function (root) {
  'use strict';

  const NEXT_RE = /^(next|continue|weiter|avanti|continua|prosegui|suivant|continuer|nächst(?:e(?:r|s|n)?(?:\s+schritt)?)|save and continue|speichern und weiter|salva e continua|enregistrer et continuer|sauvegarder et continuer|guardar y continuar|proceed)\b/i;
  const SUBMIT_RE = /(submit|send application|apply now|^apply(?:\s+(?:now|online))?(?:\s+(?:for|to)\s+(?:this\s+)?(?:job|role|position|vacancy))?\W*$|^confirm and (apply|send|submit)\W*$|absenden|^senden$|^abschicken$|bewerbung (absenden|senden|abschicken|einreichen)|jetzt bewerben|^bewirb\s+dich(?:\s+jetzt)?(?:\s+(?:auf|für)\s+(?:diese[ns]?\s+)?(?:stelle|job|position))?\W*$|^(?:(?:auf|für)\s+(?:diese[ns]?\s+)?(?:stelle|job|position)\s+)?bewerben(?:\s+(?:auf|für)\s+(?:diese[ns]?\s+)?(?:stelle|job|position))?\W*$|^bestätigen und (bewerben|absenden|senden)\W*$|invia( la)? candidatura|^invia(?:re)?$|inoltra( la)? candidatura|^inoltra(?:re)?$|^candidati(?:\s+(?:ora|(?:per|a)\s+quest[ao]\s+(?:posizione|offerta|annuncio|lavoro)))?\W*$|^applica(?:\s+(?:ora|(?:per|a)\s+quest[ao]\s+(?:posizione|offerta|annuncio|lavoro)))?\W*$|^conferma e (applica|invia|inoltra|candidati)\W*$|envoyer( ma)? candidature|^envoyer$|(?<!continuer\s+[àa]\s+)\bpostuler\b|soumettre|^confirmer et (postuler|envoyer)\W*$)/i;
  const PLAIN_FINAL_RE = /(submit application|send application|bewerbung (absenden|senden|abschicken|einreichen)|invia( la)? candidatura|^inviare$|inoltra( la)? candidatura|^inoltra(?:re)?$|^conferma e (?:applica|invia|inoltra|candidati)\W*$|envoyer( ma)? candidature)/i;
  // Cippà labels the human's final action «Invia CV». Keep this recognition in
  // the owner extension: the shared runner regex also authorizes its click.
  const OWNER_EXTENSION_FINAL_RE = /^invia (?:il )?cv$/i;
  const FILE_UPLOAD_RE = /\b(attach|upload|choose|carica|allega|scegli|seleziona)\b/i;
  const FILE_BROWSE_RE = /\bbrowse\b/i;
  const START_DATE_AVAILABILITY_RE = /\b(earliest available|start date|available from|notice period|preavviso|data di inizio|data d entrata|date de debut|date d entree|eintritt|verfugbar ab)\b/i;
  const WORK_SCHEDULE_ONLY_RE = /^(full[ -]?time|part[ -]?time|full[ -]?time\/part[ -]?time|tempo pieno|tempo parziale|a tempo pieno|a tempo parziale|vollzeit|teilzeit|temps plein|temps partiel)$/i;
  const CONFIRM_RE = /(thank you (very much |so much )?for (your )?(?:application|applying)\b|many thanks for (your )?(?:application|applying)\b|thanks for applying|application (has been )?(received|submitted|sent)|we have received your application\b|you have successfully (?:applied|submitted (?:your )?application|sent (?:your )?application)|vielen dank für (ihre|deine) bewerbung|wir haben (ihre|deine) unterlagen erhalten|(ihre|deine) bewerbung (?:auf das stellenangebot (?:(?!\bwurde\b)[^.!?\r\n]){1,240} )?(ist )?(eingegangen|erhalten|wurde (erfolgreich )?(übermittelt|gesendet|eingereicht))|(?<=(?:^|[\n.!?✓✔✅])[\s"'«»“”‘’✓✔✅\uD800-\uDFFF,|·•›-]*(?:(?:home(?:page)?|pagina iniziale|pagina principale|(?:vai|passa|salta) al contenuto(?: principale)?|startseite|zum (?:haupt)?inhalt(?: springen)?|candidatura|bewerbung)(?:[\s,|·•›-]+(?:home(?:page)?|pagina iniziale|pagina principale|(?:vai|passa|salta) al contenuto(?: principale)?|startseite|zum (?:haupt)?inhalt(?: springen)?|candidatura|bewerbung)){0,2}|(?:grazie|perfetto|complimenti|congratulazioni|fatto|ottimo|danke|vielen dank|herzlichen glückwunsch|gratulation)(?:\s+[A-Za-zÀ-ÖØ-öø-ÿ]+){0,2}\s*[,.!])?[\s"'«»“”‘’✓✔✅\uD800-\uDFFF,|·•›-]*)(?:ihre|deine) bewerbung wurde (?:erfolgreich )?(?:abgeschickt|abgesendet|versendet)\b(?![^.!?\n]*\?)|\b(sie haben sich|du hast dich) erfolgreich (auf [^.]{0,80} )?beworben|\bdu hast deine bewerbung erfolgreich (?:abgesendet|abgeschickt|gesendet|eingereicht|übermittelt)|grazie per (?:(?:la tua|la sua) candidatura\b|aver inviato (?:(?:la|la tua|la sua) )?candidatura\b|esserti candidat[oa]\b)|(?:la|ti|vi) ringraziamo per (?:la|l['’])\s*(?:(?:sua|tua|vostra)\s+)?candidatur\w*|candidatura (è stata )?(inviata|ricevuta)|abbiamo ricevuto (?:la )?(?:tua|sua|vostra) candidatura\b|(?:la|l['’])\s*(?:tua|sua|vostra) candidatura (?:è stata )?(?:correttamente )?(?:inoltrata|ricevuta|inviata)|(?<=(?:^|[\n.!?✓✔✅])[\s"'«»“”‘’✓✔✅\uD800-\uDFFF,|·•›-]*(?:(?:home(?:page)?|pagina iniziale|pagina principale|(?:vai|passa|salta) al contenuto(?: principale)?|startseite|zum (?:haupt)?inhalt(?: springen)?|candidatura|bewerbung)(?:[\s,|·•›-]+(?:home(?:page)?|pagina iniziale|pagina principale|(?:vai|passa|salta) al contenuto(?: principale)?|startseite|zum (?:haupt)?inhalt(?: springen)?|candidatura|bewerbung)){0,2}|(?:grazie|perfetto|complimenti|congratulazioni|fatto|ottimo|danke|vielen dank|herzlichen glückwunsch|gratulation)(?:\s+[A-Za-zÀ-ÖØ-öø-ÿ]+){0,2}\s*[,.!])?[\s"'«»“”‘’✓✔✅\uD800-\uDFFF,|·•›-]*)la (?:tua|sua|vostra) domanda (?:è|e['’]) stata (?:correttamente |con successo )?(?:inviata|inoltrata|ricevuta|trasmessa)\b(?![^.!?\n]*\?)|ti sei candidat[oa] con successo|(?:hai|avete) inviato con successo (?:la )?(?:tua |vostra )?candidatura|merci pour votre candidature|votre candidature a (bien )?été (envoyée|reçue|transmise)|vous avez postulé avec succès|vous avez envoyé (?:votre )?candidature avec succès)/i;
  const REFUSED_RE = /(non siamo riusciti a inviare la (tua|sua) candidatura|impossibile inviare la candidatura|we (couldn['’]?t|could not|were unable to) (submit|send) your application|your application could not be (submitted|sent)|(ihre|deine) bewerbung konnte nicht (gesendet|übermittelt|abgeschickt) werden|wir konnten (ihre|deine) bewerbung nicht (senden|übermitteln)|nous n['’]avons pas pu (envoyer|transmettre) votre candidature|votre candidature n['’]a pas pu être (envoyée|transmise))/i;
  const { APPLY_RE, APPLY_LATER_RE, startsApplication, preferredDocumentControls, isNonCvDocumentLabel, residenceFieldRole, isOtherPartyCaption, isPhoneSecondaryCaption, mentionsResidenceFieldRole, isIdentityEmailCaption, hasResidencePurpose, hasTelephonePurpose, hasAddressContextOwnership, hasConsentContradiction, isApplicationDataProcessingConsent, minimumDataRetentionOption, isPrivacyReviewAcknowledgment, privacyReviewAcknowledgmentShape, privacySemanticIdentifiers, isOptionalPurpose } = root.AssistedApplyControls;
  const NOT_ADVANCE_RE = /(\bback\b|zurück|indietro|précédent|retour|cancel|abbrechen|annulla|annuler|\bclose\b|\bschlie(ß|ss)en\b|\bchiudi\b|\bfermer\b|\bsign (in|up|out)\b|\bsign\b|log ?in|log ?out|anmeld|abmeld|accedi|\besci\b|connexion|regist|konto|account|delete|löschen|elimina|supprimer)/i;
  const COOKIE_REJECT_RE = /^(ablehnen|alle( cookies)? ablehnen|nur (notwendige|erforderliche|essentielle)( cookies)?|reject( all| optional)?( cookies)?|decline( all| optional)?( cookies)?|(?:only\s+(?:necessary|essential)(?:\s+cookies?)?|(?:necessary|essential)(?:\s+cookies?)?\s+only|(?:strictly\s+)?(?:necessary|essential)\s+cookies?)|rifiuta( tutti| tutto)?( (?:i )?cookie)?|solo (?:i )?(?:cookie )?(?:necessari|essenziali)|refuser( tout| (?:les|tous les) cookies)?|tout refuser|uniquement (?:les cookies )?essentiels|continuer sans accepter)$/i;
  const COOKIE_CUSTOMIZE_RE = /^(?:customi[sz]e cookies|cookie[- ](?:settings|preferences|options)|manage cookies|modify cookie preferences|cookie[- ]einstellungen(?: (?:ändern|bearbeiten))?|einstellungen (?:für )?cookies?|cookies? (?:anpassen|verwalten)|(?:impostazioni|preferenze) (?:dei )?cookies?|gestisci (?:le )?(?:impostazioni|preferenze) (?:dei )?cookies?|personalizza (?:i )?cookies?|(?:paramètres?|préférences?) (?:des )?cookies?|gérer (?:les )?cookies?|modifier (?:les )?(?:paramètres?|préférences?) (?:des )?cookies?|cookie[- ]?(?:instellingen|voorkeuren)|cookies? beheren)$/i;
  const COOKIE_MANAGE_CONSENT_RE = /^manage consent$/i;
  const COOKIE_WORD_RE = /\bcookies?\b/i;
  const COOKIE_MARKER_RE = /cookies?|consent|onetrust|usercentrics|didomi|trustarc/i;
  // A generic banner/modal marker is not a cookie manager. The bare
  // Yellowshark label needs a cookie-specific live surface and cookie copy;
  // `cookie-consent` stays excluded because application privacy sections use it.
  const COOKIE_MANAGER_SURFACE_RE = /\b(?:cookie[-_ ]?(?:banner|manager|policy|settings?|preferences?|notice|overlay|modal|dialog)|consent[-_ ]?manager|(?:onetrust|usercentrics|didomi|trustarc|cookiebot|quantcast|complianz|cmplz|iubenda|sourcepoint|cmpbox|sp_message|cky[-_ ]?consent|cookie[-_ ]?script))\b/i;
  // `cookie-consent` is also used for application privacy copy; the marker
  // alone is not evidence that a live cookie manager is covering the page.
  const COOKIE_ACTIVE_SURFACE_RE = /\b(?:banner|notice|overlay|modal|dialog)\b|\bcookie[-_ ]?(?:policy|manager)\b/i;
  // The portal waits for the address to be verified (JOIN after the send
  // click: «Completare la domanda — Verificare l'indirizzo e-mail»).
  const VERIFY_RE = /(verifica(re)? (il tuo |l['’])?indirizzo e-?mail|conferma(re)? (il tuo |l['’])?indirizzo e-?mail|verify your (e-?mail|email address)|confirm your (e-?mail|email address)|check your (e-?mail|inbox)|e-?mail-?adresse (bestätigen|verifizieren)|(bestätigen|verifizieren) sie ihre e-?mail|(bestätige|verifiziere) deine e-?mail|vérifiez votre (adresse )?e-?mail|confirmez votre (adresse )?e-?mail)/i;
  // «Continua con Google»: a sign-in, never the next step.
  const SOCIAL_RE = /(google|linkedin|facebook|apple|microsoft|xing|indeed|github)/i;

  const DATE_OF_BIRTH_RE = /(?<![\p{L}\p{N}_])(?:dob|date\s+(?:of\s+)?birth|birth\s*date|birthday|geburts(?:datum|tag)|(?:datum|tag)\s+(?:der\s+)?geburt|data\s+(?:di\s+)?nascita|date\s+(?:de\s+)?naissance|when\s+(?:were|was)\s+(?:you|i|the\s+candidate)\s+born|quando\s+(?:sei|è|e|siete)\s+nat[oa]|nat[oa]\s+il|n[ée]e?\s+le|geboren\s+am|wann\s+(?:sind|bist|wurden|wurdest)\s+(?:sie|du)\s+geboren)(?![\p{L}\p{N}_])/iu;
  const BIRTH_LOCATION_RE = /\b(?:place\s+of\s+birth|birth\s*(?:place|city|town|country)|(?:city|town|country)\s+of\s+birth|(?:luogo|comune|citt[àa]|paese|provincia|nazione)\s+(?:di\s+)?nascita|geburts(?:ort|land|stadt)|(?:lieu|ville|pays|commune)\s+de\s+naissance)\b/iu;

  const BIRTH_FIELD_RE = /birth|geburt|nascita|\bnat[oa]\b|naissance/i;
  const BIRTH_DATE_PARTS = [
    ['Day', /\b(day|giorno|tag|jour)\b/],
    ['Month', /\b(month|mese|monat|mois)\b/],
    ['Year', /\b(year|anno|jahr|annee)\b/],
  ];
  const LANGUAGE_LEVEL_RE = /\b(level|livello|niveau|sprachniveau|sprachkenntnisse|proficiency|fluency|competence|conoscenz\w*|parl\w*|speak\w*|kenntnisse)\b/;
  const LANGUAGE_NAMES = [
    { code: 'de', names: ['deutsch', 'tedesco', 'allemand', 'german'] },
    { code: 'en', names: ['english', 'englisch', 'inglese', 'anglais'] },
    { code: 'fr', names: ['francais', 'français', 'francese', 'franzosisch', 'franzoesisch', 'french'] },
    { code: 'it', names: ['italiano', 'italian', 'italienisch', 'italien'] },
  ];
  const EDUCATION_FIELD_RE = /\b(education|qualification|degree|schooling|ausbildung|bildung|formation|educazione|istruzione|formazione|titolo di studio|titolo accademico|diplome|diploma)\b/;
  const EDUCATION_EXCLUSION_RE = /\b(current|currently|present|attualmente|in corso|actuel|derzeit|do you have|possiedi|deten\w*|hold|holding|required (?:diploma|qualification|degree)|diploma required|qualification required)\b/;
  const LAST_POSITION_RE = /\b(last|latest|most recent|ultima|ultimo|derzeitige letzte|letzte|dernier|derniere)\b/;
  const POSITION_WORD_RE = /\b(position|role|job|title|posizione|ruolo|mansione|funktion|poste|emploi|stelle)\b/;
  const MONTH_NAMES = [
    ['january', 'jan'], ['february', 'feb'], ['march', 'mar'], ['april', 'apr'], ['may'], ['june', 'jun'],
    ['july', 'jul'], ['august', 'aug'], ['september', 'sep', 'sept'], ['october', 'oct'], ['november', 'nov'], ['december', 'dec'],
    ['gennaio', 'gen'], ['febbraio', 'feb'], ['marzo', 'mar'], ['aprile', 'apr'], ['maggio', 'mag'], ['giugno', 'giu'],
    ['luglio', 'lug'], ['agosto', 'ago'], ['settembre', 'set'], ['ottobre', 'ott'], ['novembre', 'nov'], ['dicembre', 'dic'],
    ['januar', 'jan'], ['februar', 'feb'], ['märz', 'maerz', 'marz'], ['april', 'apr'], ['mai'], ['juni', 'jun'],
    ['juli', 'jul'], ['august', 'aug'], ['september', 'sep'], ['oktober', 'okt'], ['november', 'nov'], ['dezember', 'dez'],
    ['janvier', 'jan'], ['fevrier', 'février', 'fev', 'fév'], ['mars'], ['avril', 'avr'], ['mai'], ['juin', 'jui'],
    ['juillet', 'juil'], ['aout', 'août'], ['septembre', 'sep'], ['octobre', 'oct'], ['novembre', 'nov'], ['decembre', 'décembre', 'dec', 'déc'],
  ];

  // Field families, on the normalized label (accents gone, lower case).
  // German compounds («Geburtsdatum», «Telefonnummer», «Postleitzahl»): a
  // family word may start a longer word.
  const FAMILIES = [
    ['email', /\b(e ?mail|email address|indirizzo e ?mail|adresse e ?mail)\b/],
    ['birthDate', DATE_OF_BIRTH_RE],
    ['fullName', /^(name|your name|il tuo nome|ihr name|votre nom)$|\b(full name|nome e cognome|nome completo|vor und nachname|vollstandiger name|nom complet)\b/],
    ['firstName', /\b(first name|given name|vorname|prenom|nome)\b/],
    ['lastName', /\b(last name|surname|family name|nachname|familienname|cognome|nom de famille|nom)\b/],
    // «Handy» is a German phone caption only when it is the field's own word
    // or has a German phone qualifier; do not classify English prose such as
    // «How handy are you with tools?» as a phone field. Bare mobile/mobil is
    // likewise valid only as the complete field label.
    ['phone', /(\bphone|\btelefon|\btelephone|\bcellulare|\b(?:mobilnummer|mobiltelefon)\b|\bmobile\s+(?:number|phone|nummer)\b|\bnatel|^handy(?: (?:nummer|telefon|nr|required|erforderlich|pflichtfeld|mandatory|obbligatorio|obligatoire|obligatorisch))?$|^\s*(?:mobile|mobil)\s*$|numero di telefono)/],
    ['postalCode', /(\bcap\b|\bpostal|\bzip\b|\bplz\b|\bpostleitzahl|\bnpa\b|code postal)/],
    ['city', /\b(citta|city|ort|wohnort|ville|localita|comune)\b/],
    ['street', /(\bstreet|\bvia\b|strasse|\badresse|\bindirizzo|\brue\b)/],
    ['country', /\b(paese|country|land|pays|nazione)\b/],
    ['linkedin', /\blinkedin\b/],
    // The links given with the CV; the site only as the field's whole caption.
    ['github', /\bgithub\b/],
    ['publications', /\b(publications?|pubblicazion[ei]|publikationen|ver(?:o|oe)ffentlichungen|google scholar|orcid)\b/],
    ['website', /^(?:(?:your|il tuo|la tua|ihre?|votre) )?(?:(?:personal|personale|personliche?|personnel(?:le)?) )?(?:web ?site|webseite|homepage|home page|portfolio|sito(?: web)?|site(?: web)?)(?: personale| personnel| personlich)?(?: url| link)?$/],
    ['availability', /\b(availability|available|start date|notice period|preavviso|disponibil|verfugbarkeit|verfugbar|eintritt|date de debut|date d entree)\b/],
    ['salary', /\b(salary|wage|compensation|pay|gehalt|loh(n|nvorstellung)|salario|salarial|stipendio|salary expectations)\b/],
  ];
  // A place, not a date: «Luogo di nascita», «Geburtsort».
  const PLACE_RE = /(luogo|geburtsort|lieu de|place of|birthplace)/;
  const BIRTHPLACE_RE = /\b(?:luogo di nascita|geburtsort|lieu de naissance|place of birth|birthplace)\b/;
  const NOT_PERSON_RE = /\b(azienda|company|firma|unternehmen|entreprise|utente|user|benutzer|referenz|reference|riferimento)/;
  // The shared list of third parties (apply-control.js) as well: whoever referred the candidate, a referee, a manager, a school.
  const isNotPerson = (label) => NOT_PERSON_RE.test(label) || isOtherPartyCaption(label);
  const ADDRESS_FAMILIES = new Set(['postalCode', 'city', 'street', 'country']);
  const COUNTRY_WORD_RE = /\b(paese|country|land|pays|nazione)\b/;
  const PHONE_COUNTRY_CODE_RE = /\b(?:(?:country(?:\/region)?|paese|nazione|pays|land)\s*(?:phone\s*|calling\s*)?(?:code|codice|indicativo|vorwahl|prefix|prefisso)|prefisso\s+(?:internazionale|telefonico|telefono)|indicatif\s+(?:telephonique|international)|(?:international|calling|dial(?:ing)?)\s+(?:phone\s+)?(?:code|prefix)|land(?:es)?vorwahl|telefonvorwahl)\b/;
  const RESIDENCE_CONTEXT_RE = /\b(?:residen(?:ce|tial)|domicil|address|adresse|indirizz|abitaz|home\s+(?:address|country|city)|wohn(?:sitz|adresse|ort))\b/;
  const CANDIDATE_ADDRESS_CONTEXT_RE = /\b(candidate|applicant|personal|home|residen(?:ce|tial)|current address|your address|your details|private address|contact details|contact information|(?:dati|informazioni) personali|dati anagrafici|indirizzo personale|indirizzo di residenza|recapiti personali|personliche (?:angaben|daten|informationen)|private adresse|wohnadresse|adresse personnelle|(?:informations|coordonnees) personnelles|adresse du candidat)\b/;
  const NON_CANDIDATE_ADDRESS_CONTEXT_RE = /\b(employer|company|organization|work history|employment|professional experience|reference|school|university|emergency contact|billing|shipping|delivery|recipient|supplier|customer|client|datore di lavoro|esperienza professionale|fatturazione|spedizione|fornitore|cliente|riferimento|scuola|universita|arbeitgeber|unternehmen|berufserfahrung|rechnungsadresse|lieferadresse|notfallkontakt|referenz|schule|arbeitgeberadresse|adresse de facturation|adresse de livraison|employeur|experience professionnelle|reference|ecole|universite|contact d urgence)\b/;
  const CONSENT_RE = /\b(privacy|datenschutz|informativa|termini|terms|condizioni|agb|conditions|consenso|consent|einwillig|accetto|akzeptiere|accept|j accepte)\b/;
  // Keep the same required-marker vocabulary as the portal snapshot. A
  // SuccessFactors label may carry only “(erforderlich)” while the input has
  // neither native nor ARIA requiredness.
  const REQUIRED_RE = /\*|\b(?:erforderlich|pflichtfeld|required|mandatory|obbligatorio|obligatoire|obligatorisch)\b/i;
  const hasAriaRequired = (element) => String(element.getAttribute('aria-required') || '').trim().toLowerCase() === 'true';
  const CV_RE = /\b(cv|curriculum|lebenslauf|resume)\b/;
  const LETTER_RE = /\b(lettera|cover letter|anschreiben|motivation|motivazione|lettre)\b/;
  // A generic attachments field: it takes the requested documents (kit.documents.extra).
  const OTHER_DOCS_RE = /\b(altri documenti|ulteriori documenti|allegati|other documents|additional documents|supporting documents|attachments|weitere (unterlagen|dokumente)|anhange|anlagen|beilagen|autres documents|documents supplementaires|pieces jointes|annexes)\b/;

  const config = { waitMs: 3000, stepMs: 150 };

  function normalize(value) {
    return String(value || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
      .replace(/[^a-z0-9@+]+/g, ' ').replace(/\s+/g, ' ').trim();
  }

  // Full ITU calling-code and domestic trunk-prefix table aligned 1:1 with functions/src/lib/phoneNormalization.js
  // (derived from libphonenumber via strelov1/freehire, MIT license).
  const CORE_COUNTRY_NAMES = {
    IT: ['italia', 'italy', 'italie', 'italien'],
    CH: ['svizzera', 'switzerland', 'suisse', 'schweiz'],
    DE: ['germania', 'germany', 'allemagne', 'deutschland'],
    FR: ['francia', 'france', 'frankreich'],
    AT: ['austria', 'osterreich', 'autriche'],
    BE: ['belgio', 'belgium', 'belgien', 'belgique'],
    ES: ['spagna', 'spain', 'spanien', 'espagne'],
    GB: ['regno unito', 'united kingdom', 'vereinigtes konigreich', 'royaume uni'],
    NL: ['paesi bassi', 'netherlands', 'niederlande', 'pays bas'],
    PT: ['portogallo', 'portugal'],
  };
  const REGION_DISPLAY_NAMES = ['it', 'de', 'fr', 'en'].map((locale) => (
    typeof Intl !== 'undefined' && typeof Intl.DisplayNames === 'function'
      ? new Intl.DisplayNames([locale], { type: 'region' })
      : null
  ));
  const PHONE_COUNTRIES = [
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
  ].map(([code, dial, trunk, national]) => {
    const coreNames = CORE_COUNTRY_NAMES[code] || [];
    const names = [...coreNames];
    if (!names.length) {
      for (const display of REGION_DISPLAY_NAMES) {
        if (!display) continue;
        try {
          const label = display.of(code);
          if (label && label !== code) names.push(normalize(label).replace(/@/g, ''));
        } catch {
          // Ignore unsupported region code in host browser ICU data.
        }
      }
    }
    return { code, dial, trunk, national, core: coreNames.length > 0, names: [...new Set(names.filter(Boolean))] };
  });
  const PHONE_COUNTRIES_BY_DIAL_DESC = [...PHONE_COUNTRIES].sort((left, right) => right.dial.length - left.dial.length);
  const PHONE_COUNTRY_CODES = new Set(PHONE_COUNTRIES.map((country) => country.code));
  const phoneCountryByDial = (digits) => PHONE_COUNTRIES_BY_DIAL_DESC
    .find((country) => String(digits || '').startsWith(country.dial)) || null;
  const normalizedPhone = (value) => {
    const raw = String(value || '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
    if (!raw) return '';
    const digits = raw.replace(/\D/g, '');
    if (!digits) return '';
    return raw.startsWith('+') || /^00(?:\s|[.(\-]?\d)/.test(raw)
      ? `+${raw.startsWith('+') ? digits : digits.replace(/^00/, '')}`
      : raw.replace(/[^\d()./ +\-]/g, '').replace(/\s+/g, ' ').trim();
  };
  const phoneCountryCodeOf = (value) => {
    const normalized = normalizedPhone(value);
    return normalized.startsWith('+') ? phoneCountryByDial(normalized.slice(1))?.code || '' : '';
  };
  const phoneDialCodeOf = (value) => {
    const normalized = normalizedPhone(value);
    return normalized.startsWith('+') ? phoneCountryByDial(normalized.slice(1))?.dial || '' : '';
  };
  const countryCodeOfLabel = (value) => {
    const raw = String(value || '').replace(/\s+/g, ' ').trim();
    const text = normalize(raw).replace(/@/g, '');
    if (!text) return '';
    for (const country of PHONE_COUNTRIES) {
      if (!country.core) continue;
      if ([country.code.toLowerCase(), country.dial, ...country.names]
        .some((name) => text === name || text.includes(` ${name}`) || text.includes(`${name} `))) return country.code;
      if (new RegExp(`(?:^|[ (\\[{: /\\-–—])\\+?${country.dial}(?=$|[ )\\]}: /\\-–—])`).test(raw)) return country.code;
    }
    const isoToken = raw.match(/(?:^|\(|\[)\s*([A-Z]{2})\s*(?:\)|\]|$)/)?.[1];
    if (isoToken && PHONE_COUNTRY_CODES.has(isoToken)) return isoToken;
    for (const country of PHONE_COUNTRIES) {
      if (country.core) continue;
      if (country.names.some((name) => name.length > 2 && (text === name || text.includes(` ${name}`) || text.includes(`${name} `)))) {
        return country.code;
      }
    }
    for (const country of PHONE_COUNTRIES_BY_DIAL_DESC) {
      if (country.core) continue;
      if (new RegExp(`(?:^|[ (\\[{: /\\-–—])\\+\\s*${country.dial}(?=$|[ )\\]}: /\\-–—])`).test(raw)) return country.code;
    }
    return '';
  };
  const phoneNationalPartOf = (value, prefix = '') => {
    const normalized = normalizedPhone(value);
    const dial = String(prefix || '').replace(/\D/g, '') || (normalized.startsWith('+') ? phoneDialCodeOf(normalized) : '');
    const country = phoneCountryByDial(dial || (normalized.startsWith('+') ? normalized.slice(1) : ''));
    let digits = normalized.startsWith('+')
      ? normalized.slice(1).replace(/\D/g, '')
      : normalized.replace(/\D/g, '');
    if (normalized.startsWith('+') && dial && digits.startsWith(dial)) digits = digits.slice(dial.length);
    if (country?.trunk && digits.startsWith(country.trunk) && country.national.includes(digits.length - country.trunk.length)) {
      digits = digits.slice(country.trunk.length);
    }
    return digits;
  };
  const formatNationalPhone = (value, code = '') => {
    const digits = String(value || '').replace(/\D/g, '');
    if (code === 'IT' && digits.length === 10 && digits.startsWith('3')) return `${digits.slice(0, 3)} ${digits.slice(3)}`;
    if (code === 'CH' && digits.length === 9) return `${digits.slice(0, 2)} ${digits.slice(2, 5)} ${digits.slice(5, 7)} ${digits.slice(7)}`;
    return digits;
  };
  const formatInternationalPhone = (value) => {
    const normalized = normalizedPhone(value);
    if (!normalized.startsWith('+')) return normalized;
    const country = phoneCountryByDial(normalized.slice(1));
    if (!country) return normalized;
    return `+${country.dial} ${formatNationalPhone(phoneNationalPartOf(normalized, country.dial), country.code)}`.trim();
  };
  const phoneCountryLabelOf = (value, locale = 'it') => {
    const code = phoneCountryCodeOf(value);
    const labels = {
      IT: { it: 'Italia', de: 'Italien', fr: 'Italie', en: 'Italy' },
      CH: { it: 'Svizzera', de: 'Schweiz', fr: 'Suisse', en: 'Switzerland' },
      DE: { it: 'Germania', de: 'Deutschland', fr: 'Allemagne', en: 'Germany' },
      FR: { it: 'Francia', de: 'Frankreich', fr: 'France', en: 'France' },
      AT: { it: 'Austria', de: 'Österreich', fr: 'Autriche', en: 'Austria' },
      BE: { it: 'Belgio', de: 'Belgien', fr: 'Belgique', en: 'Belgium' },
      ES: { it: 'Spagna', de: 'Spanien', fr: 'Espagne', en: 'Spain' },
      GB: { it: 'Regno Unito', de: 'Vereinigtes Königreich', fr: 'Royaume-Uni', en: 'United Kingdom' },
      NL: { it: 'Paesi Bassi', de: 'Niederlande', fr: 'Pays-Bas', en: 'Netherlands' },
      PT: { it: 'Portogallo', de: 'Portugal', fr: 'Portugal', en: 'Portugal' },
    }[code];
    if (labels) return labels[String(locale || '').slice(0, 2).toLowerCase()] || labels.it || '';
    if (!code) return '';
    if (typeof Intl !== 'undefined' && typeof Intl.DisplayNames === 'function') {
      try {
        return new Intl.DisplayNames([String(locale || 'it').slice(0, 2) || 'it'], { type: 'region' }).of(code) || code;
      } catch {
        return code;
      }
    }
    return code;
  };

  /** Visible text with a space between blocks (textContent glues «b» to «Posso lavorare…»). */
  function textOf(element) {
    if (!element) return '';
    const parts = [];
    const walker = element.ownerDocument.createTreeWalker(element, 4);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!node.parentElement?.closest('script, style, svg, [aria-hidden="true"], select, textarea')) parts.push(node.textContent);
    }
    return parts.join(' ').replace(/\s+/g, ' ').trim();
  }

  function isShown(element) {
    const view = element.ownerDocument.defaultView;
    for (let node = element; node && node.nodeType === 1; node = node.parentElement) {
      if (node.hidden) return false;
      const style = view.getComputedStyle(node);
      if (style.display === 'none' || ['hidden', 'collapse'].includes(style.visibility)) return false;
    }
    return true;
  }

  function isRecognizedHiddenUploadMode(element) {
    const wrapper = element.closest('#resumator-resume-upload-wrapper');
    if (!wrapper || element.id !== 'resumator-resume-value') return false;
    const scope = wrapper.closest('.form-group, fieldset, [role="group"]');
    return Boolean(scope?.querySelector('#resumator-choose-upload'));
  }

  /** Keep recognized upload-mode inputs while excluding CSS-hidden future steps. */
  function isMountedFileInput(element) {
    const view = element.ownerDocument.defaultView;
    const uploadWrapper = isRecognizedHiddenUploadMode(element)
      ? element.closest('#resumator-resume-upload-wrapper')
      : null;
    for (let node = element.parentElement; node && node.nodeType === 1; node = node.parentElement) {
      if (node.hidden || node.hasAttribute('inert') || String(node.getAttribute('aria-hidden') || '').toLowerCase() === 'true') return false;
      const style = view.getComputedStyle(node);
      if (style.display === 'none' || style.visibility === 'hidden') {
        if (!uploadWrapper?.contains(node)) return false;
      }
      if (style.visibility === 'collapse') return false;
    }
    return true;
  }

  /** Page receipts must come from rendered text, not stale hidden templates. */
  function isFullyTransparent(style) {
    return style.opacity !== '' && Number(style.opacity) === 0;
  }

  function visibleTextOf(element) {
    if (!element) return '';
    const parts = [];
    const view = element.ownerDocument.defaultView;
    const walk = (node) => {
      if (node.nodeType === 3) {
        if (node.parentElement?.isConnected) parts.push(node.textContent || '');
        return;
      }
      if (node.nodeType !== 1) return;
      const current = node;
      if (current.matches('script, style, svg, select, textarea, template') || current.hidden || current.hasAttribute('inert')
        || String(current.getAttribute('aria-hidden') || '').toLowerCase() === 'true') return;
      const style = view.getComputedStyle(current);
      if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse'
        || style.contentVisibility === 'hidden' || isFullyTransparent(style)) return;
      for (const child of current.childNodes) walk(child);
    };
    walk(element);
    return parts.join(' ').replace(/\s+/g, ' ').trim();
  }

  function isVisibleForReceipt(element) {
    const view = element.ownerDocument.defaultView;
    for (let node = element; node && node.nodeType === 1; node = node.parentElement) {
      if (node.hidden || node.hasAttribute('inert') || String(node.getAttribute('aria-hidden') || '').toLowerCase() === 'true') return false;
      const style = view.getComputedStyle(node);
      if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse'
        || style.contentVisibility === 'hidden' || isFullyTransparent(style)) return false;
    }
    return true;
  }

  function hasActiveApplicationForm(doc, channelType) {
    const entries = collect(doc, channelType).filter((entry) => isVisibleForReceipt(entry.element));
    const scopes = [...doc.querySelectorAll('form, [role="form"]')].filter(isVisibleForReceipt);
    const entryNode = (entry) => entry.source || entry.nativeSelect || entry.element;
    const belongsTo = (entry, scope) => {
      const node = entryNode(entry);
      return scope.contains(node) || node.form === scope;
    };
    const likelyApplicationFields = (items) => items.filter((entry) => {
      const family = familyOf(entry);
      if (family && !['fullName', 'firstName', 'lastName', 'email', 'phone', 'phoneCountry', 'postalCode', 'city', 'street', 'country'].includes(family)) return true;
      const label = normalize((entry.labels || [entry.label]).join(' '));
      return (LANGUAGE_LEVEL_RE.test(label) && Boolean(languageCodeIn(label)))
        || EDUCATION_FIELD_RE.test(label)
        || (LAST_POSITION_RE.test(label) && POSITION_WORD_RE.test(label))
        || LETTER_RE.test(label) || CV_RE.test(label);
    }).length;
    const applicationContextOf = (scope) => /\b(job application|application form|bewerbungsformular|bewerbung|candidatur|candidatura|candidature|postul\w*|lebenslauf|curriculum vitae)\b/i.test(visibleTextOf(scope));
    const active = (scope, items) => {
      const required = items.filter((entry) => entry.required).length;
      const candidateFields = likelyApplicationFields(items);
      const labels = buttons(scope).filter((button) => isVisibleForReceipt(button.element));
      const hasOwnerFinal = labels.some((button) => OWNER_EXTENSION_FINAL_RE.test(button.text));
      const hasFinal = labels.some((button) => (SUBMIT_RE.test(button.text) || OWNER_EXTENSION_FINAL_RE.test(button.text))
        && (button.element.tagName !== 'A' || PLAIN_FINAL_RE.test(button.text) || OWNER_EXTENSION_FINAL_RE.test(button.text)));
      const hasSpecificFinal = labels.some((button) => PLAIN_FINAL_RE.test(button.text) || OWNER_EXTENSION_FINAL_RE.test(button.text));
      const hasNext = labels.some((button) => NEXT_RE.test(button.text) && !SUBMIT_RE.test(button.text)
        && !SOCIAL_RE.test(button.text) && !NOT_ADVANCE_RE.test(button.text) && button.element.tagName !== 'A');
      const applicationContext = applicationContextOf(scope);
      if (!items.length) return hasOwnerFinal || hasSpecificFinal;
      return hasOwnerFinal
        || applicationContext && items.length > 0
        || hasSpecificFinal
        || (hasFinal || hasNext) && candidateFields > 0
        || required >= 2 && candidateFields > 0
        || candidateFields >= 2 && required > 0;
    };
    for (const scope of scopes) {
      if (active(scope, entries.filter((entry) => belongsTo(entry, scope)))) return true;
    }
    const unscoped = entries.filter((entry) => !scopes.some((scope) => belongsTo(entry, scope)));
    const pageButtons = buttons(doc).filter((button) => isVisibleForReceipt(button.element));
    const hasOwnerFinal = pageButtons.some((button) => OWNER_EXTENSION_FINAL_RE.test(button.text));
    const hasFinal = pageButtons.some((button) => (SUBMIT_RE.test(button.text) || OWNER_EXTENSION_FINAL_RE.test(button.text))
      && (button.element.tagName !== 'A' || PLAIN_FINAL_RE.test(button.text) || OWNER_EXTENSION_FINAL_RE.test(button.text)));
    const hasSpecificFinal = pageButtons.some((button) => PLAIN_FINAL_RE.test(button.text) || OWNER_EXTENSION_FINAL_RE.test(button.text));
    if (!unscoped.length) return hasOwnerFinal || hasSpecificFinal;
    const required = unscoped.filter((entry) => entry.required).length;
    const candidateFields = likelyApplicationFields(unscoped);
    const hasNext = pageButtons.some((button) => NEXT_RE.test(button.text) && !SUBMIT_RE.test(button.text)
      && !SOCIAL_RE.test(button.text) && !NOT_ADVANCE_RE.test(button.text) && button.element.tagName !== 'A');
    return hasOwnerFinal && unscoped.length > 0
      || hasSpecificFinal && unscoped.length > 0
      || (hasFinal || hasNext) && candidateFields > 0
      || required >= 2 && candidateFields > 0
      || candidateFields >= 2 && required > 0;
  }

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  async function waitFor(check, ms = config.waitMs) {
    const end = Date.now() + ms;
    for (;;) {
      const value = check();
      if (value || Date.now() > end) return value;
      await sleep(config.stepMs);
    }
  }

  function fire(element, type, init = {}) {
    const view = element.ownerDocument.defaultView;
    const Kind = type.startsWith('key') ? view.KeyboardEvent
      : /^(mouse|click|pointer)/.test(type) ? (type.startsWith('pointer') && view.PointerEvent) || view.MouseEvent : view.Event;
    element.dispatchEvent(new Kind(type, { bubbles: true, cancelable: true, composed: true, ...init }));
  }

  /** A real-looking press: the portal's own handlers run, as for a mouse. */
  function press(element) {
    element.scrollIntoView?.({ block: 'center' });
    for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup']) fire(element, type, { button: 0 });
    element.click();
  }

  /** React-safe value: the prototype setter, then the events a keyboard would raise. */
  function setValue(element, value) {
    const view = element.ownerDocument.defaultView;
    const proto = element.tagName === 'TEXTAREA' ? view.HTMLTextAreaElement.prototype
      : element.tagName === 'SELECT' ? view.HTMLSelectElement.prototype : view.HTMLInputElement.prototype;
    element.focus?.();
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(element, value);
    fire(element, 'input');
    fire(element, 'change');
  }

  /** The words a person reads for this control. */
  const QUESTION_GROUP_SELECTOR = '.formControl, fieldset, [role="group"], [role="radiogroup"], .field, .form-group, .application-question, li';
  const REQUIRED_MARKER_ONLY = /^(?:\*|\(?\s*(?:erforderlich|pflichtfeld|required|mandatory|obbligatorio|obligatoire|obligatorisch)\s*\)?)$/i;
  const QUESTION_LABEL_SELECTOR = 'legend, .label, .question, h1, h2, h3, h4, [role="heading"], label, [class*="label"], [class*="question"], [class*="title"]';
  const DATE_QUESTION_SELECTOR = '[ui5-date-picker], [data-scope="date-picker"][data-part="root"]';
  const QUESTION_CONTROL_SELECTOR = `input, select, textarea, [role="combobox"], [role="radio"], [role="checkbox"], button[aria-haspopup="listbox"], [role="button"][aria-haspopup="listbox"], ${DATE_QUESTION_SELECTOR}`;
  // Unnamed option cards are one question only inside a pure, bounded list.
  // A heading or another control inside that list makes ownership ambiguous.
  const ariaRadioCluster = element => {
    if (element.tagName === 'INPUT' || !element.matches('[role="radio"]')) return null;
    const explicit = element.closest('[role="radiogroup"]');
    if (explicit) return explicit;
    const ownerSelector = `${QUESTION_GROUP_SELECTOR}, form, [role="form"], section, article, dialog, [role="region"], [role="dialog"], [role="tabpanel"], [aria-label], [aria-labelledby]`;
    const owner = element.parentElement?.closest(ownerSelector);
    const boundary = owner || element.closest('form') || element.ownerDocument.body;
    for (let node = element.parentElement; node; node = node.parentElement) {
      const controls = [...node.querySelectorAll(QUESTION_CONTROL_SELECTOR)].filter(control =>
        control.tagName !== 'INPUT' || !['hidden', 'submit', 'button', 'image', 'reset'].includes((control.getAttribute('type') || 'text').toLowerCase()));
      if (controls.length > 1) {
        return controls.every(control => control.tagName !== 'INPUT' && control.matches('[role="radio"]')
          && control.parentElement?.closest(ownerSelector) === owner)
          && !node.querySelector(QUESTION_LABEL_SELECTOR) ? node : null;
      }
      if (node === boundary) break;
    }
    return null;
  };
  // JazzHR submits a hidden questionnaire value while its checkbox has an
  // exact question/option key. The value alone never proves that relationship.
  const mirroredQuestionLabel = element => {
    if (!element.matches('input[type="checkbox"]') || !element.form) return null;
    const key = /^resumator-checkbox-(\d+)-(\d+)$/.exec(element.id);
    if (!key || element.name !== element.id) return null;
    const form = element.form, group = element.closest(QUESTION_GROUP_SELECTOR);
    const choices = [...form.querySelectorAll('input[type="checkbox"]')].filter(control =>
      new RegExp(`^resumator-checkbox-${key[1]}-`).test(control.id) || new RegExp(`^resumator-checkbox-${key[1]}-`).test(control.name));
    const hidden = [...form.querySelectorAll('input[type="hidden"]')].filter(control =>
      control.id === `resumator-questionnaire-q${key[1]}` || control.name === `resumator-questionnaire[${key[1]}]`);
    if (choices.length !== 1 || hidden.length !== 1) return null;
    const mirror = hidden[0];
    if (mirror.id !== `resumator-questionnaire-q${key[1]}` || mirror.name !== `resumator-questionnaire[${key[1]}]`
      || mirror.form !== form || mirror.closest(QUESTION_GROUP_SELECTOR) !== group) return null;
    const doc = element.ownerDocument;
    const refs = ['aria-labelledby', 'aria-describedby', 'aria-details']
      .flatMap(attribute => (element.getAttribute(attribute) || '').split(/\s+/).filter(Boolean));
    if (refs.some(id => !doc.getElementById(id))) return null;
    const ownNames = [...element.labels || []].map(label => label.textContent || '');
    ownNames.push(...refs.map(id => doc.getElementById(id).textContent || ''));
    for (const attribute of ['aria-label', 'aria-description', 'title', 'placeholder']) {
      if (element.getAttribute(attribute)) ownNames.push(element.getAttribute(attribute));
    }
    if (!ownNames.length || ownNames.some(text => !/^(?:i )?(?:agree|accept)[.!]?$/i.test(String(text).replace(/\s+/g, ' ').trim()))) return null;
    if ([...doc.querySelectorAll('[id]')].filter(node => node.id === mirror.id).length !== 1
      || [...doc.querySelectorAll('[id]')].filter(node => node.id === element.id).length !== 1) return null;
    const labels = [...doc.querySelectorAll('label[for]')].filter(label => label.getAttribute('for') === mirror.id);
    const label = labels.length === 1 && labels[0];
    return label && label.closest('form') === form && label.closest(QUESTION_GROUP_SELECTOR) === group
      && !label.querySelector(QUESTION_CONTROL_SELECTOR) && String(label.textContent || '').trim() ? label : null;
  };
  const questionControls = group => {
    const nodes = [...(group?.querySelectorAll(QUESTION_CONTROL_SELECTOR) || [])];
    const labelledHidden = new Set();
    const hiddenTargets = [...(group?.ownerDocument.querySelectorAll('input[type="hidden"][id]') || [])];
    for (const label of group?.querySelectorAll('label[for]') || []) {
      if (label.control?.matches(QUESTION_CONTROL_SELECTOR)) nodes.push(label.control);
      if (!label.getAttribute('for') || !String(label.textContent || '').trim()) continue;
      // A hidden input is not labelable in the DOM API. Resolve every exact
      // target instead of treating label.control === null as no other owner.
      for (const target of hiddenTargets.filter(control => control.id === label.getAttribute('for'))) {
        labelledHidden.add(target);
        nodes.push(target);
      }
    }
    return [...new Set(nodes
      .filter(control => control.tagName !== 'INPUT'
        || labelledHidden.has(control) || !['hidden', 'submit', 'button', 'image', 'reset'].includes((control.getAttribute('type') || 'text').toLowerCase()))
      .map(control => {
        if (labelledHidden.has(control)) {
          const linked = [...(control.form?.querySelectorAll('input[type="checkbox"]') || [])]
            .filter(choice => mirroredQuestionLabel(choice)?.getAttribute('for') === control.id);
          return linked.length === 1 ? linked[0] : control;
        }
        const widget = control.closest(`${DATE_QUESTION_SELECTOR}, [role="radiogroup"]`) || ariaRadioCluster(control);
        if (widget) return widget;
        const nativeId = control.matches('.ui-selectmenu-button[role="combobox"]') && control.id.endsWith('-button') ? control.id.slice(0, -7) : '';
        const native = nativeId && control.ownerDocument.getElementById(nativeId);
        if (native?.tagName === 'SELECT' && control.getAttribute('aria-owns') === `${nativeId}-menu`) return native;
        const previous = control.previousElementSibling;
        if (control.classList.contains('ui-multiselect') && previous?.tagName === 'SELECT' && previous.id
          && previous.getAttribute('aria-labelledby') && previous.getAttribute('aria-labelledby') === control.getAttribute('aria-labelledby')) return previous;
        return control;
      }))];
  };
  const oneQuestionGroup = (group, element) => {
    const controls = questionControls(group);
    return controls.length === 1 || controls.length > 0 && controls.every(control =>
      control.matches('input[type="radio"], [role="radio"]') && (group.matches('[role="radiogroup"]')
        || control.matches('input[type="radio"]') && Boolean(element.name) && control.name === element.name));
  };
  const hasSingleQuestionContext = (element, group) => oneQuestionGroup(
    group || element.form || element.closest('form') || element.ownerDocument.body, element);
  const ownedGroupLabels = (group, selector, element) => {
    const oneQuestion = oneQuestionGroup(group, element);
    return [...(group?.querySelectorAll(selector) || [])].filter(label => {
      const owner = label.closest('label') || label;
      const linked = [...owner.querySelectorAll('label[for]'), ...(owner.matches('label[for]') ? [owner] : [])];
      return label.closest(QUESTION_GROUP_SELECTOR) === group && !owner.contains(element)
        && questionControls(owner).length === 0
        && linked.every(node => Boolean(element.id) && node.getAttribute('for') === element.id)
        && (linked.length > 0 || oneQuestion);
    });
  };

  function labelOf(element) {
    const mirrorLabel = mirroredQuestionLabel(element);
    if (mirrorLabel) return textOf(mirrorLabel);
    const doc = element.ownerDocument;
    const byIds = (ids) => ids.split(/\s+/).map((id) => textOf(doc.getElementById(id))).join(' ').trim();
    const labelledBy = element.getAttribute('aria-labelledby');
    if (labelledBy && byIds(labelledBy)) return byIds(labelledBy);
    if (element.id) {
      const label = doc.querySelector(`label[for="${element.id.replace(/["\\]/g, "\\$&")}"]`);
      if (label && textOf(label)) return textOf(label);
    }
    const wrapping = element.closest('label');
    if (wrapping && textOf(wrapping)) return textOf(wrapping);
    // Lever names its custom questions for itself («[Default] Comment»):
    // the question the candidate reads, right before the field, comes first.
    const aria = element.getAttribute('aria-label') || '';
    if (aria && !INTERNAL_NAME_RE.test(aria)) return aria;
    const group = element.closest(QUESTION_GROUP_SELECTOR);
    const ownContext = hasSingleQuestionContext(element, group) && hasSingleQuestionContext(element);
    if (aria && ownContext) {
      const nearby = nearbyText(element);
      if (nearby) return nearby;
    }
    // A field group (Zag/Ark, DocuWare .formControl, fieldset): its own label or legend.
    const groupLabels = ownedGroupLabels(group, QUESTION_LABEL_SELECTOR, element)
      .filter((legend) => !legend.contains(element) && textOf(legend));
    const substantive = groupLabels.find((legend) => !REQUIRED_MARKER_ONLY.test(textOf(legend)));
    if (substantive) return textOf(substantive);
    if (groupLabels[0]) return textOf(groupLabels[0]);
    const described = accessibleDescriptionOf(element);
    if (described.ambiguous) return '';
    if (described.text) return described.text;
    return (ownContext ? questionOf(element) : '')
      || element.getAttribute('placeholder') || aria || element.getAttribute('name') || '';
  }

  function accessibleDescriptionOf(element) {
    const values = [];
    const direct = String(element.getAttribute('aria-description') || '').replace(/\s+/g, ' ').trim();
    if (direct) values.push(direct);
    let ambiguous = false;
    for (const id of ['aria-describedby', 'aria-details'].flatMap(attribute =>
      (element.getAttribute(attribute) || '').split(/\s+/).filter(Boolean))) {
      const nodes = [...element.ownerDocument.querySelectorAll('[id]')].filter(node => node.id === id);
      if (nodes.length !== 1) {
        ambiguous = true;
        continue;
      }
      const text = String(nodes[0].innerText || nodes[0].textContent || '').replace(/\s+/g, ' ').trim();
      if (!text) ambiguous = true;
      else values.push(text);
    }
    return { text: [...new Set(values)].join(' '), ambiguous };
  }

  // «[Default] Comment», «[General] Salary Expectations»: a form's own name for a field.
  const INTERNAL_NAME_RE = /^\[[^\]]*\]/;

  /**
   * The text right before the control's box (Lever: `.application-label`
   * before `.application-field`), up to three levels up, stopping at
   * another control.
   */
  function nearbyText(element) {
    for (let node = element, depth = 0; node && depth < 3; node = node.parentElement, depth += 1) {
      for (let sibling = node.previousElementSibling; sibling; sibling = sibling.previousElementSibling) {
        // JazzHR places a hidden questionnaire value between the privacy
        // statement and its visible «I agree» checkbox. It is not a visible
        // question, so it must not hide the statement from the checkbox.
        if (sibling.matches('input:not([type="hidden"]), select, textarea, button')
          || sibling.querySelector('input:not([type="hidden"]), select, textarea, button')) break;
        const text = textOf(sibling);
        if (text) return text;
      }
    }
    return '';
  }

  /** «candidate.firstName», «first_name», «applicant[phone]» → words. */
  function humanize(value) {
    return String(value || '').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[\W_]+/g, ' ').trim();
  }

  /**
   * Every name the control goes by, the runner's own first (runner-fields.js:
   * the portal runner's field reading, so its recorded questions match on any
   * portal), then this page's: label, the text before the box, aria, the
   * description, the section heading, title, placeholder, name and id in words.
   */
  function labelsOf(element, label, runnerLabel = '') {
    const doc = element.ownerDocument;
    const group = element.closest(QUESTION_GROUP_SELECTOR);
    const ownContext = hasSingleQuestionContext(element, group) && hasSingleQuestionContext(element);
    const described = (element.getAttribute('aria-describedby') || '').split(/\s+/).map((id) => textOf(doc.getElementById(id))).join(' ');
    const names = [runnerLabel, label, ownContext ? nearbyText(element) : '', element.getAttribute('aria-label'), described, ownContext ? questionOf(element) : '',
      element.getAttribute('title'), element.getAttribute('placeholder'), humanize(element.getAttribute('name')), humanize(element.id)];
    return [...new Set(names.map((name) => String(name || '').trim()).filter(Boolean))];
  }

  /**
   * The runner's names for this page's controls, by the `data-aa-id` its
   * reading puts on each (radio options carry their own). Empty without
   * runner-fields.js or when the reading fails: the page's own names remain.
   */
  function runnerLabels(channelType = '') {
    const read = root.CompilaRunnerFields;
    const byId = new Map();
    if (typeof read !== 'function') return byId;
    const add = (id, field) => {
      if (!id) return;
      if (byId.has(id) && byId.get(id) !== field) byId.set(id, { nativeContractUnavailable: true });
      else if (!byId.has(id)) byId.set(id, field);
    };
    try {
      for (const field of read({ channelType }).fields || []) {
        add(field.id, field);
        for (const option of field.options || []) add(option.aaId, field);
      }
    } catch {
      // A page the runner's reading does not understand: the engine's own names only.
    }
    return byId;
  }
  const runnerLabelOf = (runner, element) => runner.get(element.getAttribute('data-aa-id'))?.label || '';

  /** Residence context stays separate from question labels and kit answers. */
  function runnerSectionOf(runner, element, suppliedField) {
    const field = suppliedField || runner.get(element.getAttribute('data-aa-id'));
    if (!field) return { section: '', scopes: [] };
    const section = field.section || '';
    const scopeSelector = `${QUESTION_GROUP_SELECTOR}, form, [role="form"], section, article, dialog, [role="dialog"], [role="tabpanel"], [role="region"], main, [role="main"], [aria-label], [aria-labelledby]`;
    const containingForm = element.closest('form');
    const actualForm = element.form || containingForm;
    if ((actualForm && containingForm && actualForm !== containingForm)
      || ('form' in element && element.hasAttribute('form') && !element.form)) return null;
    let boundary = actualForm || element.closest('[role="form"], dialog, [role="dialog"], main, [role="main"]');
    if (actualForm) {
      const container = actualForm.closest('main, [role="main"], section');
      const forms = container ? [...container.querySelectorAll('form')] : [];
      if (container?.contains(element) && forms.length === 1 && forms[0] === actualForm) boundary = container;
      else if (!containingForm) return null;
    }
    if (!boundary) return { section: '', scopes: [] };
    const names = [];
    const scopesToRead = [];
    for (let node = element.parentElement; node; node = node.parentElement) {
      // A control explicitly associated with this sole form keeps the
      // submitted form's own names as well as its visible containing scopes.
      if (node === boundary && actualForm && !containingForm) scopesToRead.push(actualForm);
      scopesToRead.push(node);
      if (node === boundary) break;
    }
    for (const node of scopesToRead) {
      if (node.matches(scopeSelector) && (isShown(node) || node === actualForm && !containingForm)) {
        const scopeNames = [];
        const heading = [...node.children].filter(child => /^H[1-4]$/.test(child.tagName)
          && isShown(child) && (node === actualForm && !containingForm || child.compareDocumentPosition(element) & 4)).at(-1);
        if (heading && normalize(textOf(heading)) !== normalize(field.label || labelOf(element))) scopeNames.push(textOf(heading));
        if (node.getAttribute('aria-label')) scopeNames.push(node.getAttribute('aria-label'));
        for (const id of (node.getAttribute('aria-labelledby') || '').split(/\s+/).filter(Boolean)) {
          const matches = [...node.ownerDocument.querySelectorAll('[id]')].filter(label => label.id === id);
          if (matches.length !== 1) return null;
          const label = matches[0];
          const name = label ? textOf(label) : '';
          if (!name) return null;
          scopeNames.push(name);
        }
        const legend = [...node.children].find(child => child.tagName === 'LEGEND');
        if (legend) scopeNames.push(textOf(legend));
        if (scopeNames.length > 16) return null;
        const group = [...new Set(scopeNames.map(value => String(value).replace(/\s+/g, ' ').trim()).filter(Boolean))].join(' · ');
        if (group.length > 300) return null;
        if (group) names.push(group);
      }
      if (node === boundary) break;
    }
    // The producer can see headings elsewhere in the document. A matching
    // heading must also belong to a visible section containing this control;
    // another form, step or fieldset cannot establish its address owner.
    let owned = false;
    for (const heading of boundary.querySelectorAll('h1, h2, h3, h4, legend')) {
      const owner = heading.closest(scopeSelector);
      if (!owner?.contains(element) || !isShown(heading) || !(heading.compareDocumentPosition(element) & 4)) continue;
      const text = textOf(heading).replace(/\s+/g, ' ').trim();
      if (normalize(text.slice(0, 300)) !== normalize(section)) continue;
      if (text.length > 300) return null;
      owned = true;
    }
    const context = [...new Set([...names, owned ? section : ''].map(value => String(value).replace(/\s+/g, ' ').trim()).filter(Boolean))];
    if (context.length > 16 || context.some(value => value.length > 300)) return null;
    return { section: context.join(' · '), scopes: context };
  }

  function markerText(node) {
    return String(node?.innerText || node?.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 300);
  }

  function hasRequiredMarker(element, labelText = '') {
    if (element.required || hasAriaRequired(element) || element.hasAttribute('data-required')) return true;
    const doc = element.ownerDocument;
    const labels = new Set(element.labels || []);
    const mirrorLabel = mirroredQuestionLabel(element);
    if (mirrorLabel) labels.add(mirrorLabel);
    if (element.id) {
      const direct = doc.querySelector(`label[for="${element.id.replace(/["\\]/g, "\\$&")}"]`);
      if (direct) labels.add(direct);
    }
    const wrapping = element.closest('label');
    if (wrapping) labels.add(wrapping);
    for (const id of (element.getAttribute('aria-labelledby') || '').split(/\s+/).filter(Boolean)) {
      const node = doc.getElementById(id);
      if (node) labels.add(node);
    }
    const group = element.closest(QUESTION_GROUP_SELECTOR);
    const singleGroup = Boolean(group && oneQuestionGroup(group, element));
    for (const groupLabel of ownedGroupLabels(group, QUESTION_LABEL_SELECTOR, element)) {
      if (groupLabel.contains(element)) continue;
      const text = markerText(groupLabel);
      if (text === labelText || (singleGroup && REQUIRED_MARKER_ONLY.test(text))) labels.add(groupLabel);
    }
    const marker = (node, adjacent = false) => {
      if (node.nodeType === 1 && (node.hasAttribute('data-required') || hasAriaRequired(node))) return true;
      const text = markerText(node);
      const className = String(node.className?.baseVal || node.className || '');
      const inline = node.nodeType === 3 || /^(abbr|b|em|i|small|span|strong|sup)$/i.test(node.tagName || '');
      let pseudo = '';
      try {
        pseudo = `${doc.defaultView.getComputedStyle(node, '::before').content} ${doc.defaultView.getComputedStyle(node, '::after').content}`;
      } catch {
        // Some portal-owned nodes do not expose computed styles.
      }
      return (adjacent && inline && /^(?:\*|\(?\s*(?:erforderlich|pflichtfeld|required|mandatory|obbligatorio|obligatoire|obligatorisch)\s*\)?)$/i.test(text))
        || (!adjacent && REQUIRED_RE.test(text))
        || (inline || !adjacent) && /required|mandatory|pflichtfeld/i.test(className)
        || (inline || !adjacent) && /\*/.test(pseudo.replace(/["']/g, ''));
    };
    for (const label of labels) {
      if (marker(label)) return true;
      for (const direction of ['previousSibling', 'nextSibling']) {
        let sibling = label[direction];
        while (sibling?.nodeType === 3 && !String(sibling.textContent || '').trim()) sibling = sibling[direction];
        if (sibling && marker(sibling, true)) return true;
      }
    }
    return false;
  }

  const isRequiredControl = (element, labelText = '') => hasRequiredMarker(element, labelText || labelOf(element));

  /** The heading a control sits under (JOIN asks one question per step, in an h2). */
  function questionOf(element) {
    for (let node = element.parentElement; node && node.tagName !== 'BODY'; node = node.parentElement) {
      const headings = [...node.querySelectorAll('h1, h2, h3, h4, legend, [role="heading"]')]
        .filter((heading) => !heading.contains(element) && (heading.compareDocumentPosition(element) & 4));
      if (headings.length) return textOf(headings[headings.length - 1]);
      if (node.tagName === 'FORM') break;
    }
    return '';
  }

  // ---- What the page asks ---------------------------------------------------

  /**
   * The page's questions: text-like inputs, selects, comboboxes, files,
   * checkboxes, radio groups (native and ARIA) and date pickers.
   */
  function collect(doc, channelType = '') {
    const entries = [];
    const runner = runnerLabels(channelType);
    const nativeIdCounts = new Map();
    for (const node of doc.querySelectorAll('[data-aa-id]')) {
      const id = node.getAttribute('data-aa-id');
      nativeIdCounts.set(id, (nativeIdCounts.get(id) || 0) + 1);
    }
    const inPicker = (element) => element.closest('[data-scope="date-picker"]');
    for (const picker of doc.querySelectorAll('[data-scope="date-picker"][data-part="root"]')) {
      if (isShown(picker)) entries.push({ kind: 'date', element: picker, label: labelOf(picker), required: true });
    }
    // SAP UI5's date picker (SuccessFactors' «Geburtsdatum», Coop): its input lives in its shadow root.
    for (const picker of doc.querySelectorAll('[ui5-date-picker]')) {
      if (!isShown(picker) || picker.hasAttribute('disabled') || picker.hasAttribute('readonly')) continue;
      const label = picker.getAttribute('accessible-name') || picker.getAttribute('title') || labelOf(picker);
      entries.push({ kind: 'ui5-date', element: picker, label, labels: [label], required: picker.hasAttribute('required'), pattern: picker.getAttribute('format-pattern') || '' });
    }
    const controls = doc.querySelectorAll('input, textarea, select');
    const radiosByName = new Map();
    for (const element of controls) {
      const type = (element.getAttribute('type') || 'text').toLowerCase();
      if (['hidden', 'submit', 'button', 'image', 'reset', 'password'].includes(type)) continue;
      // The site's own search box is no question; Workday's «selectinput» (a search that picks an option) is.
      const searchSelect = element.getAttribute('data-uxi-widget-type') === 'selectinput';
      if (type === 'search' && !searchSelect) continue;
      if (inPicker(element) || element.disabled || element.readOnly) continue;
      if (type === 'file' ? !isMountedFileInput(element) : !isShown(element)) continue;
      const requiredByAttribute = isRequiredControl(element);
      if (type === 'radio') {
        const key = element.name || element.closest('[role="radiogroup"], fieldset') || element;
        if (!radiosByName.has(key)) radiosByName.set(key, []);
        radiosByName.get(key).push(element);
        continue;
      }
      const kind = searchSelect ? 'search-select' : type === 'file' ? 'file' : type === 'checkbox' ? 'checkbox'
        : element.tagName === 'SELECT' ? 'select'
          : element.getAttribute('role') === 'combobox' ? 'combobox'
            : element.tagName === 'TEXTAREA' ? 'textarea' : type === 'date' ? 'native-date' : 'text';
      const nativeField = runner.get(element.getAttribute('data-aa-id'));
      const label = nativeField ? nativeField.label || '' : labelOf(element);
      const labels = labelsOf(element, label, runnerLabelOf(runner, element));
      entries.push({ kind, element, label, labels, required: requiredByAttribute || labels.some((value) => REQUIRED_RE.test(value)),
        ...(kind === 'combobox' ? { selectLike: selectLike(element, channelType) } : {}), type });
    }
    // CKEditor 4 hides its textarea and exposes the actual editor in a
    // same-origin, contenteditable iframe. Read and write that visible editor
    // while keeping the backing textarea synchronized for form submission.
    const usedRichTextSources = new Set();
    for (const frame of doc.querySelectorAll('iframe')) {
      if (!isShown(frame)) continue;
      let editorDocument;
      try { editorDocument = frame.contentDocument; } catch { continue; }
      const body = editorDocument?.body;
      if (!body || !(body.isContentEditable || body.getAttribute('contenteditable') === 'true')) continue;
      const wrapper = frame.closest('.cke[id]');
      const wrapperId = wrapper?.id.replace(/^cke_/, '');
      const titleId = /(?:editor|texte|text)\s*[, :]+\s*([\w-]+)$/i.exec(frame.title || '')?.[1] || '';
      const group = frame.closest('fieldset, .field, .form-group, .form-field, [role="group"]');
      const groupedTextareas = [...(group?.querySelectorAll('textarea') || [])];
      const source = [wrapperId, titleId].map((id) => id && doc.getElementById(id))
        .find((node) => node?.tagName === 'TEXTAREA')
        || (groupedTextareas.length === 1 ? groupedTextareas[0] : null);
      if (source && usedRichTextSources.has(source)) continue;
      if (source) usedRichTextSources.add(source);
      const label = source ? labelOf(source) : labelOf(frame);
      const labels = source ? labelsOf(source, label, runnerLabelOf(runner, source)) : labelsOf(frame, label);
      entries.push({ kind: 'rich-text', element: frame, source, label, labels,
        required: Boolean(source && isRequiredControl(source)) || labels.some((value) => REQUIRED_RE.test(value)), type: 'text' });
    }
    // Classic jQuery UI spans own a native select and its exact menu. The
    // extension uses the same visible UI and verifies its submitted value.
    for (const button of doc.querySelectorAll('.ui-selectmenu-button[role="combobox"]')) {
      if (!isShown(button) || !button.id.endsWith('-button')) continue;
      const nativeId = button.id.slice(0, -7);
      const nativeSelect = doc.getElementById(nativeId);
      if (nativeSelect?.tagName !== 'SELECT' || nativeSelect.multiple || nativeSelect.matches(':disabled')
        || button.getAttribute('aria-owns') !== `${nativeId}-menu`) continue;
      const label = labelOf(nativeSelect);
      entries.push({ kind: 'combobox', widget: 'jquery-selectmenu', element: button, nativeSelect,
        ownedList: `${nativeId}-menu`, label, labels: labelsOf(button, label, runnerLabelOf(runner, button)),
        required: isRequiredControl(nativeSelect), type: 'select' });
    }
    // Workday's dropdowns: buttons that open a listbox (the runner's «listbox» fields).
    for (const button of doc.querySelectorAll('button[aria-haspopup="listbox"], [role="button"][aria-haspopup="listbox"]')) {
      if (button.disabled || !isShown(button) || inPicker(button)) continue;
      const own = labelOf(button);
      const label = own === textOf(button) ? questionOf(button) || nearbyText(button) || own : own;
      // The site's own language menu is not part of the application.
      if (/language.?selector|sprachauswahl/i.test(`${label} ${button.getAttribute('data-automation-id') || ''}`)) continue;
      const previous = button.previousElementSibling;
      const nativeSelect = button.classList.contains('ui-multiselect') && previous?.tagName === 'SELECT'
        && previous.id && previous.getAttribute('aria-labelledby')
        && previous.getAttribute('aria-labelledby') === button.getAttribute('aria-labelledby') ? previous : null;
      entries.push({
        kind: 'listbox',
        ...(nativeSelect ? { nativeSelect } : {}),
        element: button,
        label,
        labels: labelsOf(button, label, runnerLabelOf(runner, button)),
        required: isRequiredControl(button) || REQUIRED_RE.test(label),
        type: 'listbox',
      });
    }
    for (const radios of radiosByName.values()) {
      const group = radios[0].closest(QUESTION_GROUP_SELECTOR);
      const ownContext = hasSingleQuestionContext(radios[0], group) && hasSingleQuestionContext(radios[0]);
      const question = ownContext ? questionOf(radios[0]) : '';
      const legend = ownedGroupLabels(group, QUESTION_LABEL_SELECTOR, radios[0])
        .filter(node => !node.closest('label')?.hasAttribute('for') && !node.querySelector('label[for]')).map(textOf).find(Boolean) || '';
      const labels = [...new Set([runnerLabelOf(runner, radios[0]), legend, ownContext ? nearbyText(group || radios[0].parentElement || radios[0]) : '', question].filter(Boolean))];
      entries.push({
        kind: 'radio',
        element: radios[0],
        options: radios.map((radio) => ({ element: radio, label: labelOf(radio) })),
        label: legend || question,
        labels,
        required: radios.some((radio) => isRequiredControl(radio)) || labels.some((value) => REQUIRED_RE.test(value)),
      });
    }
    // ARIA radios (div role="radio"), grouped under the question they answer.
    const ariaGroups = new Map();
    for (const radio of doc.querySelectorAll('[role="radio"]')) {
      if (radio.tagName === 'INPUT' || !isShown(radio) || inPicker(radio)) continue;
      const key = ariaRadioCluster(radio) || radio;
      if (!ariaGroups.has(key)) ariaGroups.set(key, []);
      ariaGroups.get(key).push(radio);
    }
    for (const radios of ariaGroups.values()) {
      const group = ariaRadioCluster(radios[0]);
      const ownContext = hasSingleQuestionContext(radios[0]);
      const ariaLabel = group ? labelOf(group) : ownContext ? questionOf(radios[0]) : '';
      entries.push({
        kind: 'aria-radio',
        element: radios[0],
        options: radios.map((radio) => ({ element: radio, label: textOf(radio) })),
        label: ariaLabel,
        labels: [...new Set([runnerLabelOf(runner, radios[0]), ariaLabel, ownContext ? questionOf(radios[0]) : '', ownContext ? nearbyText(group || radios[0].parentElement || radios[0]) : ''].filter(Boolean))],
        required: true,
      });
    }
    return entries.map(entry => {
      const id = entry.element.getAttribute('data-aa-id');
      const field = runner.get(id);
      const privacyMetadata = {};
      if (entry.kind === 'checkbox') {
        const rawText = value => String(value || '').replace(/\s+/g, ' ').trim();
        const rawTextOf = referenceId => {
          const referenced = doc.getElementById(referenceId);
          return referenced ? rawText(referenced.innerText || referenced.textContent) : '';
        };
        const element = entry.element;
        const ariaLabelText = rawText(element.getAttribute('aria-label'));
        const ariaDescriptionText = rawText(element.getAttribute('aria-description'));
        const titleText = rawText(element.getAttribute('title'));
        const placeholderText = rawText(element.getAttribute('placeholder'));
        const referenceAttributes = ['aria-labelledby', 'aria-describedby', 'aria-details'];
        const referenceIds = referenceAttributes.flatMap(attribute => (element.getAttribute(attribute) || '').split(/\s+/).filter(Boolean));
        const unresolvedReference = referenceIds.some(id => !doc.getElementById(id));
        const emptyReference = referenceIds.some(id => {
          const referenced = doc.getElementById(id);
          return Boolean(referenced) && !rawText(referenced.innerText || referenced.textContent);
        });
        const referenceTexts = referenceIds.map(rawTextOf);
        const description = ['aria-describedby', 'aria-details'].flatMap(attribute =>
          (element.getAttribute(attribute) || '').split(/\s+/).filter(Boolean).map(rawTextOf)).filter(Boolean).join(' ');
        const associatedLabels = [...(element.labels || [])].map(node => rawText(node.innerText || node.textContent)).filter(Boolean);
        const labels = [
          ...(Array.isArray(field?.labels) ? field.labels : []),
          ...associatedLabels, ...referenceTexts,
          ariaLabelText, ariaDescriptionText, titleText, placeholderText,
        ].map(rawText).filter(Boolean);
        const uniqueLabels = [...new Set(labels.map(value => value.slice(0, 300)))];
        for (const [key, value] of Object.entries({
          ariaLabel: field?.ariaLabel || ariaLabelText,
          ariaDescription: field?.ariaDescription || ariaDescriptionText,
          title: field?.title || titleText,
          placeholder: field?.placeholder || placeholderText,
          description: field?.description || description,
        })) if (typeof value === 'string' && value) privacyMetadata[key] = value.slice(0, 600);
        if (uniqueLabels.length) privacyMetadata.labels = uniqueLabels.slice(0, 12);
        const rawMetadata = [ariaLabelText, ariaDescriptionText, titleText, placeholderText,
          ...associatedLabels, ...referenceTexts, ...(Array.isArray(field?.labels) ? field.labels : []),
          ...referenceAttributes.map(attribute => element.getAttribute(attribute) || '')];
        if (field?.privacyMetadataIncomplete === true || rawMetadata.some(value => rawText(value).length >= 300)
          || description.length > 600 || uniqueLabels.length > 12 || unresolvedReference || emptyReference) privacyMetadata.privacyMetadataIncomplete = true;
      }
      const malformedAddressOwner = Object.hasOwn(field || {}, 'addressContext')
        && !validAddressContext(field.addressContext)
        && addressEntryNeedsOwnership({ ...entry, label: field.label || entry.label, addressContext: field.addressContext });
      if (entry.nativeContractUnavailable === true || field?.nativeContractUnavailable === true
        || malformedAddressOwner || field?.consentOwnershipUnknown === true || (id && nativeIdCounts.get(id) !== 1)) {
        return { ...entry, label: '', labels: [], section: null, purposeScopes: null, nativeContractUnavailable: true };
      }
      // A styled select's proxy is a locator; the native successful control
      // owns the submitted meaning and its containing scopes.
      const purpose = runnerSectionOf(runner, entry.nativeSelect || entry.element, field);
      if (purpose === null && addressEntryNeedsOwnership({ ...entry, label: field?.label || entry.label })) {
        return { ...entry, label: '', labels: [], section: null, purposeScopes: null, nativeContractUnavailable: true };
      }
      return { ...entry, ...(field?.consentOwnershipUnknown === true ? { consentOwnershipUnknown: true } : {}),
        ...(Object.keys(privacyMetadata).length ? { privacyMetadata } : {}),
        section: purpose === null ? null : purpose.section, purposeScopes: purpose === null ? null : purpose.scopes,
        context: field?.context || '', nativeSection: field?.section || '',
        ...(Object.hasOwn(field || {}, 'addressContext') ? { addressContext: field.addressContext } : {}) };
    });
  }

  function isEmpty(entry) {
    const { element } = entry;
    if (entry.kind === 'rich-text') {
      let body = null;
      try { body = element.contentDocument?.body || null; } catch { /* cross-origin editors stay manual */ }
      return !String(body?.textContent || entry.source?.value || '').trim();
    }
    if (entry.widget === 'jquery-selectmenu') return !entry.nativeSelect.value;
    if (entry.kind === 'checkbox') return !element.checked;
    if (entry.kind === 'file') return !(element.files && element.files.length);
    if (entry.kind === 'radio') return !entry.options.some((option) => option.element.checked);
    if (entry.kind === 'aria-radio') return !entry.options.some((option) => option.element.getAttribute('aria-checked') === 'true');
    if (entry.kind === 'listbox' && entry.nativeSelect) return !entry.nativeSelect.selectedOptions.length;
    if (entry.kind === 'listbox') return LISTBOX_PLACEHOLDER_RE.test(normalize(textOf(element))) || !normalize(textOf(element));
    // Workday keeps the typed query in the input until its async selection is
    // committed. The query is not a selected answer: only the portal-owned
    // pill proves that the option was accepted.
    if (entry.kind === 'search-select') return !chosenPills(element).length;
    if (entry.kind === 'date') return element.hasAttribute('data-empty') || !element.querySelector('[data-selected], [aria-selected="true"]');
    if (entry.kind === 'combobox') {
      // A SuccessFactors picklist holds its choice in the input itself.
      if (entry.selectLike ?? selectLike(element)) return !String(element.value || '').trim() || SELECT_PROMPT_RE.test(String(element.value).trim());
      if (String(element.value || '').trim()) return false;
      // react-select shows the choice next to the input, or a placeholder.
      const box = comboBox(element);
      return !box || Boolean(box.querySelector('[id$="-placeholder"], [class*="placeholder"]')) || !textOf(box);
    }
    if (entry.kind === 'select') return !element.value || /^(|0|-1|null|none|select|bitte wahlen|seleziona|choisir)$/i.test(normalize(element.options[element.selectedIndex]?.text));
    return !String(element.value || '').trim();
  }

  const LISTBOX_PLACEHOLDER_RE = /^(select|select one|seleziona|scegli|auswahlen|bitte wahlen|choisir|selectionner|choose)( one| an option| un elemento)?$/;

  /** Workday shows a search-select's choice as a pill tied by `data-uxi-multiselect-id`. */
  function chosenPills(input) {
    const id = input.getAttribute('data-uxi-multiselect-id');
    if (!id) return [];
    const quoted = id.replace(/["\\]/g, (match) => `\\${match}`);
    return [...input.ownerDocument.querySelectorAll(`[data-uxi-widget-type="selectinputlistitem"][data-uxi-multiselect-id="${quoted}"]`)]
      .map((pill) => textOf(pill)).filter(Boolean);
  }

  /** The options of the listbox a control just opened (Workday renders it at the end of the page). */
  function openOptions(doc, owner = null) {
    const owned = owner ? ownedListFor(owner) : null;
    if (owned?.ambiguous || (owned?.id && !owned.element)) return [];
    const scope = owned?.element || doc;
    return [...scope.querySelectorAll('[role="listbox"] [role="option"], [role="option"]')].filter(isShown)
      .map((element) => ({ element, label: textOf(element) }));
  }

  function comboBox(input) {
    return input.closest('[data-testid*="Select"], [data-testid="CityName"], [class*="control"], [role="group"]') || input.parentElement?.parentElement || null;
  }

  // ---- What to answer ---------------------------------------------------------

  /**
   * The kit answer whose question is one of the control's names (the
   * runner's own wording first): an exact match on any name, then a prefix.
   */
  function kitAnswer(labels, kit, entry) {
    const wanted = (Array.isArray(labels) ? labels : [labels]).map(normalize).filter(Boolean);
    if (!wanted.length) return null;
    const scopedAddress = Boolean(entry && addressEntryNeedsOwnership(entry));
    const answers = (kit.answers || []).filter(item => !scopedAddress || ownedKitAddressAnswer(entry, item));
    const pick = items => {
      if (!items.length) return null;
      if (scopedAddress && new Set(items.map(item => normalize(item.answer))).size !== 1) return null;
      return items[0];
    };
    const exact = answers.filter((item) => wanted.includes(normalize(item.question)));
    if (exact.length) return pick(exact);
    if (scopedAddress) return null;
    // «Carica il tuo CV · Carica file»: the runner joins a heading and a label.
    return pick(answers.filter((item) => {
      const question = normalize(item.question);
      return question.length >= 6 && wanted.some((name) => name.length >= 6 && (question.startsWith(name) || name.startsWith(question) || question.includes(` ${name}`)));
    }));
  }

  function languageCodeIn(value) {
    const text = ` ${normalize(value)} `;
    const matches = LANGUAGE_NAMES.filter((item) => item.names.some((name) => text.includes(` ${normalize(name)} `)));
    return matches.length === 1 ? matches[0].code : '';
  }

  function languageLevelAnswer(entry, kit) {
    const label = normalize((entry.labels || [entry.label]).join(' '));
    if (!LANGUAGE_LEVEL_RE.test(label)) return null;
    const code = languageCodeIn(label);
    if (!code) return null;
    const candidates = (kit.profile?.languages || []).filter((item) => languageCodeIn(item?.language) === code && String(item?.level || '').trim());
    if (candidates.length !== 1) return null;
    return { value: candidates[0].level, family: `languageLevel:${String(kit.language || 'it').slice(0, 2).toLowerCase()}` };
  }

  function choiceOptions(entry) {
    const select = entry.nativeSelect || (entry.kind === 'select' ? entry.element : null);
    if (select?.options) return [...select.options]
      .filter((option) => !option.matches(':disabled') && !option.closest('optgroup:disabled'))
      .map((option) => ({ element: option, label: option.text }));
    return Array.isArray(entry.options) ? entry.options : [];
  }

  function salutationKind(value) {
    const text = normalize(value).replace(/\.$/, '');
    if (/^(?:signor(?:e)?|monsieur|herr|mr|mister)$/.test(text)) return 'm';
    if (/^(?:signora|madame|frau|mrs?|miss|ms)$/.test(text)) return 'f';
    return '';
  }

  function inferredSalutationAnswer(entry, kit) {
    const value = String(kit.profile?.formOfAddress || '').trim();
    const target = salutationKind(value);
    if (!target) return null;
    const options = choiceOptions(entry);
    if (!options.length) return null;
    const label = normalize((entry.labels || [entry.label]).join(' '));
    const kinds = new Set(options.map(option => salutationKind(option.label)).filter(Boolean));
    const salutationField = /\b(?:salutation|form of address|anrede|civilite|appellativo|titolo)\b/.test(label)
      || kinds.has('m') && kinds.has('f');
    if (!salutationField) return null;
    const matches = options.filter(option => salutationKind(option.label) === target);
    return matches.length === 1 ? { value: matches[0].label, family: 'formOfAddress' } : null;
  }

  function minimumRetentionAnswer(entry) {
    const options = choiceOptions(entry);
    if (!options.length || typeof minimumDataRetentionOption !== 'function') return null;
    const context = normalize((entry.labels || [entry.label]).join(' '));
    if (!/\b(?:data|dati|daten|donnees)\b/.test(context)
      || !/\b(?:retain|retention|stor\w*|memoriz\w*|conserv\w*|elimin\w*|cancell\w*|delet\w*|aufbewahr\w*|speicher\w*)\b/.test(context)) return null;
    const selected = minimumDataRetentionOption(options.map(option => ({
      label: option.label,
      value: option.value ?? option.element?.value ?? option.label,
    })), context);
    if (!selected) return null;
    const matches = options.filter(option => normalize(option.label) === normalize(selected));
    return matches.length === 1 ? { value: matches[0].label, family: 'minimumDataRetention' } : null;
  }

  function latestPositionAnswer(entry, kit) {
    const label = normalize((entry.labels || [entry.label]).join(' '));
    if (!LAST_POSITION_RE.test(label) || !POSITION_WORD_RE.test(label)) return null;
    const value = String(kit.profile?.latestPosition || '').trim();
    if (!value) return null;
    const options = choiceOptions(entry);
    if (!options.length) return { value, family: 'latestPosition' };
    const option = bestOption(options, value, 'latestPosition');
    return option ? { value: option.label, family: 'latestPosition' } : null;
  }

  function educationAnswer(entry, kit) {
    const label = normalize((entry.labels || [entry.label]).join(' '));
    if (!EDUCATION_FIELD_RE.test(label) || EDUCATION_EXCLUSION_RE.test(label)) return null;
    const degrees = (kit.profile?.education || []).map((item) => String(item?.degree || '').trim()).filter(Boolean);
    if (!degrees.length) return null;
    const options = choiceOptions(entry);
    if (options.length) {
      const matches = degrees.map((degree) => bestOption(options, degree, 'education')).filter(Boolean);
      const unique = new Map(matches.map((option) => [normalize(option.label), option]));
      return unique.size === 1 ? { value: [...unique.values()][0].label, family: 'education' } : null;
    }
    return degrees.length === 1 ? { value: degrees[0], family: 'education' } : null;
  }

  function addressEntryNeedsOwnership(entry) {
    if (isIdentityEmailCaption(entry.label || entry.labels?.find(Boolean) || '')) return false;
    if (isPhoneCountryEntry({ ...entry, labels: [entry.label || entry.labels?.find(Boolean) || ''] })) return false;
    const text = normalize((entry.labels || [entry.label]).join(' '));
    const auto = String(entry.element.getAttribute('autocomplete') || '').slice(0, 100);
    const nativeBirthDate = /^(?:birth|nascita|geburt|naissance)$/iu.test(text) && (entry.kind === 'native-date' || entry.type === 'date' || ['date', 'ui5-date'].includes(entry.kind));
    return mentionsResidenceFieldRole(entry.label || entry.labels?.find(Boolean) || '') || FAMILIES.some(([family, pattern]) => ADDRESS_FAMILIES.has(family) && pattern.test(text))
      || (BIRTH_FIELD_RE.test(text) && !DATE_OF_BIRTH_RE.test(text) && !nativeBirthDate) || BIRTH_LOCATION_RE.test(text) || /\b(?:city|citta|town|locality|ville|ort|comune|lieu|country|land|pays|nazione|paese|street|strasse|rue|address|adresse|indirizzo|cap|postal|postcode|zip|plz|npa)\b/.test(text)
      || /(?:^|\s)(?:address-level[1-4]|street-address|address-line[1-3]|postal-code|country|country-name)(?:$|\s)/i.test(auto);
  }

  function validAddressContext(context) {
    return hasAddressContextOwnership({ addressContext: context });
  }

  function ownedKitAddressAnswer(entry, item) {
    if (!['answers', 'candidate', 'user'].includes(item?.source)) return false;
    if (entry.section === null) return false;
    const current = entry.addressContext;
    const prior = item.addressContext;
    if (!validAddressContext(current) || !validAddressContext(prior)) return false;
    return current.section === prior.section && JSON.stringify(current.owners) === JSON.stringify(prior.owners)
      && normalize(item.context) === normalize(String(entry.context || '').slice(0, 240))
      && normalize(item.section) === normalize(String(entry.nativeSection || '').slice(0, 240))
      && String(item.autocomplete || '') === String(entry.element.getAttribute('autocomplete') || '').slice(0, 100);
  }

  // HTML autocomplete tokens (the last token: «section-x shipping postal-code»).
  const AUTOCOMPLETE = {
    email: 'email', tel: 'phone', 'tel-national': 'phone', name: 'fullName', 'given-name': 'firstName', 'family-name': 'lastName',
    'postal-code': 'postalCode', 'address-level2': 'city', 'street-address': 'street', 'address-line1': 'street',
    country: 'country', 'country-name': 'country', bday: 'birthDate',
  };

  function isPhoneCountryEntry(entry) {
    const labels = entry.labels || [entry.label];
    const primary = entry.label || labels.find(Boolean) || '';
    const labelText = normalize(primary);
    const explicitPrefixLabel = /\b(?:prefisso\s+(?:internazionale|telefonico|telefono)|(?:international|calling|dial(?:ing)?)\s+(?:phone\s+)?(?:code|prefix)|country(?:\/region)?\s+(?:phone|calling)\s+code|phone\s+country\s+code|indicatif\s+(?:telephonique|international)|land(?:es)?vorwahl|telefonvorwahl)\b/.test(labelText);
    if ((!COUNTRY_WORD_RE.test(labelText) && !explicitPrefixLabel) || RESIDENCE_CONTEXT_RE.test(labelText)) return false;
    if (Object.hasOwn(entry, 'addressContext') && !validAddressContext(entry.addressContext)) return false;
    const ownerText = normalize(Object.hasOwn(entry, 'addressContext')
      ? [entry.addressContext.section, ...entry.addressContext.owners].join(' ') : entry.section || '');
    if (NON_CANDIDATE_ADDRESS_CONTEXT_RE.test(ownerText) || BIRTHPLACE_RE.test(ownerText)) return false;
    const phoneLabel = /\b(?:phone|telephone|telefon|telefono|mobile|natel)\b/.test(labelText);
    const phoneScope = hasTelephonePurpose(Object.hasOwn(entry, 'addressContext')
      ? [...entry.addressContext.owners, entry.addressContext.section] : entry.purposeScopes || []);
    const explicit = explicitPrefixLabel
      || (PHONE_COUNTRY_CODE_RE.test(labelText) && (phoneLabel || phoneScope))
      || (COUNTRY_WORD_RE.test(labelText) && phoneLabel);
    return explicit || (residenceFieldRole(primary) === 'country' && phoneScope);
  }

  function familyOf(entry) {
    if ((entry.labels || [entry.label]).some(name => BIRTH_LOCATION_RE.test(normalize(name)))) return null;
    const labels = entry.labels || [entry.label];
    const primaryLabel = entry.label || labels.find(Boolean) || '';
    const birthText = normalize(`${entry.section || ''} ${primaryLabel}`);
    const ownBirthParts = BIRTH_DATE_PARTS.filter(([, pattern]) => pattern.test(normalize(primaryLabel)));
    const birthPart = ownBirthParts.length === 1 ? ownBirthParts[0][0] : '';
    const nativeDateControl = ['native-date', 'date', 'ui5-date'].includes(entry.kind) || entry.type === 'date';
    if (!nativeDateControl && birthPart && DATE_OF_BIRTH_RE.test(birthText)) return `birthDate${birthPart}`;
    const nativeBirthDate = (entry.type === 'date' || entry.kind === 'date') && /^(?:birth|nascita|geburt|naissance)$/iu.test(normalize(entry.label));
    if (BIRTH_FIELD_RE.test(normalize(`${entry.label || ''} ${entry.section || ''}`))
      && !DATE_OF_BIRTH_RE.test(normalize(entry.label)) && !nativeBirthDate) return null;
    if (nativeBirthDate) return 'birthDate';
    if (isPhoneCountryEntry({ ...entry, labels: [primaryLabel] })) return 'phoneCountry';
    const auto = String(entry.element.getAttribute('autocomplete') || '').trim().split(/\s+/).pop();
    const autoFamily = AUTOCOMPLETE[auto];
    // Autocomplete identifies the value type, not whose address it is. Only
    // visible labels and the surrounding section may establish residence
    // provenance; a section-personal token alone must stay ownerless.
    const hasNativeAddressContext = Object.hasOwn(entry, 'addressContext');
    const nativeAddressContext = hasNativeAddressContext && validAddressContext(entry.addressContext) ? entry.addressContext : null;
    const nativeAddressScopes = nativeAddressContext
      ? [...nativeAddressContext.owners, nativeAddressContext.section] : entry.purposeScopes || [];
    const nativeOwner = nativeAddressContext ? [nativeAddressContext.section, ...nativeAddressContext.owners].join(' ') : '';
    const addressContext = normalize(`${labels.join(' ')} ${entry.section || ''} ${nativeOwner}`);
    const compoundPostalCity = /^\W*(?:(?:zip(?:\s*code)?|post\s*code|postal\s*code|cap|code\s*postal|plz|npa)\s*\/\s*(?:city|town|citt[àa]|comune|localit[àa]|ville|stadt|ort|wohnort|lieu)|(?:city|town|citt[àa]|comune|localit[àa]|ville|stadt|ort|wohnort|lieu)\s*\/\s*(?:zip(?:\s*code)?|post\s*code|postal\s*code|cap|code\s*postal|plz|npa))\W*$/i.test(primaryLabel);
    const addressRole = residenceFieldRole(primaryLabel)
      || (compoundPostalCity && auto === 'postal-code' ? 'postalCode' : '')
      || (compoundPostalCity && auto === 'address-level2' ? 'city' : '');
    // Once the native reader has supplied an ownership contract, an address
    // role may use it only when that contract itself proves candidate
    // residence. Do not let flattened labels or entry.section rehabilitate an
    // employer/birthplace owner.
    if (addressRole && hasNativeAddressContext
      && (!nativeAddressContext || !hasResidencePurpose(nativeAddressScopes, primaryLabel))) return null;
    const candidateAddress = Boolean(addressRole) && entry.section !== null
      && (!hasNativeAddressContext || Boolean(nativeAddressContext))
      && hasResidencePurpose(nativeAddressScopes, primaryLabel)
      && !NON_CANDIDATE_ADDRESS_CONTEXT_RE.test(addressContext)
      && !BIRTHPLACE_RE.test(addressContext)
      // A browser autocomplete token describes a type, not its owner. An
      // explicit birthplace or another person's/company's label vetoes even
      // a genuine personal section before the autocomplete branch below.
      && !labels.some(name => isNotPerson(normalize(name)) || BIRTHPLACE_RE.test(normalize(name)));
    if (addressRole) {
      const family = { city: 'city', country: 'country', postalCode: 'postalCode', street: 'street', address: 'street' }[addressRole];
      return candidateAddress && family ? family : null;
    }
    // A weak name/placeholder/autocomplete must not turn an unrecognized
    // geographic question into another personal fact such as date of birth.
    if (addressEntryNeedsOwnership({ ...entry, labels: [entry.label || labels.find(Boolean) || ''] })) return null;
    if (entry.type === 'email') return 'email';
    if (entry.type === 'tel') return labels.some(name => isPhoneSecondaryCaption(normalize(name))) ? null : 'phone';
    if (autoFamily) {
      // `postal-code`, `address-level2`, etc. identify a value type, not
      // whose address it is. Require explicit candidate-residence context.
      if (ADDRESS_FAMILIES.has(autoFamily)) return candidateAddress ? autoFamily : null;
      if (autoFamily === 'phone' && labels.some(name => isPhoneSecondaryCaption(normalize(name)))) return null;
      return autoFamily;
    }
    // The strongest name decides; a sign that it is no personal field («Name
    // des Unternehmens», «Luogo di nascita») is never overruled by a weaker one.
    for (const name of labels) {
      const label = normalize(name);
      if (!label) continue;
      if (isNotPerson(label) || PLACE_RE.test(label)) return null;
      const family = FAMILIES.find(([, pattern]) => pattern.test(label))?.[0] || null;
      // «Phone Extension», «Phone Device Type»: a telephone caption that does not take the number.
      if (family === 'phone' && isPhoneSecondaryCaption(label)) return null;
      if (family) return ADDRESS_FAMILIES.has(family) ? (candidateAddress ? family : null) : family;
    }
    return null;
  }

  function identityValue(family, kit) {
    const id = kit.identity || {};
    const address = id.address || {};
    const locationParts = String(id.location || '').split(',').map((part) => part.trim()).filter(Boolean);
    switch (family) {
      case 'email': return id.email;
      case 'fullName': return id.fullName;
      case 'firstName': return id.firstName;
      case 'lastName': return id.lastName;
      case 'phone': return formatInternationalPhone(id.phone);
      case 'phoneCountry': return id.phoneCountry || phoneCountryLabelOf(id.phone, kit.language);
      case 'postalCode': return address.postalCode;
      case 'city': return address.city || locationParts[0];
      case 'street': return address.street;
      case 'country': return address.country || (locationParts.length > 1 ? locationParts[locationParts.length - 1] : '');
      case 'linkedin': return id.linkedin;
      case 'github': return id.github;
      case 'publications': return id.publications;
      case 'website': return id.website;
      case 'birthDate': return kit.profile?.dateOfBirth;
      case 'birthDateDay': {
        const date = parseDate(kit.profile?.dateOfBirth);
        return date ? String(date.day).padStart(2, '0') : '';
      }
      case 'birthDateMonth': {
        const date = parseDate(kit.profile?.dateOfBirth);
        return date ? String(date.month).padStart(2, '0') : '';
      }
      case 'birthDateYear': {
        const date = parseDate(kit.profile?.dateOfBirth);
        return date ? String(date.year) : '';
      }
      case 'availability': return kit.profile?.availability;
      case 'salary': return kit.profile?.salary;
      default: return '';
    }
  }

  /**
   * The requested document (school reports, test results…) a file field asks
   * for: one of its keywords, or two words of its label, in the field's label.
   * A generic attachments field takes them all (extra_all).
   */
  function extraDocumentFor(label, kit) {
    const extras = kit.documents?.extra || [];
    if (!extras.length) return null;
    const words = (value) => normalize(value).split(' ').filter((word) => word.length > 3);
    for (const document of extras) {
      if ((document.keywords || []).some((keyword) => normalize(keyword).length > 2 && ` ${label} `.includes(` ${normalize(keyword)} `))) return document.slot;
      if (words(document.label).filter((word) => label.includes(word)).length >= 2) return document.slot;
    }
    // Manually requested documents may have a localized label and no keywords.
    // Use the shared document term only when it identifies a single attachment.
    const portfolio = /\bportfolio\b/;
    if (portfolio.test(label)) {
      const matches = extras.filter(document => portfolio.test(normalize(document.label)));
      return matches.length === 1 ? matches[0].slot : null;
    }
    return OTHER_DOCS_RE.test(label) ? 'extra_all' : null;
  }

  /** The value for one entry, or null: never invented, always from the kit. */
  function answerFor(entry, kit) {
    if (entry.nativeContractUnavailable === true) return null;
    const fromKit = kitAnswer(entry.labels || [entry.label], kit, entry);
    if (entry.kind === 'file') {
      const label = normalize(`${entry.label} ${fromKit?.question || ''}`);
      const accept = String(entry.element.getAttribute('accept') || '');
      if (/image|png|jpe?g/i.test(accept) && !/pdf|doc/i.test(accept)) return null;
      const ownLabel = normalize(entry.label);
      if (isNonCvDocumentLabel(entry.label)) {
        const extra = extraDocumentFor(ownLabel, kit);
        return extra ? { document: extra } : null;
      }
      if (!CV_RE.test(ownLabel) && isNonCvDocumentLabel(label)) {
        const extra = extraDocumentFor(label, kit);
        return extra ? { document: extra } : null;
      }
      if (LETTER_RE.test(label) && !CV_RE.test(label)) return { document: 'coverLetter' };
      if (CV_RE.test(label)) return { document: 'cv' };
      const extra = extraDocumentFor(label, kit);
      if (extra) return { document: extra };
      if (fromKit?.source === 'documents' || (CV_RE.test(normalize(questionOf(entry.element))) && !isNonCvDocumentLabel(questionOf(entry.element)))) return { document: 'cv' };
      return null;
    }
    if (entry.kind === 'checkbox') {
      if (entry.consentOwnershipUnknown === true) return null;
      const explicitNegativeAnswer = fromKit && fromKit.source !== 'policy_default'
        && /^(?:0|false|no|nein|non)$/i.test(normalize(fromKit.answer));
      if (explicitNegativeAnswer) return null;
      // JazzHR/Resumator (Fincons) puts the required privacy statement in the
      // label immediately before a separate «I agree» checkbox. Use all the
      // control's labels, but keep marketing/newsletter opt-ins excluded.
      const rawLabel = (entry.labels || [entry.label]).join(' ');
      const label = normalize(rawLabel);
      const element = entry.element;
      const attr = name => element?.getAttribute?.(name) || '';
      const privacyMetadata = {
        ...entry,
        ...(entry.privacyMetadata && typeof entry.privacyMetadata === 'object' ? entry.privacyMetadata : {}),
        name: entry.name || attr('name'),
        autocomplete: entry.autocomplete || attr('autocomplete'),
        domId: entry.domId || element?.id || attr('id'),
        controlId: entry.controlId || attr('controlId') || attr('data-control-id') || attr('data-controlid'),
        semanticId: entry.semanticId || attr('semanticId') || attr('data-semantic-id') || attr('data-semanticid'),
      };
      const privacyIdentifiers = privacySemanticIdentifiers(privacyMetadata);
      const privacyRepresentations = [entry.question, entry.label, entry.applicationQuestion]
        .filter(value => typeof value === 'string' && value.trim());
      const supplementalPrivacyLabels = Array.isArray(entry.labels)
        ? entry.labels.filter(value => typeof value === 'string' && value.trim()) : [];
      const privacyReviewAck = typeof isPrivacyReviewAcknowledgment === 'function'
        && typeof privacyReviewAcknowledgmentShape === 'function'
        && privacyRepresentations.length > 0
        && privacyRepresentations.every(value => privacyReviewAcknowledgmentShape(value).exact)
        && privacyRepresentations.some(value => isPrivacyReviewAcknowledgment(value, privacyMetadata, ...privacyIdentifiers, ...privacyRepresentations, ...supplementalPrivacyLabels));
      const privacyReviewShape = typeof privacyReviewAcknowledgmentShape === 'function'
        && privacyRepresentations.some(value => privacyReviewAcknowledgmentShape(value).shape);
      const applicationDataProcessingConsent = typeof isApplicationDataProcessingConsent === 'function'
        && isApplicationDataProcessingConsent([...privacyRepresentations, ...supplementalPrivacyLabels].join(' ') || rawLabel,
          privacyMetadata, ...privacyIdentifiers, ...privacyRepresentations, ...supplementalPrivacyLabels);
      // The owner's default accepts only this application's personal-data
      // processing; optional marketing, talent-pool and unrelated purposes stay off.
      return (entry.required || privacyReviewAck || applicationDataProcessingConsent)
        && (privacyReviewAck || applicationDataProcessingConsent || (CONSENT_RE.test(label) && !privacyReviewShape))
        && typeof hasConsentContradiction === 'function' && !hasConsentContradiction([...privacyRepresentations, ...supplementalPrivacyLabels].join(' ') || rawLabel,
        privacyMetadata, ...privacyIdentifiers) ? { check: true } : null;
    }
    if (!fromKit) {
      const salutation = inferredSalutationAnswer(entry, kit);
      if (salutation) return salutation;
      const retention = minimumRetentionAnswer(entry);
      if (retention) return retention;
    }
    const family = ['text', 'textarea', 'combobox', 'select', 'native-date', 'date', 'ui5-date', 'listbox', 'search-select'].includes(entry.kind) ? familyOf(entry) : null;
    // Contact facts are canonical identity data, not answers copied from the
    // last portal run. This is the boundary that prevents a stale «Schweiz»
    // answer from overwriting an Italian phone prefix or a blank residence.
    if (ADDRESS_FAMILIES.has(family) && fromKit?.current === true) return { value: fromKit.answer };
    if (['phone', 'phoneCountry', ...ADDRESS_FAMILIES].includes(family)) {
      const value = identityValue(family, kit);
      if (value) return { value, family };
      if (['phone', 'phoneCountry', 'country'].includes(family)) return null;
    }
    // A generic country label has no residence provenance. Do not reuse a
    // portal answer whose meaning cannot be established from the page.
    const labelText = normalize((entry.labels || [entry.label]).join(' '));
    if (!family && !fromKit && COUNTRY_WORD_RE.test(labelText) && !RESIDENCE_CONTEXT_RE.test(labelText)) return null;
    if (fromKit && fromKit.source !== 'documents') return { value: fromKit.answer };
    const languageAnswer = languageLevelAnswer(entry, kit);
    if (languageAnswer) return languageAnswer;
    const positionAnswer = latestPositionAnswer(entry, kit);
    if (positionAnswer) return positionAnswer;
    const degreeAnswer = educationAnswer(entry, kit);
    if (degreeAnswer) return degreeAnswer;
    const value = family ? identityValue(family, kit) : '';
    // «Full time»/«Part time» describes the desired workload, not a notice
    // period or an earliest start date. Keep that candidate value available
    // for genuine availability fields, but never put it into a start-date
    // field such as Fincons' optional question.
    const fieldLabel = normalize((entry.labels || [entry.label]).join(' '));
    if (family === 'availability' && START_DATE_AVAILABILITY_RE.test(fieldLabel)
      && WORK_SCHEDULE_ONLY_RE.test(normalize(value))) return null;
    if (value) return { value, family };
    if (['textarea', 'rich-text'].includes(entry.kind) && LETTER_RE.test(labelText) && kit.texts?.coverLetter) return { value: kit.texts.coverLetter };
    return null;
  }

  // ---- Choosing among options -------------------------------------------------

  /** The one option the answer names (equal, or the answer starts with it), else null. */
  function bestOption(options, answer, family = '') {
    const wanted = normalize(answer);
    const [familyName, locale = 'it'] = String(family).split(':');
    const wantedCountry = ['country', 'phoneCountry'].includes(family) ? countryCodeOfLabel(answer) : '';
    if (!wanted) return null;
    if (familyName === 'birthDateMonth') {
      const month = Number(wanted);
      const monthNumber = (label) => {
        const text = normalize(label);
        const numeric = /^(0?[1-9]|1[0-2])(?:\b|$)/.exec(text);
        if (numeric) return Number(numeric[1]);
        const words = new Set(text.split(' '));
        const matches = MONTH_NAMES.flatMap((names, index) => names.some((name) => words.has(normalize(name))) ? [index % 12 + 1] : []);
        return new Set(matches).size === 1 ? matches[0] : 0;
      };
      if (month >= 1 && month <= 12) {
        const matches = options.filter((option) => monthNumber(option.label) === month);
        if (matches.length === 1) return matches[0];
        if (matches.length > 1) return null;
      }
    }
    const scored = options.map((option) => {
      const full = normalize(option.label);
      // JOIN letters its choices («a», «b»…): without the marker.
      const bare = full.replace(/^[a-z] /, '');
      let score = 0;
      if (wantedCountry && countryCodeOfLabel(option.label) === wantedCountry) score = 4;
      else if (familyName === 'languageLevel' && /^[abc][12]$/.test(wanted) && new RegExp(`(?:^| )${wanted}(?: |$)`).test(full)) score = 4;
      else if (full === wanted || bare === wanted) score = 3;
      else if (bare.length >= 3 && (wanted.startsWith(`${bare} `) || bare.startsWith(`${wanted} `))) score = 2;
      else if (wanted.length >= 6 && bare.includes(wanted)) score = 1;
      return { option, score };
    }).filter((item) => item.score > 0).sort((a, b) => b.score - a.score);
    if (!scored.length) {
      if (familyName === 'languageLevel') {
        const synonyms = {
          it: { a1: ['scolastico', 'elementare'], a2: ['scolastico', 'elementare'], b1: ['intermedio', 'discreto'], b2: ['buono'], c1: ['ottimo'] },
        }[locale] || {};
        const aliases = synonyms[wanted] || [];
        const matches = options.filter((option) => aliases.includes(normalize(option.label)));
        return matches.length === 1 ? matches[0] : null;
      }
      return null;
    }
    if (scored.length > 1 && scored[1].score === scored[0].score) return null;
    return scored[0].option;
  }

  function ownedListFor(input) {
    const doc = input.ownerDocument;
    const idRefs = (value) => String(value || '').trim().split(/\s+/).filter(Boolean);
    const owns = idRefs(input.getAttribute('aria-owns'));
    const controls = idRefs(input.getAttribute('aria-controls'));
    // Resolve every ARIA IDREF. A shared popup wrapper must not hide a
    // separate listbox named only in aria-owns; the role identifies the
    // effective target for both classification and option reads.
    const refs = [...new Set([...controls, ...owns])];
    const nodes = refs.map((id) => doc.getElementById(id)).filter(Boolean);
    const listboxes = [...new Set(nodes.flatMap((node) => [
      ...(node.getAttribute('role')?.toLowerCase() === 'listbox' ? [node] : []),
      ...node.querySelectorAll('[role="listbox"]'),
    ]))];
    const listbox = listboxes.length === 1 ? listboxes[0] : null;
    const element = listbox || nodes[0] || null;
    return {
      id: listbox?.id || element?.id || refs[0] || '',
      element,
      listbox: Boolean(listbox),
      ambiguous: listboxes.length > 1,
    };
  }

  function optionsNear(input) {
    const doc = input.ownerDocument;
    const owned = ownedListFor(input);
    if (owned.ambiguous || (owned.id && !owned.element)) return [];
    const scope = owned.element || doc;
    return [...scope.querySelectorAll('[role="option"], [id*="-option-"]')].filter(isShown)
      .map((element) => ({ element, label: textOf(element) }));
  }

  /** react-select and its kin: type to filter, click the matching option. */
  // SuccessFactors' picklists: «Bitte auswählen», options loaded into the list it owns once opened (up to ~4 s).
  // SuccessFactors localises the empty owned-picklist value too: Rolex's
  // French form uses «Aucune sélection», which must remain an empty select
  // rather than being treated as text already filled by the candidate.
  const SELECT_PROMPT_RE = /^(bitte (aus)?w(ä|a)hlen|please select|select|seleziona(re)?|s(é|e)lectionne[rz]?|choisi(r|ssez)|aucune\s+(?:sélection|selection)(?:née|nee)?|keine\s+auswahl|no\s+selection|nothing\s+selected)\b/i;
  // Keep this page contract aligned with fields.mjs and the portal's
  // classifier: branded tenants are identified by their ATS route/context,
  // not only by a vendor hostname.
  const SUCCESS_FACTORS_HOST_RE = /(?:^|\.)(?:successfactors\.(?:com|eu|localhost)|sapsf\.(?:com|eu)|jobs\.sap\.com)$/i;
  const SUCCESS_FACTORS_ROUTE_RE = /\/talentcommunity\/apply(?:[/?#]|$)/i;
  const SUCCESS_FACTORS_URL_MARKER_RE = /(?:[?&#](?:ats|channel|portal)(?:=|%3d)(?:success[\s._-]?factors|sapsf)|[?&#]career_ns(?:=|%3d)job_application)(?:[&#]|$)/i;
  const SUCCESS_FACTORS_CHANNEL_RE = /^(?:success[\s._-]?factors|sapsf)$/i;
  const SUCCESS_FACTORS_CHANNEL_MARKER_SELECTOR = [
    '[data-aa-portal-channel~="successfactors" i]',
    '[data-aa-portal-channel~="sapsf" i]',
    '[data-ats~="successfactors" i]',
    '[data-ats~="sapsf" i]',
    '[data-channel~="successfactors" i]',
    '[data-channel~="sapsf" i]',
    '[data-portal~="successfactors" i]',
    '[data-portal~="sapsf" i]',
  ].join(', ');
  const isSuccessFactorsPage = (input, channelType = '') => {
    const doc = input.ownerDocument;
    const location = doc.defaultView?.location;
    const hostname = String(location?.hostname || '');
    const path = [location?.pathname, location?.search, location?.hash].filter(Boolean).join(' ');
    const channelMarker = [
      doc.defaultView?.__frontalierePortalChannelType,
      doc.documentElement?.getAttribute('data-aa-portal-channel'),
      doc.documentElement?.getAttribute('data-ats'),
      doc.body?.getAttribute('data-ats'),
      doc.body?.getAttribute('data-channel'),
      doc.body?.getAttribute('data-portal'),
    ].some((value) => String(value || '').split(/[\s,;|]+/).some((token) => SUCCESS_FACTORS_CHANNEL_RE.test(token)));
    return String(channelType).toLowerCase() === 'successfactors'
      || SUCCESS_FACTORS_HOST_RE.test(hostname)
      || SUCCESS_FACTORS_ROUTE_RE.test(path)
      || SUCCESS_FACTORS_URL_MARKER_RE.test(path)
      || channelMarker
      || Boolean(doc.querySelector(SUCCESS_FACTORS_CHANNEL_MARKER_SELECTOR));
  };
  function selectLike(input, channelType = '') {
    const owned = ownedListFor(input);
    const required = isRequiredControl(input);
    if (owned.ambiguous) return false;
    return Boolean(owned.id)
      && (SELECT_PROMPT_RE.test(input.getAttribute('placeholder') || '')
        || SELECT_PROMPT_RE.test(input.value || '')
        || (isSuccessFactorsPage(input, channelType) && /paginatedselect/i.test(String(input.className || '')))
        || (isSuccessFactorsPage(input, channelType) && required && owned.listbox));
  }

  async function chooseInCombobox(input, answer, selectLikeOverride = null, family = '') {
    if (selectLikeOverride ?? selectLike(input)) {
      // A select by another name: opened, never typed into.
      press(input);
      const option = await waitFor(() => bestOption(optionsNear(input).filter((item) => !SELECT_PROMPT_RE.test(item.label)), answer, family), Math.max(config.waitMs, 8000));
      if (!option) {
        fire(input, 'keydown', { key: 'Escape' });
        return false;
      }
      press(option.element);
      await sleep(config.stepMs * 2);
      return true;
    }
    const box = comboBox(input);
    if (box) press(box);
    input.focus?.();
    setValue(input, String(answer).slice(0, 40));
    const option = await waitFor(() => bestOption(optionsNear(input), answer, family));
    if (!option) {
      fire(input, 'keydown', { key: 'Escape' });
      return false;
    }
    press(option.element);
    await sleep(config.stepMs * 2);
    return true;
  }

  // ---- Dates ------------------------------------------------------------------

  /** «1986-09-12», «12.09.1986», «12/09/1986» → {year, month, day}. */
  function parseDate(value) {
    const text = String(value || '').trim();
    let match = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(text);
    if (match) return { year: +match[1], month: +match[2], day: +match[3] };
    match = /^(\d{1,2})[./-](\d{1,2})[./-](\d{4})$/.exec(text);
    if (match) return { year: +match[3], month: +match[2], day: +match[1] };
    return null;
  }
  const iso = ({ year, month, day }) => `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;

  /**
   * Zag/Ark date picker (JOIN): the day cell carries data-value="YYYY-MM-DD";
   * the year and the month are react-selects above the grid.
   */
  async function chooseDate(picker, value) {
    const date = parseDate(value);
    if (!date) return false;
    const cell = () => picker.querySelector(`[data-part="table-cell-trigger"][data-value="${iso(date)}"]:not([data-disabled])`);
    if (!cell()) {
      const trigger = picker.querySelector('[data-part="trigger"], [data-part="control"] button, [data-part="input"]');
      if (trigger && !picker.querySelector('[data-part="table"]')) press(trigger);
      const selects = [...picker.querySelectorAll('input[role="combobox"]')];
      const yearInput = selects.find((input) => /^\d{4}$/.test(textOf(comboBox(input)).trim()));
      if (yearInput) await chooseInCombobox(yearInput, String(date.year));
      const monthInput = selects.find((input) => input !== yearInput);
      if (monthInput && !cell()) {
        // The months in the page's language, in order: the n-th option.
        const box = comboBox(monthInput);
        if (box) press(box);
        fire(monthInput, 'keydown', { key: 'ArrowDown' });
        const options = await waitFor(() => { const list = optionsNear(monthInput); return list.length >= 12 ? list : null; });
        if (options) press(options[date.month - 1].element);
        await sleep(config.stepMs * 2);
      }
      // Last resort: the month arrows, a bounded number of times.
      for (let guard = 0; guard < 600 && !cell(); guard += 1) {
        const shown = picker.querySelector('[data-part="table-cell-trigger"]:not([data-outside-range])')?.getAttribute('data-value');
        if (!shown) break;
        const [year, month] = shown.split('-').map(Number);
        const forward = year * 12 + month < date.year * 12 + date.month;
        const arrow = picker.querySelector(`[data-part="${forward ? 'next' : 'prev'}-trigger"]`);
        if (!arrow) break;
        press(arrow);
        await sleep(20);
      }
    }
    const day = await waitFor(cell, 1500);
    if (!day) return false;
    press(day);
    await sleep(config.stepMs * 2);
    return true;
  }

  function formatForInput(element, value) {
    const date = parseDate(value);
    if (!date) return value;
    if ((element.getAttribute('type') || '') === 'date') return iso(date);
    const hint = String(element.getAttribute('placeholder') || '').toLowerCase();
    const sep = hint.includes('/') ? '/' : hint.includes('-') && !/^y/.test(hint) ? '-' : '.';
    if (/^y/.test(hint)) return iso(date);
    const order = /^(mm|m)[./-]/.test(hint) ? [date.month, date.day] : [date.day, date.month];
    return `${String(order[0]).padStart(2, '0')}${sep}${String(order[1]).padStart(2, '0')}${sep}${date.year}`;
  }

  /** A phone field may show its country prefix apart (JOIN: «+39» button). */
  function phoneFor(element, phone) {
    const prefixText = element.getAttribute('data-value')
      || textOf(element.closest('fieldset, [role="group"], .field, .form-group')?.querySelector('[aria-haspopup="dialog"], [aria-haspopup="listbox"]'))
      || textOf(element.parentElement?.parentElement?.querySelector('[aria-haspopup="dialog"], [aria-haspopup="listbox"]'));
    const prefix = String(prefixText || '').match(/\+\d{1,4}/)?.[0] || '';
    const dial = prefix.replace(/\D/g, '');
    const normalized = normalizedPhone(phone);
    const inputType = String(element.getAttribute('type') || '').trim().toLowerCase();
    const inputMode = String(element.getAttribute('inputmode') || '').trim().toLowerCase();
    const pattern = String(element.getAttribute('pattern') || '').trim();
    const fieldScopeText = textOf(element.closest('.field, .form-group, [role="group"]') || element.parentElement);
    const digitsOnly = inputType === 'number'
      || inputMode === 'numeric' || inputMode === 'decimal'
      || /^(?:\^)?(?:\(\?:)?(?:(?:\[0-9\]|\\d)(?:\{\d+(?:,\d*)?\}|[*+?])?)+(?:\))?(?:\$)?$/.test(pattern)
      || (element.getAttribute('aria-invalid') === 'true'
        && /\b(?:numeric(?:al)?(?:\s+(?:only|values?))?|only\s+(?:digits|numbers)|digits?\s+only|must\s+be\s+(?:numeric|digits|a\s+number)|enter\s+(?:only\s+)?(?:digits|numbers|numeric)|valori?\s+numerici|solo\s+(?:valori\s+numerici|cifre|numeri)|inserisc[ia]\s+solo\s+(?:valori\s+numerici|cifre|numeri)|nur\s+(?:ziffern|zahlen)|bitte\s+nur\s+(?:ziffern|zahlen)|numerisch(?:e\s+werte)?|uniquement\s+(?:des\s+)?chiffres|chiffres\s+uniquement|valeurs?\s+num[eé]riques?)\b/i.test(fieldScopeText));
    if (dial && (!normalized.startsWith('+') || normalized.replace(/\D/g, '').startsWith(dial))) {
      const country = phoneCountryByDial(dial);
      const nationalDigits = phoneNationalPartOf(normalized, dial);
      if (digitsOnly) return nationalDigits;
      const national = formatNationalPhone(nationalDigits, country?.code);
      const max = Number(element.getAttribute('maxlength')) || 0;
      return max > 0 && national.length > max ? nationalDigits : national;
    }
    return digitsOnly ? normalized.replace(/\D/g, '') : formatInternationalPhone(normalized);
  }

  // ---- Filling ----------------------------------------------------------------

  /** Open a portal's upload mode before assigning a file input hidden behind it. */
  async function prepareFileInput(element) {
    if (isShown(element)) return true;
    const scope = element.closest('.form-group, fieldset, [role="group"]') || element.ownerDocument;
    const label = normalize(labelOf(element) || '');
    const labelTokens = new Set(label.split(' ').filter((token) => token.length > 3));
    const genericContext = new Set(['button', 'field', 'file', 'form', 'group', 'input', 'options', 'upload', 'value', 'wrapper']);
    const contextOf = (node) => {
      const parts = [];
      for (let current = node, depth = 0; current && depth < 5; current = current.parentElement, depth += 1) {
        parts.push(current.id, current.className, current.getAttribute?.('data-upload-for'), current.getAttribute?.('aria-controls'));
      }
      return normalize(parts.filter(Boolean).join(' '));
    };
    const inputContext = new Set(contextOf(element).split(' ').filter((token) => token.length >= 5 && !genericContext.has(token)));
    const candidates = buttons(scope)
      .map((button) => {
        const text = button.text;
        const context = contextOf(button.element);
        const contextTokens = new Set(context.split(' ').filter((token) => token.length >= 5 && !genericContext.has(token)));
        const strong = FILE_UPLOAD_RE.test(text);
        const browse = FILE_BROWSE_RE.test(text)
          && /\b(file|resume|cv|document|upload|attachment|allegat|curriculum)\b/i.test(`${text} ${context}`);
        if ((!strong && !browse) || SUBMIT_RE.test(text) || NEXT_RE.test(text) || NOT_ADVANCE_RE.test(text)) return null;
        const sharedContext = [...inputContext].filter((token) => contextTokens.has(token));
        const labelMatch = [...labelTokens].some((token) => normalize(text).includes(token) || contextTokens.has(token));
        const directlyTargetsInput = ['for', 'aria-controls', 'data-for', 'data-upload-for', 'data-target']
          .some((attribute) => button.element.getAttribute(attribute) === element.id);
        // «Browse jobs» is a normal link, not an upload control. A generic
        // «Browse» is accepted only when its text or context points at this
        // file, or when the control shares the input's meaningful context.
        if (browse && !labelMatch && !sharedContext.length) return null;
        // A file word alone is not an association: «Choose jobs» and «Upload
        // portfolio» are both upload-looking, but can belong to another flow.
        // Keep only controls that point at this input or share its label/context.
        const associated = directlyTargetsInput || labelMatch || sharedContext.length > 0;
        if (!associated) return null;
        return {
          ...button,
          score: (strong ? 2 : 1) + sharedContext.length * 5 + (labelMatch ? 5 : 0) + (directlyTargetsInput ? 100 : 0),
        };
      })
      .filter(Boolean);
    // Every candidate above is associated with this input; an unrelated link
    // is never a fallback, even when it appears earlier in the same group.
    const upload = candidates.sort((left, right) => right.score - left.score)[0];
    // Some portals keep a file input visually hidden but still submit it; keep
    // the previous behavior when there is no explicit upload-mode control.
    if (!upload) return true;
    press(upload.element);
    // Some portals keep the native input hidden by design but still accept a
    // DataTransfer. Do not make CSS visibility a prerequisite for assignment.
    await sleep(config.stepMs);
    return true;
  }

  /**
   * Fills one entry. getFile(document) resolves to a File, getFiles(document)
   * to the Files of a requested document (the extension downloads them from
   * the kit's signed links).
   * @returns {Promise<boolean>} true when the page now holds the answer
   */
  async function fillEntry(entry, answer, { getFile, getFiles }) {
    const { element } = entry;
    switch (entry.kind) {
      case 'rich-text': {
        let body = null;
        try { body = element.contentDocument?.body || null; } catch { /* cross-origin editors stay manual */ }
        if (!body || !(body.isContentEditable || body.getAttribute('contenteditable') === 'true')) return false;
        const value = String(answer.value || '');
        const editorDocument = body.ownerDocument;
        body.replaceChildren(...value.replace(/\r\n?/g, '\n').split('\n').map((line) => {
          const paragraph = editorDocument.createElement('p');
          if (line) paragraph.textContent = line;
          else paragraph.appendChild(editorDocument.createElement('br'));
          return paragraph;
        }));
        fire(body, 'input');
        fire(body, 'change');
        if (entry.source?.tagName === 'TEXTAREA') setValue(entry.source, value);
        const actual = [...body.childNodes].map((node) => node.textContent || '').join('\n').replace(/\s+/g, ' ').trim();
        return actual === value.replace(/\s+/g, ' ').trim()
          && (!entry.source || entry.source.value === value);
      }
      case 'file': {
        if (!await prepareFileInput(element)) return false;
        const files = getFiles ? await getFiles(answer.document) : [await getFile(answer.document)].filter(Boolean);
        if (!files.length) return false;
        const view = element.ownerDocument.defaultView;
        const transfer = new view.DataTransfer();
        // Every file of the document when the input takes several, else the first.
        for (const file of element.multiple ? files : files.slice(0, 1)) transfer.items.add(file);
        element.files = transfer.files;
        fire(element, 'input');
        fire(element, 'change');
        // The same optional-parser disclosure rule as the automated runner;
        // decline only a scoped dialog that explicitly permits continuing.
        if (typeof view.CompilaOptionalAutofillDecline === 'function') {
          const button = await waitFor(() => view.CompilaOptionalAutofillDecline()
            && element.ownerDocument.querySelector('[data-aa-autofill-decline="1"]'));
          if (button) {
            try { press(button); } finally { button.removeAttribute('data-aa-autofill-decline'); }
          }
        }
        return Boolean(element.files && element.files.length === (element.multiple ? files.length : 1));
      }
      case 'checkbox':
        if (!element.checked) press(element);
        return element.checked;
      case 'radio': {
        const option = bestOption(entry.options, answer.value, answer.family);
        if (!option) return false;
        if (!option.element.checked) press(option.element);
        return option.element.checked;
      }
      case 'aria-radio': {
        const option = bestOption(entry.options, answer.value, answer.family);
        if (!option) return false;
        press(option.element);
        return true;
      }
      case 'select': {
        const option = bestOption([...element.options].filter(item => !item.matches(':disabled') && !item.closest('optgroup:disabled')).map((item) => ({ element: item, label: item.text })), answer.value, answer.family);
        if (!option) return false;
        setValue(element, option.element.value);
        return true;
      }
      case 'combobox':
        if (entry.widget === 'jquery-selectmenu') {
          const options = [...entry.nativeSelect.options].filter(option => !option.matches(':disabled') && !option.closest('optgroup:disabled')
            && normalize(option.text) === normalize(answer.value));
          if (options.length !== 1) return false;
          const option = options[0];
          press(element);
          const menu = element.ownerDocument.getElementById(entry.ownedList);
          const choices = [...(menu?.querySelectorAll('.ui-menu-item-wrapper, [role="option"]') || [])]
            .filter(item => isShown(item) && normalize(textOf(item)) === normalize(option.text) && item.getAttribute('aria-disabled') !== 'true');
          if (choices.length !== 1) return false;
          press(choices[0]);
          return entry.nativeSelect.value === option.value;
        }
        return chooseInCombobox(element, answer.value, entry.selectLike, answer.family);
      case 'listbox': {
        if (entry.nativeSelect) {
          const option = bestOption([...entry.nativeSelect.options].filter(option => !option.matches(':disabled') && !option.closest('optgroup:disabled')).map(option => ({ element: option, label: option.text })), answer.value, answer.family);
          if (!option) return false;
          press(element);
          const inputs = [...element.ownerDocument.getElementsByName(`multiselect_${entry.nativeSelect.id}`)]
            .filter(input => input.matches('input[type="checkbox"], input[type="radio"]') && input.value === option.element.value);
          if (inputs.length !== 1) return false;
          if (!inputs[0].checked) press(inputs[0]);
          fire(element, 'keydown', { key: 'Escape' });
          return [...entry.nativeSelect.selectedOptions].some(selected => selected.value === option.element.value);
        }
        // Open it, click the option the answer names (lib/portal/fill.mjs: exact label).
        press(element);
        const option = await waitFor(() => bestOption(openOptions(element.ownerDocument, element), answer.value, answer.family));
        if (!option) {
          fire(element, 'keydown', { key: 'Escape' });
          return false;
        }
        press(option.element);
        await sleep(config.stepMs * 2);
        return !isEmpty(entry);
      }
      case 'search-select': {
        // Type, search with Enter, pick the option the answer names, else the one that contains it.
        const query = String(answer.value).slice(0, 60);
        const wanted = normalize(answer.value);
        const findOption = () => {
          const options = openOptions(element.ownerDocument);
          const named = bestOption(options, answer.value, answer.family);
          if (named) return named;
          const containing = options.filter((item) => normalize(item.label).includes(wanted));
          return containing.length === 1 ? containing[0] : null;
        };
        // A related-suite page can lower config.waitMs for fast fixtures, while
        // Workday may still be redrawing the popup asynchronously. Keep the
        // retry count bounded but allow one second for each observable phase.
        const searchWaitMs = Math.max(config.waitMs, 1000);
        const open = async (reset = false) => {
          // Workday's controlled input may ignore a repeated identical query
          // after a swallowed option press. Clear the query first so the
          // second Enter represents a fresh search, not a duplicate state
          // update.
          if (reset) {
            setValue(element, '');
            await sleep(config.stepMs);
          }
          setValue(element, query);
          fire(element, 'keydown', { key: 'Enter', code: 'Enter' });
          return waitFor(findOption, searchWaitMs);
        };
        // Some Workday tenants leave the option node mounted while the first
        // synthetic press is swallowed during the popup redraw. Others close
        // the popup and replace it without committing a pill. Reopen the
        // query for each bounded attempt so a redraw cannot make us press the
        // same stale option node twice; the pill remains the only proof that
        // the choice was accepted.
        for (let attempt = 0; attempt < 2; attempt += 1) {
          if (!isEmpty(entry)) return true;
          const option = await open(attempt > 0);
          // A redraw can replace the popup between Enter and the option
          // becoming readable. Keep the bounded retry contract instead of
          // reporting a missing answer before the second open.
          if (!option) {
            fire(element, 'keydown', { key: 'Escape', code: 'Escape' });
            continue;
          }
          press(option.element);
          if (await waitFor(() => !isEmpty(entry), searchWaitMs)) return true;
          // A swallowed press may leave Workday's old listbox open. Close it
          // before the single bounded re-open so the next Enter starts a fresh
          // query instead of reusing stale popup state.
          fire(element, 'keydown', { key: 'Escape', code: 'Escape' });
        }
        return false;
      }
      case 'date':
        return chooseDate(element, answer.value);
      case 'ui5-date': {
        // Typed into its own input in the pattern it states, then committed by its input and change events.
        const inner = element.shadowRoot?.querySelector('input');
        const date = parseDate(answer.value);
        if (!inner || !date) return false;
        const pattern = /dd/.test(entry.pattern) && /MM/.test(entry.pattern) && /yyyy/.test(entry.pattern) ? entry.pattern : 'dd.MM.yyyy';
        const text = pattern.replace('yyyy', String(date.year)).replace('MM', String(date.month).padStart(2, '0')).replace('dd', String(date.day).padStart(2, '0'));
        // setValue raises its input and change: no Enter, which submits SuccessFactors' form.
        setValue(inner, text);
        await sleep(config.stepMs);
        return String(element.value || '') === text;
      }
      default: {
        let value = String(answer.value);
        if (entry.kind === 'native-date' || answer.family === 'birthDate') value = formatForInput(element, value);
        if (answer.family === 'phone' || entry.type === 'tel') value = phoneFor(element, value);
        const max = Number(element.getAttribute('maxlength')) || 0;
        if (max > 0 && value.length > max) value = value.slice(0, max);
        setValue(element, value);
        return String(element.value) === value;
      }
    }
  }

  function buttons(doc) {
    return [...doc.querySelectorAll('button, [role="button"], input[type="submit"], input[type="button"], a[href]')]
      .filter(isShown)
      .map((element) => ({ element, text: (textOf(element) || element.getAttribute('value') || element.getAttribute('aria-label') || '').trim() }))
      .filter((button) => button.text);
  }
  function cookieManagerSurfaceIsLive(element) {
    for (let node = element.parentElement; node; node = node.parentElement) {
      const marker = [node.id, node.className, node.getAttribute('role'), node.getAttribute('aria-label')]
        .filter(Boolean).join(' ');
      if (!COOKIE_MANAGER_SURFACE_RE.test(marker)) continue;
      if (node.matches('form, [role="form"]')) continue;
      if (!COOKIE_WORD_RE.test(textOf(node))) continue;
      return true;
    }
    return false;
  }
  function cookieControlIsActive(button) {
    const element = button.element;
    const manageConsent = COOKIE_MANAGE_CONSENT_RE.test(button.text);
    const preferenceControl = COOKIE_CUSTOMIZE_RE.test(button.text) || manageConsent;
    if (preferenceControl && element.closest('form, [role="form"]')) return false;
    if (element.closest('header, nav, footer, [role="navigation"], [role="contentinfo"]')) return false;
    if (manageConsent) return cookieManagerSurfaceIsLive(element);
    for (let node = element; node && node !== element.ownerDocument.body; node = node.parentElement) {
      const marker = [node.id, node.className, node.getAttribute('role'), node.getAttribute('aria-label')]
        .filter(Boolean).join(' ');
      if (COOKIE_MARKER_RE.test(marker)) {
        if (!COOKIE_ACTIVE_SURFACE_RE.test(marker)) continue;
        return COOKIE_WORD_RE.test(`${marker} ${textOf(node)}`);
      }
      if (node.matches('dialog, [role="dialog"], [aria-modal="true"]')) return COOKIE_WORD_RE.test(textOf(node));
    }
    return false;
  }
  const isDisabled = (element) => element.disabled || element.getAttribute('aria-disabled') === 'true';

  /** The step button (never a send, a sign-in, a way back or out). */
  function nextButton(doc) {
    return buttons(doc).find((button) => NEXT_RE.test(button.text) && !SUBMIT_RE.test(button.text)
      && !SOCIAL_RE.test(button.text) && !NOT_ADVANCE_RE.test(button.text) && button.element.tagName !== 'A') || null;
  }
  /** The send button: highlighted for Valerie, never pressed. */
  function finalButton(doc) {
    // Fincons/JazzHR renders «SUBMIT APPLICATION» as a plain anchor. It is
    // recognized and highlighted here; content.js only watches it and never
    // presses a final control.
    return buttons(doc).find((button) => (SUBMIT_RE.test(button.text) || OWNER_EXTENSION_FINAL_RE.test(button.text))
      && (button.element.tagName !== 'A' || PLAIN_FINAL_RE.test(button.text) || OWNER_EXTENSION_FINAL_RE.test(button.text))) || null;
  }

  /**
   * One pass on the page: answers every empty question the kit can answer.
   * @returns {Promise<{filled:string[], missing:Array<{label:string, answer:string}>, failed:string[], entries:number}>}
   */
  const anonymousUploadIds = new WeakMap();
  let anonymousUploadCounter = 0;
  function uploadControlId(element) {
    const stable = element.getAttribute('data-aa-id') || element.id;
    if (stable) return stable;
    // A name or label can be shared by several controls. Without a stable DOM
    // id, remember this node only; a replacement node needs its own receipt.
    if (!anonymousUploadIds.has(element)) anonymousUploadIds.set(element, `anonymous-${++anonymousUploadCounter}`);
    return anonymousUploadIds.get(element);
  }

  /** How many files the candidate gave for what goes into a field: one, or those of the requested documents. */
  function filesGiven(kit, which) {
    if (!String(which).startsWith('extra_')) return 1;
    return (kit?.documents?.extra || []).filter((item) => which === 'extra_all' || item.slot === which)
      .reduce((sum, item) => sum + (item.files || []).length, 0);
  }

  async function fillPage(doc, kit, { getFile, getFiles, attempts, uploaded = new Set() }) {
    const filled = [];
    const missing = [];
    const failed = [];
    const filesLeft = [];
    const entries = collect(doc, kit?.channelType);
    const cvControls = entries.filter(entry => entry.kind === 'file' && answerFor(entry, kit)?.document === 'cv');
    const preferredCv = new Set(preferredDocumentControls(cvControls));
    for (const entry of entries) {
      if (cvControls.includes(entry) && !preferredCv.has(entry)) continue;
      if (entry.nativeContractUnavailable === true) {
        failed.push(entry.label || entry.kind);
        missing.push({ label: entry.label || entry.kind, answer: '', reason: 'native_contract_unavailable' });
        continue;
      }
      // A portal can ship an optional marketing, newsletter or talent-pool box already ticked. The owner's
      // policy declines marketing (DECISIONS.md 2026-11-09): without the candidate's explicit «yes» it is
      // unticked before the submit.
      if (entry.kind === 'checkbox' && entry.element?.checked && !entry.required
        && isOptionalPurpose((entry.labels || [entry.label]).filter(Boolean).join(' '))
        && answerFor(entry, kit)?.check !== true) {
        press(entry.element);
        (entry.element.checked ? failed : filled).push(entry.label || entry.kind);
        continue;
      }
      if (!isEmpty(entry)) continue;
      const answer = answerFor(entry, kit);
      const documentKey = answer?.document ? `${doc.defaultView.location.href}|${answer.document}|${uploadControlId(entry.element)}` : '';
      if (documentKey && uploaded.has(documentKey)) continue;
      if (!answer) {
        if (entry.required) missing.push({ label: entry.label || entry.kind, answer: '' });
        continue;
      }
      // At most twice per control: a portal that clears it again is left to Valerie.
      const tries = (attempts.get(entry.element) || 0) + 1;
      attempts.set(entry.element, tries);
      if (tries > 2) {
        failed.push(entry.label);
        if (entry.required) missing.push({ label: entry.label, answer: answer.value || answer.document || '' });
        continue;
      }
      const ok = await fillEntry(entry, answer, { getFile, getFiles }).catch(() => false);
      if (ok && documentKey) uploaded.add(documentKey);
      (ok ? filled : failed).push(entry.label || entry.kind);
      // The field takes one file, or a download failed: the files left out are named, never dropped in silence.
      const left = ok && answer.document ? filesGiven(kit, answer.document) - (entry.element.files?.length || 0) : 0;
      if (left > 0) filesLeft.push(`${entry.label || entry.kind}: ${left === 1 ? 'un altro file' : `altri ${left} file`} da allegare a mano`);
      if (!ok && entry.required) missing.push({ label: entry.label, answer: answer.value || answer.document || '' });
    }
    return { filled, missing, failed, filesLeft, entries: entries.length };
  }

  /**
   * What the page is: the posting (start the application), a step, the last
   * page, the confirmation. «Candidarsi» is pressed only on the posting,
   * before this tab saw any application form (sawForm): on a review page with
   * no field, «Invia candidatura» is the send button, never a start.
   */
  function pageState(doc, { sawForm = false, channelType = '' } = {}) {
    const text = visibleTextOf(doc.body);
    if (REFUSED_RE.test(text)) return { kind: 'refused' };
    // An error page may retain generic thank-you copy; refusal is authoritative.
    const visibleConfirmation = CONFIRM_RE.test(text);
    const hiddenConfirmation = !visibleConfirmation && CONFIRM_RE.test(String(doc.body?.textContent || '').replace(/\s+/g, ' '));
    if (visibleConfirmation || hiddenConfirmation) {
      const activeApplicationForm = hasActiveApplicationForm(doc, channelType);
      // A portal can keep its receipt in a hidden template while the live form
      // is still open. Accept success only after visible application controls
      // from that form have disappeared; hidden uploads and unrelated page
      // forms do not keep a real receipt pending.
      if (visibleConfirmation && !activeApplicationForm) return { kind: 'confirmed' };
      // A hidden receipt plus an unrelated active form is not a reason to fill
      // that form with candidate data or to mark the order as sent.
      if (hiddenConfirmation && !activeApplicationForm) return { kind: 'unknown', suppressFill: true };
    }
    const next = nextButton(doc);
    if (VERIFY_RE.test(text) && !collect(doc, channelType).some((entry) => entry.required) && !next && !finalButton(doc)) return { kind: 'verify' };
    const required = collect(doc, channelType).filter((entry) => entry.required).length;
    if (!sawForm && !next && !required) {
      const start = buttons(doc).find((button) => startsApplication(button.text) && !SOCIAL_RE.test(button.text)
        && !/^(conferma|confirm|bestatig|confirmer|invia|send|absenden|envoyer|submit)/i.test(normalize(button.text)));
      if (start) return { kind: 'posting', start: start.element };
    }
    const final = finalButton(doc);
    if (next && !(final && isDisabled(next.element))) return { kind: 'step', next: next.element, nextDisabled: isDisabled(next.element), final: final?.element || null };
    if (final) return { kind: 'final', final: final.element };
    return { kind: 'unknown' };
  }

  /** A cookie banner in the way: refuse the non-essential cookies when offered. */
  function cookieRefusal(doc) {
    const available = buttons(doc).filter(cookieControlIsActive);
    return available.find((button) => COOKIE_REJECT_RE.test(button.text))?.element
      || available.find((button) => COOKIE_CUSTOMIZE_RE.test(button.text) || COOKIE_MANAGE_CONSENT_RE.test(button.text))?.element
      || null;
  }

  /** What changes when the portal moves to another step. */
  function pageSignature(doc, channelType = '') {
    return `${doc.defaultView.location.pathname}|${collect(doc, channelType).map((entry) => `${entry.kind}:${normalize(entry.label)}`).join('|')}`;
  }


  // ---- Portal accounts (SuccessFactors and every ATS that asks for one) ------
  // The CAPTCHA of a registration is Valerie's; the password and the e-mail
  // that follows (link or one-time code) are not: the queue keeps the account
  // on the order's alias and the extension types what it is given.
  const CODE_LABEL_RE = /\b(code|codice|otp|pin|token)\b|bestätigungs|verifizierungs|verifica|vérification|einmal(?:passwort|kennwort|code)/i;
  const NOT_CODE_RE = /postal|postleitzahl|\bplz\b|\bzip\b|\bcap\b|country|land|vorwahl|prefix|prefisso|promo|coupon|captcha|telefon|phone|cellulare|mobile/i;
  const ACCOUNT_SUBMIT_RE = /(create|register|sign ?up|sign ?in|log ?in|konto|registr|anmeld|einloggen|accedi|crea|continu|weiter|avanti|submit|senden|absenden|inscri|connexion|se connecter|créer)/i;
  const CODE_SUBMIT_RE = /(verif|confirm|bestätig|bestatig|conferma|activ|aktivier|attiva|submit|senden|absenden|weiter|continu|avanti|invia|valid|ok)/i;
  const RESEND_RE = /(resend|erneut|nochmals|neu senden|re-?invia|invia di nuovo|renvoy|cancel|abbrech|annulla|back|zurück|indietro)/i;
  const CAPTCHA_SELECTOR = 'iframe[src*="recaptcha"], iframe[src*="hcaptcha"], iframe[src*="turnstile"], .g-recaptcha, .h-captcha, [data-sitekey], img[src*="captcha" i], img[alt*="captcha" i], input[name*="captcha" i], input[id*="captcha" i]';

  function enterableInputs(doc) {
    return [...doc.querySelectorAll('input, textarea')].filter((element) => {
      const type = (element.getAttribute('type') || 'text').toLowerCase();
      return !['hidden', 'submit', 'button', 'image', 'reset', 'checkbox', 'radio', 'file'].includes(type)
        && !element.disabled && !element.readOnly && isShown(element);
    });
  }

  const hintOf = (element) => `${labelOf(element) || ''} ${element.getAttribute('name') || ''} ${element.id || ''} ${element.getAttribute('aria-label') || ''} ${element.getAttribute('placeholder') || ''} ${element.getAttribute('autocomplete') || ''}`;

  /** A one-time code asked on its own page (no e-mail, no password to create). */
  function codeInputOf(doc) {
    const inputs = enterableInputs(doc);
    if (!inputs.length || inputs.length > 2) return null;
    if (inputs.some((element) => (element.getAttribute('type') || '').toLowerCase() === 'email' || /e-?mail/i.test(hintOf(element)))) return null;
    const field = inputs.find((element) => {
      const hint = hintOf(element);
      return (CODE_LABEL_RE.test(hint) || /one-time-code/i.test(element.getAttribute('autocomplete') || '')) && !NOT_CODE_RE.test(hint);
    });
    return field || null;
  }

  /**
   * The page asks for an account: a registration (two password fields), a
   * sign-in (one), or the one-time code that follows. An application form
   * with a password inside it (it also uploads a file) is no account page.
   * @returns {null|{kind:'create'|'sign_in'|'code', email:Element|null, passwords:Element[], code:Element|null, submit:Element|null, captcha:boolean}}
   */
  function accountPage(doc) {
    if ([...doc.querySelectorAll('input[type="file"]')].some(isShown)) return null;
    const code = codeInputOf(doc);
    const submitOf = (scope, re) => {
      const inScope = buttons(scope === doc ? doc : scope).filter((button) => re.test(button.text) && !RESEND_RE.test(button.text)
        && !SOCIAL_RE.test(button.text) && button.element.tagName !== 'A');
      const typed = inScope.find((button) => (button.element.getAttribute('type') || '').toLowerCase() === 'submit');
      return (typed || inScope[0])?.element || null;
    };
    if (code) {
      const scope = code.closest('form') || doc;
      return { kind: 'code', email: null, passwords: [], code, submit: submitOf(scope, CODE_SUBMIT_RE), captcha: false };
    }
    const passwords = enterableInputs(doc).filter((element) => (element.getAttribute('type') || '').toLowerCase() === 'password');
    if (!passwords.length || passwords.length > 3) return null;
    const scope = passwords[0].closest('form') || doc;
    const email = enterableInputs(scope).find((element) => (element.getAttribute('type') || '').toLowerCase() === 'email')
      || enterableInputs(scope).find((element) => (element.getAttribute('type') || 'text').toLowerCase() !== 'password'
        && /e-?mail|user ?name|benutzer|login|utente|identifiant/i.test(hintOf(element))) || null;
    if (!email) return null;
    return {
      kind: passwords.length >= 2 ? 'create' : 'sign_in',
      email, passwords, code: null,
      submit: submitOf(scope, ACCOUNT_SUBMIT_RE),
      captcha: [...scope.querySelectorAll(CAPTCHA_SELECTOR)].some(isShown) || [...doc.querySelectorAll(CAPTCHA_SELECTOR)].some(isShown),
    };
  }

  /**
   * Types the account's e-mail and password (and the repeat of it) where they
   * are empty; the code field when `code` is given. Never presses anything.
   * @returns {boolean} whether every field now holds its value
   */
  function fillAccountPage(page, credentials = {}, code = '') {
    let complete = true;
    const put = (element, value) => {
      if (!element || !value) { complete = false; return; }
      if (element.value !== value) setValue(element, value);
      if (element.value !== value) complete = false;
    };
    if (page.kind === 'code') {
      put(page.code, code);
      return complete;
    }
    put(page.email, credentials.email);
    for (const field of page.passwords) put(field, credentials.password);
    return complete;
  }

  root.CompilaCandidatura = {
    BIRTH_FIELD_RE, DATE_OF_BIRTH_RE, BIRTH_LOCATION_RE, NEXT_RE, SUBMIT_RE, CONFIRM_RE, REFUSED_RE, APPLY_RE, APPLY_LATER_RE, NOT_ADVANCE_RE, COOKIE_REJECT_RE, COOKIE_CUSTOMIZE_RE, COOKIE_MANAGE_CONSENT_RE, VERIFY_RE,
    config, normalize, textOf, labelOf, questionOf, collect, isEmpty, answerFor, bestOption,
    parseDate, formatForInput, phoneFor, fillEntry, fillPage, pageState, cookieRefusal,
    pageSignature, nextButton, finalButton, press, setValue, sleep,
    accountPage, fillAccountPage,
  };
})(globalThis);
