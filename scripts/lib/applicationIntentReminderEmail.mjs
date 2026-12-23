import { htmlToText } from '../../functions/src/lib/mimeMessage.js';
import { renderEmailPreview } from '../../functions/src/lib/emailPreview.js';
import { dataControllerFooterLine } from '../../functions/src/lib/dataControllerIdentity.js';
import { renderJobCard } from '../../services/newsletter/jobCard.mjs';
import { renderRecommendedBlock } from '../../services/newsletter/recommendedBlock.mjs';
import { renderEmailEngagementBanners } from '../../functions/src/lib/emailEngagementBanners.js';
import { ASSISTED_APPLICATION_PRICE_EUR_CENTS } from '../../functions/src/assistedApplicationConstants.js';
import { truncateAtWordBoundary } from '../../services/newsletter-template.mjs';

const BRAND_ORANGE = '#f97316';
const BRAND_DARK = '#0f172a';
const LIGHT_BG = '#f1f5f9';
const WHITE = '#ffffff';
const MUTED = '#64748b';
const MUTED_ON_DARK = '#94a3b8';

const STRINGS = {
  it: {
    subject: (count) => count === 1 ? 'Hai cliccato «Candidati» su un annuncio' : `Hai cliccato «Candidati» su ${count} annunci`,
    preheader: 'Un promemoria sul tuo click «Candidati», senza presumere l’esito della candidatura.',
    heroTitle: 'Gli annunci su cui hai cliccato «Candidati»',
    heroDesc: 'Controlla sul sito dell’azienda se hai già completato la candidatura o se vuoi riprendere da qui.',
    sectionLabel: '📝 Click su «Candidati»',
    sectionTitle: 'Annunci su cui hai cliccato «Candidati»',
    sectionDesc: 'Il click non prova che la candidatura sia stata inviata o completata.',
    applicationIntentBadge: 'Da verificare',
    newBadge: '✨ NUOVA',
    postedOn: 'Pubblicato il',
    viewJob: 'Apri annuncio →',
    recommendationsTitle: '✨ Offerte simili per te',
    manageCta: 'Gestisci le tue preferenze →',
    manageLink: 'Gestisci i promemoria nel tuo profilo',
    unsubscribe: 'Disiscriviti da questi promemoria',
    footer: (email) => `Ricevi questa email a ${email} perché hai cliccato «Candidati» su Frontaliere Ticino.`,
    closer: 'Un click esprime interesse, non conferma l’invio della candidatura.',
    signature: 'A presto. ☕',
    at: 'presso',
  },
  en: {
    subject: (count) => count === 1 ? 'You clicked “Apply” on one listing' : `You clicked “Apply” on ${count} listings`,
    preheader: 'A reminder about your “Apply” click, without assuming the application outcome.',
    heroTitle: 'Listings where you clicked “Apply”',
    heroDesc: 'Check the employer’s site to see whether you completed the application or want to pick up where you left off.',
    sectionLabel: '📝 Apply clicks',
    sectionTitle: 'Listings where you clicked “Apply”',
    sectionDesc: 'The click does not prove that an application was sent or completed.',
    applicationIntentBadge: 'To check',
    newBadge: '✨ NEW',
    postedOn: 'Posted on',
    viewJob: 'Open listing →',
    recommendationsTitle: '✨ Similar jobs for you',
    manageCta: 'Manage your preferences →',
    manageLink: 'Manage reminders in your profile',
    unsubscribe: 'Unsubscribe from these reminders',
    footer: (email) => `You receive this email at ${email} because you clicked “Apply” on Frontaliere Ticino.`,
    closer: 'A click shows interest; it does not confirm that an application was sent.',
    signature: 'See you soon. ☕',
    at: 'at',
  },
  de: {
    subject: (count) => count === 1 ? 'Sie haben bei einer Stelle auf „Bewerben“ geklickt' : `Sie haben bei ${count} Stellen auf „Bewerben“ geklickt`,
    preheader: 'Eine Erinnerung an Ihren Klick auf „Bewerben“, ohne den Ausgang der Bewerbung vorauszusetzen.',
    heroTitle: 'Stellen, bei denen Sie auf „Bewerben“ geklickt haben',
    heroDesc: 'Prüfen Sie auf der Website des Arbeitgebers, ob Sie die Bewerbung abgeschlossen haben oder weitermachen möchten.',
    sectionLabel: '📝 Klicks auf „Bewerben“',
    sectionTitle: 'Stellen, bei denen Sie auf „Bewerben“ geklickt haben',
    sectionDesc: 'Der Klick beweist nicht, dass eine Bewerbung gesendet oder abgeschlossen wurde.',
    applicationIntentBadge: 'Zu prüfen',
    newBadge: '✨ NEU',
    postedOn: 'Veröffentlicht am',
    viewJob: 'Stelle öffnen →',
    recommendationsTitle: '✨ Ähnliche Stellen für Sie',
    manageCta: 'Einstellungen verwalten →',
    manageLink: 'Erinnerungen in Ihrem Profil verwalten',
    unsubscribe: 'Von diesen Erinnerungen abmelden',
    footer: (email) => `Sie erhalten diese E-Mail an ${email}, weil Sie auf Frontaliere Ticino auf „Bewerben“ geklickt haben.`,
    closer: 'Ein Klick zeigt Interesse; er bestätigt nicht, dass eine Bewerbung gesendet wurde.',
    signature: 'Bis bald. ☕',
    at: 'bei',
  },
  fr: {
    subject: (count) => count === 1 ? 'Vous avez cliqué sur « Postuler » sur une offre' : `Vous avez cliqué sur « Postuler » sur ${count} offres`,
    preheader: 'Un rappel de votre clic sur « Postuler », sans supposer le résultat de la candidature.',
    heroTitle: 'Les offres où vous avez cliqué sur « Postuler »',
    heroDesc: 'Consultez le site de l’employeur pour voir si vous avez terminé la candidature ou si vous souhaitez reprendre.',
    sectionLabel: '📝 Clics sur « Postuler »',
    sectionTitle: 'Offres où vous avez cliqué sur « Postuler »',
    sectionDesc: 'Le clic ne prouve pas qu’une candidature a été envoyée ou terminée.',
    applicationIntentBadge: 'À vérifier',
    newBadge: '✨ NOUVELLE',
    postedOn: 'Publié le',
    viewJob: 'Ouvrir l’offre →',
    recommendationsTitle: '✨ Des offres similaires pour vous',
    manageCta: 'Gérer vos préférences →',
    manageLink: 'Gérer les rappels dans votre profil',
    unsubscribe: 'Se désabonner de ces rappels',
    footer: (email) => `Vous recevez cet e-mail à ${email} car vous avez cliqué sur « Postuler » sur Frontaliere Ticino.`,
    closer: 'Un clic montre un intérêt ; il ne confirme pas l’envoi d’une candidature.',
    signature: 'À bientôt. ☕',
    at: 'chez',
  },
};

