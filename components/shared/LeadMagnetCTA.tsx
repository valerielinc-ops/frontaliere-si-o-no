/**
 * LeadMagnetCTA — Contextual email capture with a free resource incentive
 *
 * Instead of"subscribe to newsletter" (low perceived value), this offers
 * a concrete deliverable: a free PDF checklist/guide relevant to what the
 * user is currently doing. The email is also subscribed to the newsletter.
 *
 * Variants adapt to context:
 * - 'tax_checklist' →"Checklist fiscale per frontalieri"
 * - 'salary_guide' →"Guida allo stipendio del frontaliere"
 * - 'relocation' →"Checklist trasloco Italia→Svizzera"
 * - 'insurance' →"Guida LAMal per frontalieri"
 * - 'pension' →"Guida alla pensione tra Svizzera e Italia"
 * - 'generic' →"Guida essenziale per frontalieri"
 *
 * Dismissed for 14 days. Does not show if already subscribed.
 */

import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
 Download, Send, CheckCircle2, Loader2, AlertCircle,
 FileText, Shield, Gift, X, ArrowRight, Mail,
} from 'lucide-react';
import { useTranslation } from '@/services/i18n';
import { Analytics } from '@/services/analytics';
import { unlockAchievement } from '@/services/gamificationService';
import { resilientImport } from '@/services/resilientImport';
import {
 upsertNewsletterSubscriber,
 markNewsletterSubscribedLocally,
} from '@/services/newsletterSubscribers';
import EmailConsentCheckbox from '@/components/shared/EmailConsentCheckbox';
import EmailInput, { validateEmailStrict } from '@/components/shared/EmailInput';
import { useAuth, getAuthEmail, renderGoogleButtonWithReadiness, signInWithLinkedIn } from '@/services/authService';
import { useLinkedInSignInAvailable, linkedInPendingClass } from '@/hooks/useLinkedInSignInAvailable';
import SocialSignInButtons from '@/components/shared/SocialSignInButtons';
import { useNearViewport } from '@/hooks/useNearViewport';
import { isDismissalActive, NEWSLETTER_SUBSCRIBED_KEY as SUBSCRIBED_KEY } from '@/services/newsletterCtaState';
import { readStorageItem, writeStorageItem } from '@/services/storageAvailability';
import { useCaptureImpression } from '@/hooks/useCaptureImpression';

/** Last-touch attribution for a login started from this box (see authService). */
const LEAD_MAGNET_AUTH_ATTRIBUTION = { cta: 'lead_magnet_social', component: 'LeadMagnetCTA' } as const;

// ─── Types ───────────────────────────────────────────────────────────────

export type LeadMagnetVariant =
 | 'tax_checklist'
 | 'salary_guide'
 | 'relocation'
 | 'insurance'
 | 'pension'
 | 'generic';

interface LeadMagnetCTAProps {
 variant: LeadMagnetVariant;
 /** Delay in ms before showing (default: 0 = immediate) */
 delay?: number;
 /** Compact inline style vs. prominent card */
 compact?: boolean;
 /** Optional L5 surface id for an explicit post-completion action join. */
 decisionSurface?: string;
}

// ─── Constants ───────────────────────────────────────────────────────────

const DISMISSED_KEY = 'lead_magnet_dismissed';
// Canonical key shared via services/newsletterCtaState (#3529 dedup).
const DISMISS_DAYS = 14;

const VARIANT_ICONS: Record<LeadMagnetVariant, typeof FileText> = {
 tax_checklist: FileText,
 salary_guide: FileText,
 relocation: FileText,
 insurance: Shield,
 pension: FileText,
 generic: Gift,
};

