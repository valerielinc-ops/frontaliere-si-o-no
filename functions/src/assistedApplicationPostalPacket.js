import { readFile } from 'node:fs/promises';
import { cvToSend } from './assistedApplicationDocxInPlace.js';
import { documentFilesOf, photoFilesOf, requiredDocumentsFor } from './assistedApplicationExtraDocuments.js';
import { isAssistedApplicationCvKey } from './assistedApplicationCvCheck.js';

export const POSTAL_PACKET_MAX_SOURCE_BYTES = 48 * 1024 * 1024;
export const POSTAL_PACKET_CONTENT_TYPE = 'application/pdf';
export const POSTAL_PACKET_FILE_NAME = 'dossier-candidatura-cartacea.pdf';

const MARGIN = 46;
const MAX_PAGES = 240;
// Kept for the cover, the letter to copy and the index: the files share the others, and one that does not fit is printed apart.
const OWN_PAGES = 24;
// pdf-lib's PageSizes.A4, spelled out so the library is loaded only when a packet is built.
const A4 = [595.28, 841.89];

// pdf-lib and fontkit (~12 MB resident) are loaded by the first packet, not by every cold start of a function
// that only reads postalPacketReadiness (functions/tests/functions-import-weight.test.ts).
let pdfLib = null;
async function loadPdfLib() {
  if (!pdfLib) {
    const [fontkitModule, lib] = await Promise.all([import('@pdf-lib/fontkit'), import('pdf-lib')]);
    pdfLib = { fontkit: fontkitModule.default, PDFDocument: lib.PDFDocument, rgb: lib.rgb };
  }
  return pdfLib;
}
const PHOTO_WIDTH = 35 * 72 / 25.4;
const PHOTO_HEIGHT = 45 * 72 / 25.4;
// What the packet holds as it is, and the images turned into a page of it. Every other file the candidate gave
// (a Word file, a HEIC photo, an unknown format) stays on the order and is listed as «print it apart»: it never
// holds the packet back and never goes missing without a word.
const SUPPORTED_TYPES = new Set(['pdf', 'jpg', 'png']);
const CONVERTIBLE_TYPES = new Set(['webp', 'gif', 'tiff', 'avif']);
/** Whether a file of this type becomes pages of the packet. */
export const joinsPostalPacket = (type) => SUPPORTED_TYPES.has(type) || CONVERTIBLE_TYPES.has(type);