export function getApplicationIntentReminderStrings(locale = 'it') {
  return STRINGS[locale] || STRINGS.it;
}

/** «Your application is half done»: the wording that replaces the reminder's when the finish email is on. */
const FINISH_STRINGS = {
  it: {
    subject: (role) => `La tua candidatura per ${role} è rimasta a metà`,
    preheader: 'Scegli come concluderla.',
    heroTitle: 'La tua candidatura è rimasta a metà',
    heroDesc: 'Hai cliccato «Candidati». Se non l’hai ancora inviata, puoi concluderla da qui.',
    sectionLabel: '📝 Da concludere',
    sectionTitle: 'Concludi la candidatura',
    sectionDesc: 'Se l’hai già inviata sul sito dell’azienda, ignora questa email.',
    applicationIntentBadge: 'Da concludere',
    closer: 'Scegli tu come concluderla: da parte nostra non parte nulla senza la tua richiesta.',
    choicePaid: (price) => `Inviala per me, ${price}`,
    choiceVideo: 'La invio io, gratis dopo un breve video',
    choiceApply: 'La invio io',
  },
  en: {
    subject: (role) => `Your application for ${role} is still unfinished`,
    preheader: 'Choose how to finish it.',
    heroTitle: 'Your application is still unfinished',
    heroDesc: 'You clicked “Apply”. If you have not sent it yet, you can finish it from here.',
    sectionLabel: '📝 To finish',
    sectionTitle: 'Finish your application',
    sectionDesc: 'If you already sent it on the employer’s site, ignore this email.',
    applicationIntentBadge: 'To finish',
    closer: 'You choose how to finish it: we send nothing unless you ask us to.',
    choicePaid: (price) => `Send it for me, ${price}`,
    choiceVideo: 'I’ll send it myself, free after a short video',
    choiceApply: 'I’ll send it myself',
  },
  de: {
    subject: (role) => `Ihre Bewerbung als ${role} ist auf halbem Weg stehen geblieben`,
    preheader: 'Wählen Sie, wie Sie sie abschliessen.',
    heroTitle: 'Ihre Bewerbung ist auf halbem Weg stehen geblieben',
    heroDesc: 'Sie haben auf „Bewerben“ geklickt. Falls Sie sie noch nicht gesendet haben, können Sie sie hier abschliessen.',
    sectionLabel: '📝 Noch offen',
    sectionTitle: 'Bewerbung abschliessen',
    sectionDesc: 'Falls Sie sie bereits auf der Website des Arbeitgebers gesendet haben, ignorieren Sie diese E-Mail.',
    applicationIntentBadge: 'Abzuschliessen',
    closer: 'Sie entscheiden, wie Sie sie abschliessen: ohne Ihren Auftrag senden wir nichts.',
    choicePaid: (price) => `Für mich senden, ${price}`,
    choiceVideo: 'Ich sende selbst, gratis nach einem kurzen Video',
    choiceApply: 'Ich sende selbst',
  },
  fr: {
    subject: (role) => `Votre candidature pour ${role} est restée à mi-chemin`,
    preheader: 'Choisissez comment la terminer.',
    heroTitle: 'Votre candidature est restée à mi-chemin',
    heroDesc: 'Vous avez cliqué sur « Postuler ». Si vous ne l’avez pas encore envoyée, vous pouvez la terminer ici.',
    sectionLabel: '📝 À terminer',
    sectionTitle: 'Terminez votre candidature',
    sectionDesc: 'Si vous l’avez déjà envoyée sur le site de l’employeur, ignorez cet e-mail.',
    applicationIntentBadge: 'À terminer',
    closer: 'Vous choisissez comment la terminer : nous n’envoyons rien sans votre demande.',
    choicePaid: (price) => `Envoyez-la pour moi, ${price}`,
    choiceVideo: 'Je l’envoie moi-même, gratuitement après une courte vidéo',
    choiceApply: 'Je l’envoie moi-même',
  },
};