const VARIANT_COLORS: Record<LeadMagnetVariant, { gradient: string; iconBg: string; iconText: string; border: string }> = {
 tax_checklist: {
 gradient: 'from-success-subtle to-info-subtle',
 iconBg: 'bg-success-subtle',
 iconText: 'text-success',
 border: 'border-success-border',
 },
 salary_guide: {
 gradient: 'from-accent-subtle to-accent-subtle',
 iconBg: 'bg-accent-subtle',
 iconText: 'text-accent',
 border: 'border-accent-border',
 },
 relocation: {
 gradient: 'from-warning-subtle to-warning-subtle',
 iconBg: 'bg-warning-subtle',
 iconText: 'text-warning',
 border: 'border-warning-border',
 },
 insurance: {
 gradient: 'from-info-subtle to-success-subtle',
 iconBg: 'bg-info-subtle',
 iconText: 'text-info',
 border: 'border-info-border',
 },
 pension: {
 gradient: 'from-info-subtle to-accent-subtle',
 iconBg: 'bg-info-subtle',
 iconText: 'text-info',
 border: 'border-info-border',
 },
 generic: {
 gradient: 'from-warning-subtle via-warning-subtle to-danger-subtle',
 iconBg: 'bg-warning-subtle',
 iconText: 'text-warning',
 border: 'border-warning-border',
 },
};

// ─── Firestore (lazy) ────────────────────────────────────────────────────

let firestoreDb: any = null;

const initFirestore = async () => {
 if (firestoreDb) return firestoreDb;
 try {
 const [{ getFirestore }, { getApp }] = await Promise.all([
 resilientImport(() => import('firebase/firestore'), (m) => typeof m.getFirestore === 'function'),
 resilientImport(() => import('@/services/firebase'), (m) => typeof m.getApp === 'function'),
 ]);
 firestoreDb = getFirestore(await getApp());
 return firestoreDb;
 } catch {
 return null;
 }
};

const withTimeout = <T,>(promise: Promise<T>, ms: number, label: string): Promise<T> =>
 Promise.race([
 promise,
 new Promise<T>((_, reject) => setTimeout(() => reject(new Error(`timeout: ${label} after ${ms}ms`)), ms)),
 ]);

// ─── PDF checklist (lazy) ────────────────────────────────────────────────

/** Texts and layout load only when someone downloads, in the language of the page. */
async function downloadChecklist(variant: LeadMagnetVariant, locale: string): Promise<void> {
 const { downloadChecklistPdf } = await resilientImport(
 () => import('@/components/shared/leadMagnetChecklistPdf'),
 (m) => typeof m.downloadChecklistPdf === 'function',
 );
 await downloadChecklistPdf(variant, locale);
}

// ─── Component ───────────────────────────────────────────────────────────