export class PostalPacketError extends Error {
  constructor(code, status = 409, details = {}) {
    super(code);
    this.name = 'PostalPacketError';
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

const safeText = (value) => String(value ?? '')
  .replace(/\r/g, '')
  .replace(/\u00a0/g, ' ')
  .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ')
  .trim();

const COPY = {
  it: {
    title: 'Dossier per la candidatura cartacea',
    packetNote: 'Questo unico PDF riunisce le istruzioni postali e i documenti forniti. Le pagine iniziali e gli indici sono solo di servizio: non inserirli nella busta. Stampa e spedisci le pagine dei documenti; ricopia a mano la lettera indicata e non spedire le pagine contrassegnate. Aggiungi gli originali cartacei richiesti dal bando. Le scansioni locali sono unite su questo dispositivo. Le copie stampabili dei PDF firmati sono incluse, ma la firma digitale non viene mantenuta: conserva il file originale e allegalo separatamente se il bando richiede la verifica digitale.',
    job: 'Candidatura', recipient: 'Destinatario', address: 'Indirizzo postale', deadline: 'Scadenza',
    marking: 'Dicitura sulla busta', instructions: 'Istruzioni di spedizione', form: 'Modulo ufficiale',
    checklist: 'Documenti richiesti', included: 'incluso nel PDF', local: 'documento locale; vedere l’indice delle scansioni unite, se presente', manual: 'da aggiungere fisicamente',
    prepared: 'segnato come preparato; aggiungere fisicamente', exempt: 'esente', missing: 'non incluso', signedPrintableShort: 'copia stampabile inclusa; conserva l’originale firmato se serve la verifica digitale',
    files: 'Indice dei documenti digitali - NON SPEDIRE QUESTA PAGINA', includedStatus: 'incluso nel PDF', signedOriginalNote: 'copia stampabile inclusa; conserva e allega separatamente il file originale se il bando richiede la verifica della firma digitale', letterTitle: 'Bozza della lettera manoscritta - NON spedire questa pagina',
    letterNote: 'Ricopia a mano la bozza qui sotto. Completa il termine di disponibilità nella riga dedicata. Inserisci nella busta la lettera scritta a mano, non questa stampa.',
    availability: 'Termine di disponibilità: ______________________________________________',
    noLetter: 'La bozza della lettera non è disponibile. Chiedi assistenza prima di spedire.',
    resident: 'domiciliato/a nel Comune', employee: 'dipendente comunale',
    includedFile: 'allegato digitale', passportPhoto: 'Fotografia formato passaporto - stampa nel riquadro; verifica dimensioni e qualità prima di spedirla.',
    manualNote: 'Controlla nel bando se serve aggiungere anche un originale cartaceo. Le scansioni non sostituiscono gli originali quando sono richiesti.',
    separate: 'da stampare a parte e aggiungere alla busta', separateFile: 'NON incluso: questo file non si può unire al PDF. Apri l’originale, stampalo e aggiungilo alla busta',
    noFiles: 'Nessun documento digitale da allegare a questo dossier.',
  },
  en: {
    title: 'Paper application packet',
    packetNote: 'This single PDF brings together the mailing instructions and the documents provided. The opening pages and indexes are for guidance only: do not put them in the envelope. Print and mail the document pages; copy the indicated letter by hand and do not mail pages marked as instructions. Add any paper originals required by the posting. Local scans are merged on this device. Printable copies of digitally signed PDFs are included, but the digital signatures are not preserved: keep the original file and attach it separately if the posting requires digital verification.',
    job: 'Application', recipient: 'Recipient', address: 'Mailing address', deadline: 'Deadline',
    marking: 'Text for the envelope', instructions: 'Mailing instructions', form: 'Official form',
    checklist: 'Required documents', included: 'included in this PDF', local: 'local document; see the index of merged scans, if included', manual: 'add separately on paper',
    prepared: 'marked prepared; add separately on paper', exempt: 'exempt', missing: 'not included', signedPrintableShort: 'printable copy included; keep the signed original if digital verification is required',
    files: 'Index of digital documents - DO NOT MAIL THIS PAGE', includedStatus: 'included in this PDF', signedOriginalNote: 'printable copy included; keep and attach the original separately if the posting requires digital signature verification', letterTitle: 'Handwritten letter draft - DO NOT MAIL THIS PAGE',
    letterNote: 'Copy the draft below by hand. Complete the availability term on the marked line. Put the handwritten letter in the envelope, not this printout.',
    availability: 'Availability date/term: ______________________________________________',
    noLetter: 'The letter draft is unavailable. Ask for assistance before mailing.',
    resident: 'domiciled in the municipality', employee: 'municipal employee',
    includedFile: 'digital attachment', passportPhoto: 'Passport-size photograph - print in the frame; check its dimensions and quality before mailing.',
    manualNote: 'Check the posting to see whether any paper original must also be added. A scan does not replace an original when one is required.',
    separate: 'print it separately and add it to the envelope', separateFile: 'NOT included: this file cannot be merged into the PDF. Open your original, print it and add it to the envelope',
    noFiles: 'There are no digital documents to attach to this packet.',
  },
  de: {
    title: 'Unterlagenpaket für die Papierbewerbung',
    packetNote: 'Dieses PDF enthält Versandhinweise und die bereitgestellten Unterlagen. Die ersten Seiten und Verzeichnisse dienen nur der Orientierung und gehören nicht in den Umschlag. Drucke nur die Dokumentseiten aus; schreibe den angegebenen Brief von Hand ab und versende keine als Hinweis markierten Seiten. Füge verlangte Papieroriginale hinzu. Lokale Scans werden auf diesem Gerät zusammengeführt. Druckbare Kopien digital signierter PDFs sind enthalten, die digitale Signatur bleibt jedoch nicht erhalten: Bewahre die Originaldatei auf und lege sie separat bei, falls die Ausschreibung eine digitale Prüfung verlangt.',
    job: 'Bewerbung', recipient: 'Empfänger', address: 'Postadresse', deadline: 'Frist',
    marking: 'Vermerk auf dem Umschlag', instructions: 'Versandhinweise', form: 'Offizielles Formular',
    checklist: 'Erforderliche Unterlagen', included: 'in diesem PDF enthalten', local: 'lokales Dokument; siehe Verzeichnis der eingefügten Scans, falls vorhanden', manual: 'auf Papier separat beilegen',
    prepared: 'als vorbereitet markiert; separat beilegen', exempt: 'befreit', missing: 'nicht enthalten', signedPrintableShort: 'druckbare Kopie enthalten; Original bei erforderlicher digitaler Prüfung aufbewahren',
    files: 'Verzeichnis der digitalen Unterlagen - DIESE SEITE NICHT VERSENDEN', includedStatus: 'in diesem PDF enthalten', signedOriginalNote: 'druckbare Kopie enthalten; Original separat aufbewahren und beilegen, falls die Ausschreibung eine digitale Signaturprüfung verlangt', letterTitle: 'Entwurf des handschriftlichen Anschreibens - NICHT VERSENDEN',
    letterNote: 'Schreibe den folgenden Entwurf von Hand ab. Ergänze die Verfügbarkeit in der markierten Zeile. Lege den handschriftlichen Brief bei, nicht diesen Ausdruck.',
    availability: 'Verfügbarkeit ab: ______________________________________________',
    noLetter: 'Der Briefentwurf ist nicht verfügbar. Bitte vor dem Versand Hilfe anfordern.',
    resident: 'in der Gemeinde wohnhaft', employee: 'Gemeindeangestellte/r',
    includedFile: 'digitale Beilage', passportPhoto: 'Passfoto - im Rahmen ausdrucken; Grösse und Qualität vor dem Versand prüfen.',
    manualNote: 'Prüfe in der Ausschreibung, ob Papieroriginale zusätzlich beigelegt werden müssen. Ein Scan ersetzt kein verlangtes Original.',
    separate: 'separat ausdrucken und in den Umschlag legen', separateFile: 'NICHT enthalten: Diese Datei lässt sich nicht in das PDF einfügen. Öffne das Original, drucke es aus und lege es in den Umschlag',
    noFiles: 'Diesem Paket sind keine digitalen Unterlagen beigefügt.',
  },
  fr: {
    title: 'Dossier de candidature papier',
    packetNote: 'Ce PDF unique rassemble les instructions d’envoi et les documents fournis. Les premières pages et les index servent uniquement de guide : ne les mettez pas dans l’enveloppe. Imprimez et envoyez les pages des documents ; recopiez la lettre indiquée à la main et n’envoyez pas les pages marquées comme instructions. Ajoutez les originaux papier exigés par l’annonce. Les scans locaux sont fusionnés sur cet appareil. Les copies imprimables des PDF signés numériquement sont incluses, mais la signature numérique n’est pas conservée : gardez le fichier original et joignez-le séparément si l’annonce exige une vérification numérique.',
    job: 'Candidature', recipient: 'Destinataire', address: 'Adresse postale', deadline: 'Échéance',
    marking: 'Mention sur l’enveloppe', instructions: 'Instructions d’envoi', form: 'Formulaire officiel',
    checklist: 'Documents requis', included: 'inclus dans ce PDF', local: 'document local ; voir la liste des scans fusionnés, le cas échéant', manual: 'à ajouter séparément sur papier',
    prepared: 'indiqué comme préparé ; à ajouter séparément', exempt: 'dispensé', missing: 'non inclus', signedPrintableShort: 'copie imprimable incluse ; conservez l’original si une vérification numérique est requise',
    files: 'Index des documents numériques - NE PAS ENVOYER CETTE PAGE', includedStatus: 'inclus dans ce PDF', signedOriginalNote: 'copie imprimable incluse ; conservez et joignez séparément l’original si l’annonce exige la vérification de la signature numérique', letterTitle: 'Projet de lettre manuscrite - NE PAS ENVOYER CETTE PAGE',
    letterNote: 'Recopiez le projet ci-dessous à la main. Complétez le délai de disponibilité sur la ligne indiquée. Joignez la lettre manuscrite, pas cette impression.',
    availability: 'Délai de disponibilité : ______________________________________________',
    noLetter: 'Le projet de lettre est indisponible. Demandez de l’aide avant l’envoi.',
    resident: 'domicilié dans la commune', employee: 'employé communal',
    includedFile: 'pièce jointe numérique', passportPhoto: 'Photo format passeport - imprimez-la dans le cadre ; vérifiez ses dimensions et sa qualité avant l’envoi.',
    manualNote: 'Vérifiez dans l’annonce si un original papier doit aussi être ajouté. Un scan ne remplace pas un original exigé.',
    separate: 'à imprimer séparément et à ajouter à l’enveloppe', separateFile: 'NON inclus : ce fichier ne peut pas être fusionné dans le PDF. Ouvrez l’original, imprimez-le et ajoutez-le à l’enveloppe',
    noFiles: 'Aucun document numérique à joindre à ce dossier.',
  },
};

const copyFor = (locale) => COPY[String(locale || '').slice(0, 2).toLowerCase()] || COPY.it;
const cleanName = (value) => safeText(value).replace(/[\\/:*?"<>|]/g, '_').slice(0, 160) || 'documento';

export function postalPacketChecklistStatus(locale, status) {
  const copy = copyFor(locale);
  return copy[status] || copy.missing;
}

export function postalPacketExemptionLabel(locale, reason) {
  const copy = copyFor(locale);
  return reason === 'municipal_employee' ? copy.employee : copy.resident;
}

const exemptionOf = (document, flow) => {
  const reason = flow?.documents?.[document.id]?.exemption;
  return (document.exemptions || []).includes(reason) ? reason : '';
};

/** Include only materials the candidate must submit; an exempt document must not reappear as an attachment. */
export function postalPacketSources({ order, orderId, flow, draft }) {
  const requested = requiredDocumentsFor(draft, flow);
  const filesForDocument = (document) => document.kind === 'photo'
    ? photoFilesOf(flow, orderId, document) : documentFilesOf(flow, orderId, document.id);
  const selected = cvToSend(draft, flow, order);
  const cvRequirement = requested.find((document) => document.id === 'curriculum_vitae');
  const cv = cvRequirement && exemptionOf(cvRequirement, flow) ? null : {
    key: selected.key,
    type: selected.extension,
    size: selected.cv === 'original'
      ? (order?.cvFileCheck?.key === selected.key ? Number(order.cvFileCheck.size) || 0 : 0)
      : selected.cv === 'tailored' ? Number(draft?.tailoredCv?.size) || 0 : 0,
    name: selected.cv === 'original'
      ? order?.cvFileName || selected.key.split('/').pop() || 'CV'
      : selected.cv === 'inplace' ? 'CV_adattato.docx' : 'CV_adattato.pdf',
  };
  const documents = requested.filter((document) => document.id !== 'curriculum_vitae' && !document.localOnly && !exemptionOf(document, flow)).flatMap((document) => (
    filesForDocument(document).map((file) => ({
      ...file,
      label: document.label,
      documentId: document.id,
      purpose: document.id === 'passport_photo' ? 'passport_photo' : 'document',
    }))
  ));
  // The applicant needs the draft to copy by hand even when the posting
  // explicitly lists a handwritten letter as a required document.
  const letterRequirement = requested.find((document) => document.id === 'handwritten_letter');
  const includeHandwrittenLetter = !letterRequirement || !exemptionOf(letterRequirement, flow);
  const localDocuments = requested
    .filter((document) => document.localOnly && !exemptionOf(document, flow))
    .map(({ id, label, required }) => ({ id, label, required }));
  const missingDocuments = requested
    .filter((document) => document.required && document.id !== 'curriculum_vitae' && !document.localOnly
      && document.delivery !== 'service' && !exemptionOf(document, flow))
    .filter((document) => filesForDocument(document).length === 0)
    .map((document) => document.label);
  if (cvRequirement?.required && !exemptionOf(cvRequirement, flow) && !cv?.key) missingDocuments.unshift(cvRequirement.label);
  // What cannot be a page of the packet, for its format or because the packet is full, is printed apart.
  let room = POSTAL_PACKET_MAX_SOURCE_BYTES;
  const setApart = (type, size) => {
    if (!joinsPostalPacket(String(type || '').toLowerCase()) || size > room) return true;
    room -= size;
    return false;
  };
  if (cv) cv.separate = setApart(cv.type, Number(cv.size) || 0);
  for (const file of documents) file.separate = setApart(file.detectedType, Number(file.size) || 0);
  return { cv, documents, includeHandwrittenLetter, localDocuments, missingDocuments };
}

/** Preflight format and actual stored source sizes before approving a postal packet. */
export function postalPacketReadiness({ order, orderId, flow, draft }) {
  const { cv, documents, localDocuments, missingDocuments } = postalPacketSources({ order, orderId, flow, draft });
  const unsupportedFiles = cv && (!cv.key || !isAssistedApplicationCvKey(orderId, cv.key)) ? ['CV'] : [];
  const separateFiles = [...(cv?.key && cv.separate ? [cleanName(cv.name)] : []), ...documents.filter((file) => file.separate).map((file) => cleanName(file.name))];
  const sourceSizes = [...(cv && !cv.separate ? [cv.size] : []), ...documents.filter((file) => !file.separate).map((file) => Number(file.size) || 0)];
  const missingSizes = sourceSizes.some((size) => !Number.isSafeInteger(size) || size <= 0);
  const sourceBytes = sourceSizes.reduce((sum, size) => sum + (Number.isSafeInteger(size) && size > 0 ? size : 0), 0);
  const tooLarge = sourceBytes > POSTAL_PACKET_MAX_SOURCE_BYTES;
  return {
    ready: unsupportedFiles.length === 0 && missingDocuments.length === 0 && !missingSizes && !tooLarge,
    unsupportedFiles,
    separateFiles: [...new Set(separateFiles)].slice(0, 12),
    missingDocuments: [...new Set(missingDocuments)].slice(0, 16),
    localDocuments,
    missingSizes,
    tooLarge,
    sourceBytes,
    maxBytes: POSTAL_PACKET_MAX_SOURCE_BYTES,
  };
}

function wrap(text, font, size, width) {
  const lines = [];
  for (const paragraph of String(text || '').split('\n')) {
    const words = paragraph.trim().split(/\s+/).filter(Boolean);
    if (!words.length) {
      lines.push('');
      continue;
    }
    let line = '';
    for (const word of words) {
      const candidate = line ? `${line} ${word}` : word;
      if (font.widthOfTextAtSize(candidate, size) <= width) {
        line = candidate;
        continue;
      }
      if (line) lines.push(line);
      line = '';
      for (const char of word) {
        const next = line + char;
        if (line && font.widthOfTextAtSize(next, size) > width) {
          lines.push(line);
          line = char;
        } else line = next;
      }
    }
    if (line) lines.push(line);
  }
  return lines;
}

class PacketWriter {
  constructor(pdf, regular, bold, continuationTitle) {
    this.pdf = pdf;
    this.regular = regular;
    this.bold = bold;
    this.continuationTitle = continuationTitle;
    this.page = null;
    this.y = 0;
    this.newPage();
  }

  newPage(title = this.continuationTitle) {
    if (this.pdf.getPageCount() >= MAX_PAGES) throw new PostalPacketError('postal_packet_too_many_pages', 413);
    this.page = this.pdf.addPage(A4);
    this.y = A4[1] - MARGIN;
    if (title) {
      this.line(safeText(title), { size: 14, bold: true, gapAfter: 18, checkSpace: false });
      this.y -= 2;
    }
  }

  line(raw, { size = 10.5, bold = false, indent = 0, gapAfter = 0, checkSpace = true } = {}) {
    const text = safeText(raw);
    const font = bold ? this.bold : this.regular;
    const width = A4[0] - MARGIN * 2 - indent;
    const lines = wrap(text, font, size, width);
    const lineHeight = size * 1.42;
    for (const part of lines) {
      if (checkSpace && this.y < MARGIN + lineHeight) this.newPage();
      if (part) this.page.drawText(part, { x: MARGIN + indent, y: this.y, size, font, color: pdfLib.rgb(0.12, 0.14, 0.17) });
      this.y -= lineHeight;
    }
    this.y -= gapAfter;
  }

  section(title) {
    this.y -= 4;
    this.line(title, { size: 11.5, bold: true, gapAfter: 4 });
  }

  field(label, value) {
    this.line(label, { size: 9, bold: true, gapAfter: 1 });
    this.line(value || '-', { size: 10.5, indent: 8, gapAfter: 7 });
  }
}

function addImagePage(pdf, image, { photo = false } = {}) {
  if (pdf.getPageCount() >= MAX_PAGES) throw new PostalPacketError('postal_packet_too_many_pages', 413);
  const page = pdf.addPage(A4);
  if (photo) {
    const boxX = (A4[0] - PHOTO_WIDTH) / 2;
    const boxY = (A4[1] - PHOTO_HEIGHT) / 2;
    page.drawRectangle({ x: boxX, y: boxY, width: PHOTO_WIDTH, height: PHOTO_HEIGHT, borderColor: pdfLib.rgb(0.35, 0.38, 0.42), borderWidth: 0.6 });
    const scale = Math.min(PHOTO_WIDTH / image.width, PHOTO_HEIGHT / image.height);
    const width = image.width * scale;
    const height = image.height * scale;
    page.drawImage(image, { x: boxX + (PHOTO_WIDTH - width) / 2, y: boxY + (PHOTO_HEIGHT - height) / 2, width, height });
    return;
  }
  const maxWidth = A4[0] - MARGIN * 2;
  const maxHeight = A4[1] - MARGIN * 2;
  const scale = Math.min(maxWidth / image.width, maxHeight / image.height);
  const width = image.width * scale;
  const height = image.height * scale;
  page.drawImage(image, { x: (A4[0] - width) / 2, y: (A4[1] - height) / 2, width, height });
}

function hasDigitalSignature(buffer) {
  const text = buffer.toString('latin1');
  return /\/SigFlags\b/.test(text) || (/\/ByteRange\s*\[/.test(text) && /\/Contents\s*</.test(text));
}

/**
 * The file opened before the index is written, so the index says the truth about it. `room.pages` is what is left
 * in the packet for the files.
 * @returns {Promise<{source:object}|{image:object}|null>} null: it cannot become pages (encrypted, damaged, an
 *   XFA form, another format, too long), and the candidate prints it apart
 */
async function openFile(pdf, file, room) {
  if (room.pages < 1) return null;
  try {
    if (file.type === 'pdf') {
      const source = await pdfLib.PDFDocument.load(file.buffer, { updateMetadata: false });
      const pages = source.getPageCount();
      if (source.getForm().hasXFA() || pages > room.pages) return null;
      room.pages -= pages;
      return { source };
    }
    const image = file.type === 'jpg' ? await pdf.embedJpg(file.buffer) : file.type === 'png' ? await pdf.embedPng(file.buffer) : null;
    if (image) {
      room.pages -= 1;
      return { image };
    }
  } catch {
    // Printed apart.
  }
  return null;
}

async function appendFile(pdf, file, { source, image }, regularFontBytes) {
  if (image) {
    addImagePage(pdf, image, { photo: file.purpose === 'passport_photo' });
    return;
  }
  const form = source.getForm();
  if (form.getFields().length) {
    source.registerFontkit(pdfLib.fontkit);
    const appearanceFont = await source.embedFont(regularFontBytes, { subset: true });
    form.updateFieldAppearances(appearanceFont);
    // A signed source may have a signature widget without an appearance
    // stream, which pdf-lib cannot flatten. Keep updated field appearances
    // in the copied pages and leave the untouched original available.
    if (!hasDigitalSignature(file.buffer)) {
      form.flatten({ updateFieldAppearances: false });
    }
  }
  if (pdf.getPageCount() + source.getPageCount() > MAX_PAGES) throw new PostalPacketError('postal_packet_too_many_pages', 413);
  const pages = await pdf.copyPages(source, source.getPageIndices());
  pages.forEach((page) => pdf.addPage(page));
}

/**
 * Build a short cover/checklist, handwriting draft, selected CV and uploaded scans as one PDF. A file marked
 * `separate`, and one that does not open, is listed as «print it apart» on the checklist and on the index.
 */
export async function buildPostalApplicationPacket({ locale, jobTitle, companyName, postalSubmission, coverLetterText, includeHandwrittenLetter = true, checklist, files }) {
  if (!postalSubmission?.recipient || !postalSubmission?.address || !postalSubmission?.deadline || !postalSubmission?.envelopeMarking || !postalSubmission?.instructions) {
    throw new PostalPacketError('postal_submission_incomplete', 409);
  }
  const totalBytes = (files || []).reduce((sum, file) => sum + (Buffer.isBuffer(file.buffer) ? file.buffer.length : 0), 0);
  if (totalBytes > POSTAL_PACKET_MAX_SOURCE_BYTES) throw new PostalPacketError('postal_packet_too_large', 413);
  const signedPdfFiles = new Set((files || []).filter((file) => file.type === 'pdf' && !file.separate && hasDigitalSignature(file.buffer)));
  await loadPdfLib();
  const pdf = await pdfLib.PDFDocument.create();
  pdf.registerFontkit(pdfLib.fontkit);
  pdf.setTitle('Paper application packet');
  pdf.setSubject(safeText(jobTitle || 'Paper application'));
  pdf.setCreator('frontaliereticino.ch');
  const [regularBytes, boldBytes] = await Promise.all([
    readFile(new URL('../assets/fonts/SourceSans3-Regular.ttf', import.meta.url)),
    readFile(new URL('../assets/fonts/SourceSans3-Bold.ttf', import.meta.url)),
  ]);
  const regular = await pdf.embedFont(regularBytes, { subset: true });
  const bold = await pdf.embedFont(boldBytes, { subset: true });
  const copy = copyFor(locale);
  const writer = new PacketWriter(pdf, regular, bold, copy.title);
  writer.line(copy.packetNote, { size: 10.5, gapAfter: 14 });
  writer.section(copy.job);
  writer.line(`${jobTitle || '-'}${companyName ? ` - ${companyName}` : ''}`, { size: 11, bold: true, gapAfter: 10 });
  writer.field(copy.recipient, postalSubmission.recipient);
  writer.field(copy.address, postalSubmission.address);
  writer.field(copy.deadline, postalSubmission.deadline);
  writer.field(copy.marking, postalSubmission.envelopeMarking);
  writer.field(copy.instructions, postalSubmission.instructions);
  if (postalSubmission.officialFormUrl) writer.field(copy.form, postalSubmission.officialFormUrl);
  writer.section(copy.checklist);
  const opened = new Map();
  const room = { pages: MAX_PAGES - OWN_PAGES };
  for (const file of files || []) opened.set(file, file.separate ? null : await openFile(pdf, file, room));
  const signedDocumentIds = new Set([...signedPdfFiles].map((file) => file.documentId).filter(Boolean));
  const separateDocumentIds = new Set((files || []).filter((file) => !opened.get(file)).map((file) => file.documentId).filter(Boolean));
  for (const item of checklist || []) {
    const status = [
      separateDocumentIds.has(item.documentId) ? copy.separate : item.status,
      ...(signedDocumentIds.has(item.documentId) ? [copy.signedPrintableShort] : []),
    ].join('; ');
    writer.line(`${item.label}: ${status}`, { size: 10, bold: true, gapAfter: 1 });
    if (item.instructions) writer.line(item.instructions, { size: 9.5, indent: 8, gapAfter: 4 });
  }
  writer.line(copy.manualNote, { size: 9, gapAfter: 4 });

  if (includeHandwrittenLetter) {
    writer.newPage(copy.letterTitle);
    writer.line(copy.letterNote, { size: 9.5, gapAfter: 12 });
    writer.line(coverLetterText || copy.noLetter, { size: 10.5, gapAfter: 12 });
    writer.line(copy.availability, { size: 10.5, bold: true, gapAfter: 8 });
  }

  writer.newPage(copy.files);
  for (const file of files || []) {
    const status = !opened.get(file) ? copy.separateFile : signedPdfFiles.has(file) ? copy.signedOriginalNote : copy.includedStatus;
    writer.line(`${file.label || copy.includedFile}: ${cleanName(file.name)} - ${status}`, { size: 10, gapAfter: 2 });
  }
  if (!files?.length) writer.line(copy.noFiles, { size: 10 });

  for (const file of files || []) if (opened.get(file)) await appendFile(pdf, file, opened.get(file), regularBytes);
  const bytes = await pdf.save({ useObjectStreams: true });
  return Buffer.from(bytes);
}