const PRICE_LOCALES = { it: 'it-IT', en: 'en-IE', de: 'de-DE', fr: 'fr-FR' };
const MAX_SUBJECT_ROLE_LENGTH = 90;

const finishLocale = (locale) => (FINISH_STRINGS[locale] ? locale : 'it');

/** `role` is the job title in the reader's language, never cut inside a word. */
export function finishEmailSubject(locale, role) {
  const shortRole = truncateAtWordBoundary(role, MAX_SUBJECT_ROLE_LENGTH) || role;
  return FINISH_STRINGS[finishLocale(locale)].subject(shortRole);
}

/** The choices under one card: they all open the job page; `utm_content` tells the click apart. */
function renderFinishChoices(entry, locale, s) {
  const key = finishLocale(locale);
  const price = new Intl.NumberFormat(PRICE_LOCALES[key], { style: 'currency', currency: 'EUR' })
    .format(ASSISTED_APPLICATION_PRICE_EUR_CENTS / 100);
  const labels = { paid: s.choicePaid(price), video: s.choiceVideo, apply: s.choiceApply };
  const buttons = (entry.choices || []).map((choice, index) => {
    const url = new URL(entry.url);
    url.searchParams.set('utm_content', `finish_${choice}`);
    const colours = index === 0
      ? `background:${BRAND_ORANGE};color:${WHITE};`
      : `background:${WHITE};color:${BRAND_ORANGE};`;
    return `<div style="margin:0 0 8px;"><a href="${escapeHtml(url.toString())}" style="display:block;${colours}border:2px solid ${BRAND_ORANGE};font-weight:700;font-size:14px;text-decoration:none;padding:12px 16px;border-radius:8px;">${escapeHtml(labels[choice])}</a></div>`;
  }).join('');
  return `<tr><td style="padding:0 0 16px;text-align:center;">${buttons}</td></tr>`;
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[char]));
}

/**
 * @param {{locale?: string, applicationIntentEntries?: any[], recommendations?: any[], manageUrl?: string, unsubUrl?: string, email?: string, finish?: boolean}} [options]
 * `finish`: the «half done» version; each entry then carries `choices` (`paid`, `video`, `apply`).
 * @returns {string}
 */