const LeadMagnetCTA: React.FC<LeadMagnetCTAProps> = ({
 variant,
 delay = 0,
 compact = false,
 decisionSurface,
}) => {
 const { t, locale } = useTranslation();
 const { user, signIn: googleSignIn } = useAuth();
 const linkedInAvailable = useLinkedInSignInAvailable();
 const [googleButtonReady, setGoogleButtonReady] = useState(false);
 const googleButtonRef = useRef<HTMLDivElement>(null);
 const [visible, setVisible] = useState(() => {
 if (delay > 0) return false;
 if (typeof window === 'undefined') return false;
 if (readStorageItem(SUBSCRIBED_KEY) === 'true') return false;
 const dismissed = readStorageItem(DISMISSED_KEY);
 if (isDismissalActive(dismissed, DISMISS_DAYS)) return false;
 return true;
 });
 const [email, setEmail] = useState('');
 const [status, setStatus] = useState<'idle' | 'loading' | 'pending' | 'success' | 'error' | 'exists'>('idle');
 const [errorMessage, setErrorMessage] = useState('');

 // Show after delay
 useEffect(() => {
 if (readStorageItem(SUBSCRIBED_KEY) === 'true') return;
 const dismissed = readStorageItem(DISMISSED_KEY);
 if (isDismissalActive(dismissed, DISMISS_DAYS)) return;

 if (delay > 0) {
 const timer = setTimeout(() => setVisible(true), delay);
 return () => clearTimeout(timer);
 } else {
 setVisible(true);
 }
 }, [delay]);


 // The GSI client loads only once the button can be seen (no element, i.e. the full variant: no-op).
 const nearViewport = useNearViewport(googleButtonRef, visible && !user);

 useEffect(() => {
 if (!visible || user) {
 if (googleButtonRef.current) googleButtonRef.current.innerHTML = '';
 setGoogleButtonReady(false);
 return;
 }
 if (!nearViewport) return;
 let cancelled = false;
 const mount = async () => {
 if (!googleButtonRef.current || cancelled) return;
 try {
 const ready = await renderGoogleButtonWithReadiness(googleButtonRef.current, {
 theme: 'outline', size: 'large', text: 'continue_with', width: 280, locale,
 attribution: LEAD_MAGNET_AUTH_ATTRIBUTION,
 });
 if (!cancelled) setGoogleButtonReady(ready);
 } catch {
 if (!cancelled) setGoogleButtonReady(false);
 }
 };
 void mount();
 return () => { cancelled = true; };
 }, [visible, user, locale, nearViewport]);

 // Shared auth owns persisted-session restoration and deferred startup.
 useEffect(() => {
 const authEmail = getAuthEmail(user);
 if (authEmail) setEmail((current) => current || authEmail);
 }, [user]);

 // Visibility denominator, same shape as the existing `lead_magnet.banner.dismiss.<variant>`
 // and paired on the variant with `lead_magnet.form.subscribe.success_<variant>`.
 const impressionRef = useCaptureImpression({
  page: 'lead_magnet',
  section: 'banner',
  variant,
  enabled: visible && !user,
 });

 const handleDismiss = useCallback(() => {
 writeStorageItem(DISMISSED_KEY, String(Date.now()));
 setVisible(false);
 Analytics.trackUIInteraction('lead_magnet', 'banner', 'dismiss', variant);
 }, [variant]);

 const handleSubmit = useCallback(async (e: React.FormEvent) => {
 e.preventDefault();
 if (!validateEmailStrict(email).valid) {
 setErrorMessage(t('newsletter.invalidEmail'));
 setStatus('error');
 return;
 }

 setStatus('loading');
 Analytics.trackUIInteraction('lead_magnet', 'form', 'submit', variant);

 try {
 const firestore = await initFirestore();
 if (!firestore) {
 throw new Error(t('newsletter.subscribeError'));
 }

 const upsert = await withTimeout(
 upsertNewsletterSubscriber(firestore, {
 email,
 name: null,
 preferences: { exchangeRate: true, traffic: true, taxUpdates: true, tips: false },
 source: `lead_magnet_${variant}`,
 locale: navigator.language || 'it-IT',
 isActive: true,
 registrationMethod: 'email',
 explicitConsentAction: true,
 leadMagnet: variant,
 }),
 8000,
 'newsletter_upsert',
 );

 const needsConfirmation = upsert.status === 'pending' && !upsert.hadConfirmationProof;
 if (needsConfirmation) {
 setStatus('pending');
 downloadChecklist(variant, locale).catch(() => {});
 Analytics.trackUIInteraction('lead_magnet', 'form', 'confirmation_pending', variant);
  return;
 }

 if (upsert.existed) {
 // Already subscribed — still show success (they get the guide)
 markNewsletterSubscribedLocally();
 setStatus('success');
 if (decisionSurface) Analytics.trackDecisionMomentNextAction(decisionSurface, 'lead_magnet_access');
 downloadChecklist(variant, locale).catch(() => {});
 return;
 }

 markNewsletterSubscribedLocally();
 setStatus('success');
 if (decisionSurface) Analytics.trackDecisionMomentNextAction(decisionSurface, 'lead_magnet_access');
 downloadChecklist(variant, locale).catch(() => {});
 unlockAchievement('newsletter_sub');
 Analytics.trackUIInteraction('lead_magnet', 'form', 'subscribe', `success_${variant}`);
 } catch (error: any) {
 setErrorMessage(error.message || t('newsletter.subscribeError'));
 setStatus('error');
 }
 }, [email, locale, variant, t]);

 if (!visible || user || readStorageItem(SUBSCRIBED_KEY) === 'true') return null;

 const colors = VARIANT_COLORS[variant];
 const IconComponent = VARIANT_ICONS[variant];

 // ─── Pending confirmation state ────────────────────────────────────
 if (status === 'pending') {
 return (
 <div className="mt-6 p-5 bg-info-subtle border border-info-border rounded-2xl text-center" role="status" aria-live="polite">
 <Mail className="w-10 h-10 text-info mx-auto mb-2" />
 <p className="font-bold text-strong">{t('newsletter.doubleOptIn.title')}</p>
 <p className="text-sm text-subtle mt-1">{t('newsletter.doubleOptIn.description')}</p>
 <p className="text-xs text-muted mt-2">{t('newsletter.doubleOptIn.spamHint')}</p>
 <button
 onClick={() => downloadChecklist(variant, locale).catch(() => {})}
 className="mt-3 inline-flex items-center gap-1.5 px-4 py-2 bg-info-strong hover:bg-info-strong-hover text-on-accent text-sm font-semibold rounded-lg transition-colors"
 >
 <Download className="w-4 h-4" />
 {t('leadMagnet.success.download')}
 </button>
 </div>
 );
 }

 // ─── Success state ─────────────────────────────────────────────────
 if (status === 'success') {
 return (
 <div className={`mt-6 p-5 bg-gradient-to-r from-success-subtle to-info-subtle border border-success-border rounded-2xl text-center`}>
 <CheckCircle2 className="w-10 h-10 text-success mx-auto mb-2" />
 <p className="font-bold text-strong">{t('leadMagnet.success.title')}</p>
 <p className="text-sm text-subtle mt-1">{t('leadMagnet.success.desc')}</p>
 <button
 onClick={() => downloadChecklist(variant, locale).catch(() => {})}
 className="mt-3 inline-flex items-center gap-1.5 px-4 py-2 bg-success-strong hover:bg-success-strong-hover text-on-accent text-sm font-semibold rounded-lg transition-colors"
 >
 <Download className="w-4 h-4" />
 {t('leadMagnet.success.download')}
 </button>
 </div>
 );
 }

 // ─── Compact variant ───────────────────────────────────────────────
 if (compact) {
 return (
 <div ref={impressionRef} className={`relative mt-4 p-4 bg-gradient-to-r ${colors.gradient} border ${colors.border} rounded-xl`}>
 <button
 onClick={handleDismiss}
 className="absolute top-2 right-2 p-1 min-w-[44px] min-h-[44px] flex items-center justify-center text-muted hover:text-body rounded-lg transition-colors"
 aria-label={t('leadMagnet.dismiss')}
 >
 <X className="w-3.5 h-3.5" />
 </button>

 <div className="flex items-center gap-2 mb-2">
 <div className={`p-1.5 ${colors.iconBg} rounded-lg`}>
 <Download className={`w-4 h-4 ${colors.iconText}`} />
 </div>
 <span className="font-bold text-sm text-strong">
 {t(`leadMagnet.${variant}.title`)}
 </span>
 </div>

 <form onSubmit={handleSubmit} className="flex gap-2">
 <div className="flex-1">
 <label htmlFor={`lead-magnet-${variant}`} className="sr-only">{t('newsletter.emailLabel')}</label>
 <EmailInput
 id={`lead-magnet-${variant}`}
 value={email}
 onChange={(val) => { setEmail(val); setStatus('idle'); }}
 placeholder={t('newsletter.emailPlaceholder')}
 className="w-full px-3 py-2 bg-surface border border-edge rounded-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-info text-strong text-sm"
 />
 </div>
 <button
 type="submit"
 disabled={status === 'loading'}
 className="px-4 py-2 bg-gradient-to-r from-warning-strong to-warning-strong text-on-accent font-bold rounded-lg hover:from-warning-strong hover:to-warning-strong-hover transition-[color,background-color,border-color,opacity] disabled:opacity-50 flex items-center gap-1.5 text-sm shadow-md whitespace-nowrap"
 >
 {status === 'loading' ? (
 <Loader2 className="w-4 h-4 animate-spin" />
 ) : (
 <><Download className="w-4 h-4" /> {t('leadMagnet.cta')}</>
 )}
 </button>
 </form>
 <EmailConsentCheckbox
   id={`lead-magnet-${variant}-consent-compact`}
   consentKey="communicationsOptIn"
   locale={locale}
   className="mt-2 flex items-start gap-2"
   noticeClassName="text-[11px] text-muted leading-relaxed"
 />

 <div className="flex items-center gap-3 mt-2 mb-1">
 <div className="flex-1 h-px bg-surface-raised" />
 <span className="text-xs text-muted">{locale === 'it' ? 'oppure' : locale === 'de' ? 'oder' : locale === 'fr' ? 'ou' : 'or'}</span>
 <div className="flex-1 h-px bg-surface-raised" />
 </div>
 <div className={`grid grid-cols-1 gap-2 ${linkedInAvailable !== false ? 'sm:grid-cols-2' : ''}`}>
 <div className="relative h-[44px]" data-google-signin-slot>
 <div ref={googleButtonRef} className="absolute inset-0 flex w-full items-center justify-center overflow-hidden rounded-lg" />
 {!googleButtonReady && (
 <button type="button" onClick={() => googleSignIn(LEAD_MAGNET_AUTH_ATTRIBUTION)} className="absolute inset-0 w-full min-h-[44px] grid grid-cols-[16px_1fr_16px] items-center px-3 py-1.5 bg-surface border border-edge rounded-lg text-body text-xs font-semibold hover:bg-surface-raised transition-colors">
 <svg viewBox="0 0 24 24" className="w-3.5 h-3.5" aria-hidden="true"><path d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 01-2.2 3.32v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.1z" fill="#4285F4"/><path d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" fill="#34A853"/><path d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z" fill="#FBBC05"/><path d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" fill="#EA4335"/></svg>
 <span className="text-center">Google</span>
 <span aria-hidden="true" />
 </button>
 )}
 </div>
 {linkedInAvailable !== false && (
 <button type="button" onClick={() => signInWithLinkedIn(undefined, LEAD_MAGNET_AUTH_ATTRIBUTION)} className={`w-full inline-flex items-center justify-center gap-1.5 px-3 py-1.5 min-h-[44px] rounded-lg bg-brand-linkedin hover:bg-brand-linkedin-hover text-on-accent text-xs font-semibold transition-colors${linkedInPendingClass(linkedInAvailable)}`}>
 <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M20.447 20.452h-3.554v-5.569c0-1.328-.027-3.037-1.852-3.037-1.853 0-2.136 1.445-2.136 2.939v5.667H9.351V9h3.414v1.561h.046c.477-.9 1.637-1.85 3.37-1.85 3.601 0 4.267 2.37 4.267 5.455v6.286zM5.337 7.433a2.062 2.062 0 0 1-2.063-2.065 2.064 2.064 0 1 1 2.063 2.065zm1.782 13.019H3.555V9h3.564v11.452zM22.225 0H1.771C.792 0 0 .774 0 1.729v20.542C0 23.227.792 24 1.771 24h20.451C23.2 24 24 23.227 24 22.271V1.729C24 .774 23.2 0 22.222 0h.003z"/></svg>
 LinkedIn
 </button>
 )}
 </div>

 {status === 'error' && (
 <div className="flex items-center gap-2 mt-2 text-danger text-xs">
 <AlertCircle className="w-3 h-3 flex-shrink-0" /> {errorMessage}
 </div>
 )}
 </div>
 );
 }

 // ─── Full variant ──────────────────────────────────────────────────
 return (
 <div ref={impressionRef} className={`relative mt-6 bg-gradient-to-r ${colors.gradient} border ${colors.border} rounded-2xl overflow-hidden`}>
 <button
 onClick={handleDismiss}
 className="absolute top-3 right-3 p-1 min-w-[44px] min-h-[44px] flex items-center justify-center text-muted hover:text-body rounded-lg transition-colors z-10"
 aria-label={t('leadMagnet.dismiss')}
 >
 <X className="w-4 h-4" />
 </button>

 <div className="p-5 sm:p-6">
 {/* Badge */}
 <div className="inline-flex items-center gap-1.5 px-2.5 py-1 bg-warning-subtle text-warning text-xs font-bold uppercase tracking-wider rounded-full mb-3">
 <Gift className="w-3 h-3" />
 {t('leadMagnet.badge')}
 </div>

 {/* Header */}
 <div className="flex items-start gap-3 mb-3">
 <div className={`p-2.5 ${colors.iconBg} rounded-xl shrink-0`}>
 <IconComponent className={`w-6 h-6 ${colors.iconText}`} />
 </div>
 <div>
 <h4 className="font-bold text-strong text-base leading-tight">
 {t(`leadMagnet.${variant}.title`)}
 </h4>
 <p className="text-sm text-subtle mt-1">
 {t(`leadMagnet.${variant}.desc`)}
 </p>
 </div>
 </div>

 {/* What's included */}
 <div className="space-y-1.5 mb-4">
 <div className="flex items-center gap-2 text-xs text-body">
 <ArrowRight className="w-3 h-3 text-success shrink-0" />
 <span>{t(`leadMagnet.${variant}.bullet1`)}</span>
 </div>
 <div className="flex items-center gap-2 text-xs text-body">
 <ArrowRight className="w-3 h-3 text-success shrink-0" />
 <span>{t(`leadMagnet.${variant}.bullet2`)}</span>
 </div>
 <div className="flex items-center gap-2 text-xs text-body">
 <ArrowRight className="w-3 h-3 text-success shrink-0" />
 <span>{t(`leadMagnet.${variant}.bullet3`)}</span>
 </div>
 </div>

 {/* Form */}
 <form onSubmit={handleSubmit} className="flex flex-col sm:flex-row gap-2">
 <div className="flex-1">
 <label htmlFor={`lead-${variant}`} className="sr-only">{t('newsletter.emailLabel')}</label>
 <EmailInput
 id={`lead-${variant}`}
 value={email}
 onChange={(val) => { setEmail(val); setStatus('idle'); }}
 placeholder={t('newsletter.emailPlaceholder')}
 className="w-full px-4 py-2.5 bg-surface border border-edge rounded-xl focus:outline-none focus-visible:ring-2 focus-visible:ring-info text-strong text-sm"
 />
 </div>
 <button
 type="submit"
 disabled={status === 'loading'}
 className="px-5 py-2.5 bg-gradient-to-r from-warning-strong to-warning-strong text-on-accent font-bold rounded-xl hover:from-warning-strong hover:to-warning-strong-hover transition-[color,background-color,border-color,opacity] disabled:opacity-50 flex items-center justify-center gap-2 text-sm shadow-md whitespace-nowrap"
 >
 {status === 'loading' ? (
 <><Loader2 className="w-4 h-4 animate-spin" /> {t('newsletter.subscribing')}</>
 ) : (
 <><Download className="w-4 h-4" /> {t('leadMagnet.cta')}</>
 )}
 </button>
 </form>
 <EmailConsentCheckbox
   id={`lead-magnet-${variant}-consent`}
   consentKey="communicationsOptIn"
   locale={locale}
   className="mt-2 flex items-start gap-2"
 />

 {/* Social sign-in */}
 <div className="flex items-center gap-3 mt-3 mb-2">
 <div className="flex-1 h-px bg-surface-raised" />
 <span className="text-xs text-muted">{locale === 'it' ? 'oppure' : locale === 'de' ? 'oder' : locale === 'fr' ? 'ou' : 'or'}</span>
 <div className="flex-1 h-px bg-surface-raised" />
 </div>
 <SocialSignInButtons
 locale={locale}
 layout="grid"
 googleWidth={280}
 googleFallbackVariant="sm"
 linkedInResponsiveLabel
 errorContext="leadMagnetCta"
 attribution={LEAD_MAGNET_AUTH_ATTRIBUTION}
 />

 {/* Errors */}
 {status === 'error' && (
 <div className="flex items-center gap-2 mt-2 p-2 bg-danger-subtle rounded-lg text-danger text-xs">
 <AlertCircle className="w-3.5 h-3.5 flex-shrink-0" /> {errorMessage}
 </div>
 )}
 {status === 'exists' && (
 <div className="flex items-center gap-2 mt-2 p-2 bg-warning-subtle rounded-lg text-warning text-xs">
 <AlertCircle className="w-3.5 h-3.5 flex-shrink-0" /> {t('newsletter.alreadySubscribed')}
 </div>
 )}

 {/* Footer: privacy */}
 <div className="flex items-center justify-end mt-3">
 <div className="flex items-center gap-1.5 text-sm text-success">
 <Shield className="w-3 h-3" />
 <span>{t('newsletter.dataPrivacy')}</span>
 </div>
 </div>
 </div>
 </div>
 );
};

export default LeadMagnetCTA;
