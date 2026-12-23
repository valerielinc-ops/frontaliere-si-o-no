import { createHash, randomBytes } from 'node:crypto';
import { getAuth } from 'firebase-admin/auth';
import { timestampMillis } from './applicationConciergeConstants.js';
import { resolveCustomerAutologin } from './assistedApplicationNotifications.js';
import { sendEmailCascade } from './emailCascade.js';
import { makeAuthenticatedUrl } from './lib/newsletterUrls.js';
import { bridgeEmailCascadeCredentialsToEnv } from './remoteConfigSecrets.js';
import { isAddressSuppressed, isCrossChannelStop, isGlobalEmailOptOut } from './lib/emailSuppression.js';
import { formatCandidateProposalReasons } from './candidateProposalReasons.js';
import { candidateProposalDeliveryWindow } from './candidateProposalDeliveryWindow.js';
import { hasProfileImportAuthorization } from './candidateProfileApplicationImport.js';
import { readAssistedJobListingPath, resolveAssistedCompanyLogo } from './assistedApplicationJobCard.js';
import { CANDIDATE_PROPOSAL_ANCHOR, CANDIDATE_PROPOSAL_QUERY_PARAM, isCandidateProposalId } from './candidateProposalLink.js';
import {
  BRAND_SITE_URL, brandButton, brandCallout, brandJobCard, renderBrandedEmail,
} from './assistedApplicationEmailLayout.js';