export function buildApplicationIntentReminderEmailHtml({
  locale = 'it',
  applicationIntentEntries = [],
  recommendations = [],
  manageUrl,
  unsubUrl,
  email,
  finish = false,
} = {}) {
  const s = finish
    ? { ...getApplicationIntentReminderStrings(locale), ...FINISH_STRINGS[finishLocale(locale)] }
    : getApplicationIntentReminderStrings(locale);
  const sourceCards = applicationIntentEntries
    .map((entry) => renderJobCard(entry, locale, s, { applicationIntent: true })
      + (finish ? renderFinishChoices(entry, locale, s) : ''))
    .join('');
  const recommendationCards = recommendations
    .map((entry) => renderJobCard(entry, locale, s))
    .join('');
  const recommendationBlock = recommendations.length
    ? `<tr><td style="padding:20px 0 8px;font-size:16px;font-weight:800;color:${BRAND_DARK};">${escapeHtml(s.recommendationsTitle)}</td></tr>${recommendationCards}`
    : '';
  const sponsoredBlock = renderRecommendedBlock({
    locale,
    interest: 'jobs',
    acquisitionSource: 'application-intent-reminder',
    campaign: 'application-intent-reminder',
  });
  return `<!DOCTYPE html><html lang="${escapeHtml(locale)}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><title>${escapeHtml(s.heroTitle)} — Frontaliere Ticino</title><style>body{margin:0;padding:0;background:${LIGHT_BG};font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;-webkit-text-size-adjust:100%;}table{border-collapse:collapse;}@media only screen and (max-width:620px){.outer-table{width:100%!important;}.section-pad{padding-left:16px!important;padding-right:16px!important;}}</style></head><body>
  ${renderEmailPreview(s.preheader)}
  <table width="100%" cellpadding="0" cellspacing="0" style="background:${LIGHT_BG};"><tr><td align="center"><table class="outer-table" width="620" cellpadding="0" cellspacing="0" style="width:100%;max-width:620px;">
    <tr><td style="background:${BRAND_DARK};padding:14px 28px;"><table width="100%" cellpadding="0" cellspacing="0"><tr><td style="font-size:15px;font-weight:800;color:${WHITE};"><span style="color:${BRAND_ORANGE};">●</span> Frontaliere Ticino</td><td align="right" style="font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:1px;"><a href="${escapeHtml(manageUrl)}" style="color:${BRAND_ORANGE};text-decoration:none;">${escapeHtml(s.manageCta)}</a></td></tr></table></td></tr>
    <tr><td style="background:${BRAND_DARK};padding:20px 28px 28px;" class="section-pad"><div style="font-size:22px;font-weight:800;color:${WHITE};">${escapeHtml(s.heroTitle)}</div><div style="font-size:13px;color:${MUTED_ON_DARK};margin-top:6px;">${escapeHtml(s.heroDesc)}</div></td></tr>
    <tr><td class="section-pad" style="background:${WHITE};padding:24px 28px 8px;"><div style="font-size:11px;text-transform:uppercase;letter-spacing:2px;color:${BRAND_ORANGE};font-weight:700;">${escapeHtml(s.sectionLabel)}</div><div style="font-size:18px;font-weight:800;color:${BRAND_DARK};">${escapeHtml(s.sectionTitle)}</div><div style="font-size:13px;color:${MUTED};margin:4px 0 0;">${escapeHtml(s.sectionDesc)}</div></td></tr>
    <tr><td class="section-pad" style="background:${WHITE};padding:8px 28px 20px;"><table width="100%" cellpadding="0" cellspacing="0">${sourceCards}${recommendationBlock}<tr><td style="text-align:center;padding-top:14px;"><a href="${escapeHtml(manageUrl)}" style="display:inline-block;background:transparent;border:2px solid ${BRAND_ORANGE};color:${BRAND_ORANGE};font-weight:700;font-size:13px;text-decoration:none;padding:11px 28px;border-radius:8px;">${escapeHtml(s.manageCta)}</a></td></tr></table></td></tr>
    ${sponsoredBlock}
    ${renderEmailEngagementBanners({ locale })}
    <tr><td class="section-pad" style="background:${WHITE};padding:0 28px 20px;"><div style="background:#f8fafc;border-radius:12px;padding:18px 20px;text-align:center;"><div style="font-size:14px;color:#334155;line-height:1.5;margin:0 0 8px;">${escapeHtml(s.closer)}</div><div style="font-size:12px;color:${BRAND_ORANGE};font-weight:700;">${escapeHtml(s.signature)}</div></div></td></tr>
    <tr><td style="background:${BRAND_DARK};padding:28px;text-align:center;"><div style="font-size:11px;color:${MUTED_ON_DARK};margin:0 0 14px;line-height:1.5;">${escapeHtml(s.footer(email))}</div><div style="font-size:12px;color:${MUTED_ON_DARK};margin:4px 0;"><a href="${escapeHtml(manageUrl)}" style="color:${BRAND_ORANGE};text-decoration:underline;font-weight:600;">${escapeHtml(s.manageLink)}</a></div><div style="font-size:12px;color:${MUTED_ON_DARK};margin:4px 0;"><a href="${escapeHtml(unsubUrl)}" style="color:${MUTED_ON_DARK};text-decoration:underline;">${escapeHtml(s.unsubscribe)}</a></div><div style="font-size:12px;color:${MUTED_ON_DARK};margin-top:12px;">© ${new Date().getFullYear()} Frontaliere Ticino</div><div style="font-size:11px;color:${MUTED_ON_DARK};margin-top:6px;">${escapeHtml(dataControllerFooterLine(locale))}</div></td></tr>
  </table></td></tr></table></body></html>`;
}

/**
 * @param {{locale?: string, applicationIntentEntries?: any[], recommendations?: any[], manageUrl?: string, unsubUrl?: string, email?: string, html?: string}} [options]
 * @returns {string}
 */
export function buildApplicationIntentReminderEmailText(options = {}) {
  // Production passes the already-rendered HTML so a sponsor is selected once.
  return htmlToText(options.html ?? buildApplicationIntentReminderEmailHtml(options));
}