const RECENT_EMAIL_COOLDOWN_MS = 36 * 60 * 60 * 1000;
const sha256 = value => createHash('sha256').update(value).digest('hex');
const tokenPattern = /^[a-f0-9]{64}$/;
const copy = {
  it: ['Una proposta in linea con il tuo profilo', 'Apri la proposta', 'Disiscriviti dai promemoria di proposte', 'Disiscrizione confermata'],
  en: ['A job offer that matches your profile', 'Open the proposal', 'Unsubscribe from job proposal reminders', 'You have unsubscribed'],
  de: ['Ein Stellenangebot, das zu deinem Profil passt', 'Vorschlag öffnen', 'Stellenvorschlags-Erinnerungen abbestellen', 'Abmeldung bestätigt'],
  fr: ['Une offre en accord avec votre profil', 'Ouvrir la proposition', 'Se désabonner des rappels de propositions', 'Désinscription confirmée'],
};
const localized = locale => Object.hasOwn(copy, locale) ? copy[locale] : copy.it;
const heroTitles = {
  it: 'Una proposta pensata per te',
  en: 'A proposal picked for you',
  de: 'Ein Vorschlag für dich',
  fr: 'Une proposition pour vous',
};
const heroSubtitles = {
  it: 'Abbiamo trovato un ruolo che potrebbe fare al caso tuo.',
  en: 'We found a role that could be a good fit.',
  de: 'Wir haben eine Stelle gefunden, die zu dir passen könnte.',
  fr: 'Nous avons trouvé un poste qui pourrait vous correspondre.',
};
const heroBadges = { it: '✨ Match per te', en: '✨ A match for you', de: '✨ Passt zu dir', fr: '✨ Pour vous' };
const reasonTitles = {
  it: 'Perché potrebbe fare al caso tuo',
  en: 'Why it could suit you',
  de: 'Warum die Stelle zu dir passen könnte',
  fr: 'Pourquoi cette offre pourrait vous plaire',
};
const CANDIDATE_PROPOSAL_FROM_EMAIL = 'Frontaliere Ticino <alerts@frontaliereticino.ch>';
const escape = value => String(value).replace(/[&<>"']/g, character => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[character]);
const emailFor = user => !user?.disabled && user?.emailVerified && /^[^\s/@]+@[^\s/@]+\.[^\s/@]+$/.test(user.email || '')
  ? user.email.trim().toLowerCase() : '';

export function buildCandidateProposalEmail({ locale, proposal, listingPath, unsubscribeUrl, autologin = null }) {
  const language = Object.hasOwn(copy, locale) ? locale : 'it';
  const [subjectBase, open, stop] = localized(language);
  if (!isCandidateProposalId(proposal.proposalId) || typeof listingPath !== 'string'
    || !/^\/(?:[a-z]{2}\/)?[a-z0-9-]+\/[a-z0-9-]+\/$/.test(listingPath)) return null;
  const segments = listingPath.split('/').filter(Boolean);
  if (language === 'it' ? segments.length !== 2 : segments.length !== 3 || segments[0] !== language) return null;
  const href = new URL(listingPath, BRAND_SITE_URL);
  href.searchParams.set(CANDIDATE_PROPOSAL_QUERY_PARAM, proposal.proposalId);
  href.hash = CANDIDATE_PROPOSAL_ANCHOR;
  // `autologin: {email, autologinCode}` belongs to the recipient; without it the link is unsigned.
  const link = autologin?.autologinCode
    ? makeAuthenticatedUrl(href.href, autologin.email, {
      autologinCode: autologin.autologinCode,
      utmSource: 'candidate_proposal',
      utmMedium: 'email',
      sessionGated: 'CandidateProposalJobPanel asks a signed-out reader to sign in before showing the proposal',
    })
    : href.href;
  const company = String(proposal.company || '').replace(/\s+/g, ' ').trim();
  const subject = company && company.length <= 48 ? `${subjectBase} · ${company}` : subjectBase;
  const reasons = proposal.reasonDetails?.length
    ? formatCandidateProposalReasons(proposal.reasonDetails, language)
    : (proposal.reasons || []);
  const reasonTitle = reasonTitles[language];
  const card = brandJobCard({
    title: proposal.title,
    company,
    location: proposal.location,
    logoUrl: proposal.companyLogo || proposal.companyLogoUrl || proposal.logoUrl || '',
    locale: language,
    url: link,
    linkLabel: `${open} · ${proposal.title}`,
  });
  const explanation = reasons.length
    ? brandCallout(`<div style="font-size:14px;font-weight:800;margin:0 0 5px;">${escape(reasonTitle)}</div>`
      + `<div style="font-size:14px;line-height:1.55;">${reasons.map(escape).join('<br>')}</div>`)
    : '';
  return {
    subject,
    text: [
      proposal.title,
      [proposal.company, proposal.location].filter(Boolean).join(' · '),
      ...(reasons.length ? ['', reasonTitle, ...reasons] : []),
      '', `${open}: ${link}`, `${stop}: ${unsubscribeUrl}`,
    ].join('\n'),
    html: renderBrandedEmail({
      locale: language,
      badge: heroBadges[language],
      heroTitle: heroTitles[language],
      heroSubtitle: heroSubtitles[language],
      preheader: proposal.title,
      bodyHtml: card + explanation + brandButton(link, open),
      footerLinks: [{ href: unsubscribeUrl, label: stop }],
    }),
    headers: { 'List-Unsubscribe': `<${unsubscribeUrl}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' },
  };
}

export async function setCandidateProposalEmail({ db, userId, enabled, locale, onlyIfUnset = false, getUser = uid => getAuth().getUser(uid) }) {
  const email = enabled ? emailFor(await getUser(userId)) : '';
  if (enabled && !email) return { enabled: false };
  const ref = db.collection('user_cv_profiles').doc(userId);
  return db.runTransaction(async tx => {
    const snapshot = await tx.get(ref);
    const profile = snapshot.data();
    if (profile?.userId !== userId || !hasProfileImportAuthorization(profile)) return { enabled: false };
    if (onlyIfUnset && typeof profile.proposalEmail?.enabled === 'boolean') {
      return { enabled: profile.proposalEmail.enabled };
    }
    tx.update(ref, {
      proposalEmail: {
        enabled, locale: Object.hasOwn(copy, locale) ? locale : 'it',
        addressHash: email ? sha256(email) : null,
        updatedAt: Date.now(), unsubscribeHash: null,
        unsubscribeHashes: profile.proposalEmail?.unsubscribeHashes || [],
      },
    });
    return { enabled };
  });
}

function proposalEmailRef(db, userId, email) {
  return {
    profileRef: db.collection('user_cv_profiles').doc(userId),
    newsletter: db.collection('newsletter_subscribers').doc(email),
    alerts: db.collection('job_alert_subscribers').doc(email),
  };
}

export async function sendCandidateProposalEmail({
  db, userId, proposal, scheduledAt, unsubscribeBase,
  getUser = uid => getAuth().getUser(uid), send = sendEmailCascade, configure = bridgeEmailCascadeCredentialsToEnv,
  now = Date.now, readJobPath = readAssistedJobListingPath, resolveAutologin = resolveCustomerAutologin,
}) {
  const { dayKey, shouldSend } = candidateProposalDeliveryWindow(proposal, scheduledAt, now());
  if (!shouldSend) return false;
  const email = emailFor(await getUser(userId));
  if (!email) return false;
  const { profileRef, newsletter, alerts } = proposalEmailRef(db, userId, email);
  const token = randomBytes(32).toString('hex');
  const unsubscribeHash = sha256(token);
  const addressHash = sha256(email);
  let autologinOff = false;
  const readEligible = async tx => {
    const [profile, subscriber, jobAlert] = await Promise.all([tx.get(profileRef), tx.get(newsletter), tx.get(alerts)]);
    const data = profile.data();
    const subscriberData = subscriber.data();
    autologinOff = subscriberData?.autologin_enabled === false;
    const alert = jobAlert.data();
    const cutoff = now() - RECENT_EMAIL_COOLDOWN_MS;
    if (data?.userId !== userId || !hasProfileImportAuthorization(data) || data.proposalEmail?.enabled !== true
      || data.proposalEmail.addressHash !== addressHash || isCrossChannelStop(subscriberData)
      || isAddressSuppressed(alert?.status) || isGlobalEmailOptOut(alert)
      || timestampMillis(subscriberData?.last_sent_at) > cutoff
      || timestampMillis(alert?.last_sent_at) > cutoff) return null;
    return data;
  };
  const locale = await db.runTransaction(async tx => {
    const profile = await readEligible(tx);
    const lastClaim = profile?.proposalEmailLastClaim;
    if (!profile || profile.currentApplicationProposal?.proposalId !== proposal.proposalId
      || lastClaim?.dayKey > dayKey || (lastClaim?.dayKey === dayKey && lastClaim.status !== 'failed')
      || profile.emailedApplicationProposals?.[proposal.proposalId]) return null;
    const saved = Object.values(profile.emailedApplicationProposals || {})
      .filter(entry => entry.verifiedAt > now() - 30 * 86_400_000)
      .sort((a, b) => b.verifiedAt - a.verifiedAt).slice(0, 29);
    tx.update(profileRef, {
      'proposalEmail.unsubscribeHash': unsubscribeHash,
      'proposalEmail.unsubscribeHashes': [...(profile.proposalEmail.unsubscribeHashes || []).slice(-89), unsubscribeHash],
      proposalEmailLastClaim: { dayKey, status: 'claimed', proposalId: proposal.proposalId, attempt: unsubscribeHash },
      emailedApplicationProposals: { ...Object.fromEntries(saved.map(entry => [entry.proposalId, entry])),
        [proposal.proposalId]: proposal },
    });
    return profile.proposalEmail.locale;
  });
  if (!locale) return false;

  let status = 'failed';
  try {
    const unsubscribe = new URL(unsubscribeBase);
    unsubscribe.searchParams.set('token', token);
    unsubscribe.searchParams.set('lang', locale);
    const listingPath = await readJobPath(proposal.jobId, locale, proposal.jobUrl);
    const logoUrl = await resolveAssistedCompanyLogo({
      companyName: proposal.company,
      companyKey: proposal.companyKey,
    });
    const message = buildCandidateProposalEmail({
      locale, proposal: { ...proposal, logoUrl }, listingPath, unsubscribeUrl: unsubscribe.href,
      autologin: autologinOff ? null : await resolveAutologin(email),
    });
    if (!message) return false;
    await configure();
    // An exception after calling the cascade is an unknown delivery outcome.
    status = 'ambiguous';
    const result = await send([{
      recipient: { email },
      payload: {
        from: CANDIDATE_PROPOSAL_FROM_EMAIL, to: [email], tracking: false,
        ...message,
      },
    }], {
      quiet: true, delayMs: 0, signal: AbortSignal.timeout(30_000),
      beforeProviderAttempt: async () => {
        if (!candidateProposalDeliveryWindow(proposal, scheduledAt, now()).shouldSend
          || emailFor(await getUser(userId)) !== email) return false;
        return db.runTransaction(async tx => {
          const current = await readEligible(tx);
          return current?.proposalEmail?.unsubscribeHash === unsubscribeHash
            && !current.declinedApplicationProposals?.[proposal.proposalId];
        });
      },
    });
    if (result.sent.length || result.accepted?.length) status = 'sent';
    else if (!result.ambiguous?.length && Array.isArray(result.failed)
      && result.failed.length && !result.failed.some(failure => failure.ambiguousDelivery)) status = 'failed';
  } finally {
    await db.runTransaction(async tx => {
      const snapshot = await tx.get(profileRef);
      const claim = snapshot.data()?.proposalEmailLastClaim;
      if (claim?.attempt !== unsubscribeHash || claim.status !== 'claimed') return;
      const patch = { 'proposalEmailLastClaim.status': status };
      if (status === 'failed') {
        const saved = { ...snapshot.data().emailedApplicationProposals };
        delete saved[proposal.proposalId];
        patch.emailedApplicationProposals = saved;
      }
      tx.update(profileRef, patch);
    });
  }
  return status === 'sent';
}

export async function unsubscribeCandidateProposalEmail({ db, method, token, locale }) {
  const [, , stop, confirmed] = localized(locale);
  if (typeof token !== 'string' || !tokenPattern.test(token)) return { status: 400, html: '' };
  if (method === 'GET') return { status: 200, html: `<form method="post"><button>${escape(stop)}</button></form>` };
  if (method !== 'POST') return { status: 405, html: '' };
  const hash = sha256(token);
  const { docs } = await db.collection('user_cv_profiles').where('proposalEmail.unsubscribeHashes', 'array-contains', hash).limit(2).get();
  if (docs.length === 1) {
    await db.runTransaction(async tx => {
      const snapshot = await tx.get(docs[0].ref);
      if (snapshot.data()?.proposalEmail?.unsubscribeHashes?.includes(hash)) {
        tx.update(docs[0].ref, { 'proposalEmail.enabled': false, 'proposalEmail.updatedAt': Date.now() });
      }
    });
  }
  return { status: 200, html: `<p>${escape(confirmed)}</p>` };
}
