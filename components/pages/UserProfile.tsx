import { CANDIDATE_PROPOSAL_ANCHOR, candidateProposalIdFromSearch } from '../../functions/src/candidateProposalLink.js';
/**
 * UserProfile —"Il tuo spazio" unified profile + dashboard
 * 
 * Features:
 * - Google Sign-In with cloud sync (Firestore)
 * - Job position autocomplete with common frontaliere roles
 * - Municipality autocomplete with geographic bias (CO/VA/VB/SO/LC)
 * - Family members management (add/edit/remove with relationships)
 * - Profile completeness progress bar
 * - Contextual gamification CTAs
 * - Quick action links to simulators
 * - Data privacy disclaimer
 */

import React, { useState, useEffect, useLayoutEffect, useCallback, useMemo, useRef } from 'react';
import FamilyMemberRow, { type FamilyMember } from '@/components/community/ProfileFamilyMemberRow';
import CandidateCvDataEditor from '@/components/community/CandidateCvDataEditor';
import CandidateApplicationProposal from '@/components/community/CandidateApplicationProposal';
import AvgRentValue from '@/components/shared/AvgRentValue';
import IrpefAddizionaleValue from '@/components/shared/IrpefAddizionaleValue';
import { reportCaughtError } from '@/services/errorReporter';
import { authorizeApplicationProfileImport, deleteCandidateApplicationProfileData, deleteImportedCandidateCv, downloadImportedCandidateCv, editCandidateProfileAnswer, updateCandidateProposalEmail, uploadCandidateProfileCv } from '@/services/candidateJobProfile';
import UploadProblemNotice, { type FailedUpload } from '@/components/shared/UploadProblemNotice';
import { MAX_UPLOAD_BYTES, problemOfError } from '@/services/uploadedFile';
import { loadUserCvProfile, loadUserProfile as loadPrivateUserProfile, loadUserProfileWithStatus, saveUserProfile, type UserCvProfileRecord } from '@/services/profileFirestore';
import { hasLegacyStoredUserProfile, loadLegacyStoredUserProfileForImport, loadStoredUserProfile, removeLegacyStoredUserProfileAfterImport, saveStoredUserProfile, userLocationCacheKey, userProfileStorageKey, userWeatherCacheKey } from '@/services/userProfileStorage';
import UserProfileCvSection from '@/components/pages/UserProfileCvSection';
import {
 User, LogIn, LogOut, Camera, Briefcase, Users, Calendar, FileCheck,
 Shield, Save, CheckCircle2, MapPin, Heart, Baby, Loader2, Edit3, Sparkles,
 Plus, Trash2, Calculator, BookOpen, ArrowRightLeft, Award,
 AlertCircle, Building2, Navigation, Globe, Banknote,
 Clock, Mail, ExternalLink, Newspaper, Bookmark, ChevronRight,
} from 'lucide-react';
import { useTranslation, type Locale, setLocale as setGlobalLocale, getLocale, LOCALE_LABELS } from '@/services/i18n';
import { buildPath, ensureJobSlugMapLoaded, getApplicationConciergePath } from '@/services/router';
import { fetchApplicationConciergeServices, type ApplicationConciergeService } from '@/services/applicationConciergeService';
import { loadSavedJobs, SAVED_JOBS_CHANGED_EVENT, type SavedJobEntry } from '@/services/savedJobsService';
import { fetchActiveJobIds } from '@/services/jobsService';
import SubscriptionPreferencesController from '@/components/preferences/SubscriptionPreferencesController';
import ResidenceLocationInput from '@/components/community/ResidenceLocationInput';
import TextLimitHint from '@/components/shared/TextLimitHint';
import { MAX_RESIDENCE_LENGTH } from '@/services/residenceLocalities';
import { answerMaxLength, answerMessage, validateAnswer } from '@/functions/src/lib/answerRules.js';
import { useAuth, getUserDisplayName, getUserPhotoURL, promptOneTap, renderGoogleButtonWithReadiness, cancelOneTap, deleteCurrentUser, signInWithFacebook, reAuthFacebook, getLinkedProviders, getAuthEmail, consumeFacebookProfilePrefill, eagerAuth, signInWithLinkedIn } from '@/services/authService';
import { useLinkedInSignInAvailable, linkedInPendingClass } from '@/hooks/useLinkedInSignInAvailable';
import { useJournalistRole } from '@/hooks/useJournalistRole';
import { Analytics } from '@/services/analytics';
import { unlockAchievement } from '@/services/gamificationService';
import { borderCrossings } from '@/data/borderCrossings';
import { fetchBorderWaitCurrent, effectiveWaitMinutes, type BorderWaitCurrentSnapshot } from '@/services/borderWaitCurrentService';
import { fmtMinutes } from '@/services/borderWaitFormat';
import { slugifyCrossingName } from '@/services/borderCrossingSlug';
import { getMunicipalityNames, findMunicipality } from '@/data/municipalities';
import { calculateSimulation } from '@/services/calculationService';
import { defaultTicinoCalculatorTaxYear } from '@/services/ticinoTariffYear';
import { useExchangeRate } from '@/services/exchangeRateService';
import { DEFAULT_INPUTS } from '@/constants';
import { withDerivedHousehold } from '@/services/calculatorHousehold';
import type { SimulationInputs } from '@/types';
import Autocomplete from '@/components/shared/Autocomplete';

// ─── Types ───────────────────────────────────────────────────

/** A candidate's own application to a sponsored ad, surfaced in the profile. */
interface MyApplication {
 id: string;
 jobTitle: string;
 jobSlug: string;
 appliedAtMs: number;
}

export type { FamilyMember } from '@/components/community/ProfileFamilyMemberRow';

export interface UserProfileData {
 workPosition: string;
 age: string;
 gender: string;
 familySituation: string;
 frontaliereType: string;
 municipality: string;
 /** Residence used for job applications; absence keeps legacy municipality unconfirmed. */
 residenceLocation?: string;
 /** Country chosen in the residence selector, kept separate from free-text suffixes. */
 residenceCountry?: string;
 children: string;
 familyMembers: string;
 familyMembersList?: FamilyMember[];
 workplace: string;
 preferredDogana: string;
 preferredLanguage: string;
 grossSalary: string;
 permitExpiry: string;
}

const DEFAULT_PROFILE: UserProfileData = {
 workPosition: '',
 age: '',
 gender: '',
 familySituation: '',
 frontaliereType: '',
 municipality: '',
 children: '',
 familyMembers: '',
 familyMembersList: [],
 workplace: '',
 preferredDogana: '',
 preferredLanguage: '',
 grossSalary: '',
 permitExpiry: '',
};

function localeFromCvLanguage(value: string | undefined): Locale | '' {
 const language = String(value || '').trim().toLocaleLowerCase();
 if (['it', 'en', 'de', 'fr'].includes(language)) return language as Locale;
 return '';
}

function cvProfilePrefill(parsed: NonNullable<UserCvProfileRecord['profile']>): Partial<UserProfileData> {
 const prefill: Partial<UserProfileData> = {};
 if (parsed.workPosition?.trim()) prefill.workPosition = parsed.workPosition.trim();
 if (parsed.workplace?.trim()) prefill.workplace = parsed.workplace.trim();

 if (parsed.age && ['18-25', '26-35', '36-45', '46-55', '56-65', '65+'].includes(parsed.age)) prefill.age = parsed.age;
 if (parsed.gender && ['male', 'female', 'other'].includes(parsed.gender)) prefill.gender = parsed.gender;
 if (parsed.familySituation && ['single', 'married', 'divorced', 'cohabiting'].includes(parsed.familySituation)) prefill.familySituation = parsed.familySituation;
 if (parsed.frontaliereType && ['permit-g', 'permit-b', 'considering'].includes(parsed.frontaliereType)) prefill.frontaliereType = parsed.frontaliereType;
 if (parsed.children && ['0', '1', '2', '3', '4+'].includes(parsed.children)) prefill.children = parsed.children;
 if (parsed.familyMembers && ['1', '2', '3', '4', '5', '6+'].includes(parsed.familyMembers)) prefill.familyMembers = parsed.familyMembers;

 const municipality = parsed.municipality ? findMunicipality(parsed.municipality) : undefined;
 if (municipality) prefill.municipality = `${municipality.name} (${municipality.province})`;

 const crossing = parsed.preferredDogana
  ? borderCrossings.find((item) => item.name.toLocaleLowerCase() === parsed.preferredDogana?.trim().toLocaleLowerCase())
  : undefined;
 if (crossing) prefill.preferredDogana = crossing.name;

 const preferredLanguage = localeFromCvLanguage(parsed.preferredLanguage);
 if (preferredLanguage) prefill.preferredLanguage = preferredLanguage;

 const grossSalary = Number(parsed.grossSalary);
 if (Number.isFinite(grossSalary) && grossSalary > 0) prefill.grossSalary = String(grossSalary);
 if (parsed.permitExpiry && /^\d{4}-\d{2}-\d{2}$/.test(parsed.permitExpiry)) prefill.permitExpiry = parsed.permitExpiry;

 const relationships = ['spouse', 'child', 'parent', 'sibling', 'other'];
 const familyMembersList = (parsed.familyMembersList || []).filter((member) =>
  Boolean(member?.id)
  && relationships.includes(member.relationship)
  && typeof member.liveTogether === 'boolean'
  && typeof member.dependent === 'boolean'
  && (!member.birthYear || /^(?:19|20)\d{2}$/.test(member.birthYear)));
 if (familyMembersList.length) prefill.familyMembersList = familyMembersList;

 return prefill;
}

// ─── Common job positions for frontalieri ────────────────────

const COMMON_POSITIONS = [
 'Software Engineer', 'Project Manager', 'Business Analyst', 'Data Scientist',
 'DevOps Engineer', 'UX Designer', 'Product Manager', 'Consulente IT',
 'Ingegnere meccanico', 'Ingegnere elettronico', 'Ingegnere civile',
 'Tecnico di laboratorio', 'Ricercatore', 'Chimico', 'Biologo',
 'Farmacista', 'Infermiere/a', 'Medico', 'Fisioterapista',
 'Analista finanziario', 'Contabile', 'Revisore', 'Bancario',
 'Responsabile HR', 'Recruiter', 'Formatore',
 'Operaio specializzato', 'Elettricista', 'Idraulico', 'Muratore',
 'Cuoco/a', 'Cameriere/a', 'Receptionist', 'Barista',
 'Autista', 'Magazziniere', 'Logistico',
 'Commesso/a', 'Cassiere/a', 'Store Manager',
 'Architetto', 'Geometra', 'Avvocato', 'Notaio',
 'Insegnante', 'Professore', 'Educatore/trice',
 'Grafico', 'Fotografo', 'Marketing Manager', 'Social Media Manager',
 'Amministratore di sistema', 'DBA', 'QA Engineer', 'Scrum Master',
];

// ─── Common workplace cities for frontalieri ─────────────────

const COMMON_WORKPLACES = [
 'Lugano', 'Mendrisio', 'Chiasso', 'Bellinzona', 'Locarno',
 'Manno', 'Bioggio', 'Mezzovico', 'Stabio', 'Balerna',
 'Rivera', 'Taverne', 'Agno', 'Paradiso', 'Massagno',
 'Vezia', 'Lamone', 'Noranco', 'Grancia', 'Bedano',
 'Cadenazzo', 'Giubiasco', 'Arbedo', 'Monte Carasso',
 'Zurigo', 'Winterthur', 'Baden', 'Zugo', 'Coira',
];

// ─── Firestore persistence (lazy) ────────────────────────────

let firestoreDb: any = null;

const initFirestore = async () => {
 if (firestoreDb) return firestoreDb;
 try {
 const { getFirestore } = await import('firebase/firestore');
 const { app } = await import('@/services/firebase');
 firestoreDb = getFirestore(app);
 return firestoreDb;
 } catch {
 return null;
 }
};

const saveProfileToFirestore = async (uid: string, data: Record<string, unknown>): Promise<boolean> => {
 return saveUserProfile(uid, data);
};

const residenceTooLong = (profile: Pick<UserProfileData, 'residenceLocation'>) => (profile.residenceLocation || '').trim().length > MAX_RESIDENCE_LENGTH;

/** What goes to the profile: a residence no application would take stays on the page, which says so, and the one saved before stays saved. */
export function savableProfile(profile: UserProfileData): Record<string, unknown> {
 if (!residenceTooLong(profile)) return { ...profile };
 const { residenceLocation, residenceCountry, ...rest } = profile;
 return rest;
}

type ProfileAnswer = string | number | boolean | string[];

/** The text of the field as the kind of answer the profile holds. */
function profileAnswerFrom(text: string, current: ProfileAnswer): ProfileAnswer {
 if (typeof current === 'boolean') return text === 'true';
 return Array.isArray(current) ? text.split(',').map(item => item.trim()).filter(Boolean) : text;
}

const PROFILE_STRING_FIELDS = ['workPosition', 'age', 'gender', 'familySituation', 'frontaliereType', 'municipality', 'children', 'familyMembers', 'workplace', 'preferredDogana', 'preferredLanguage', 'grossSalary', 'permitExpiry'] as const;
const PRIVATE_PROFILE_STRING_FIELDS = ['residenceLocation', 'residenceCountry'] as const;

type LegacyProfileImportSources = {
 currentProfile: UserProfileData;
 cloudProfile: Record<string, unknown> | null;
 localProfile: Record<string, unknown> | null;
 legacy: Record<string, unknown>;
 cvPrefill: Partial<UserProfileData>;
 editedFields: ReadonlySet<keyof UserProfileData>;
};

function resolveLegacyStringField(
 field: typeof PROFILE_STRING_FIELDS[number],
 sources: LegacyProfileImportSources,
): string {
 const { currentProfile, cloudProfile, localProfile, legacy, cvPrefill, editedFields } = sources;
 if (editedFields.has(field)) return currentProfile[field];

 const cloudValue = cloudProfile?.[field];
 // The private document and the account cache are both written as complete
 // profile snapshots. Their empty strings are therefore cache defaults, not
 // proof that the owner cleared a field. A field edited during this session
 // was handled above and remains authoritative.
 if (typeof cloudValue === 'string' && cloudValue.trim()) return cloudValue;

 const localValue = localProfile?.[field];
 if (typeof localValue === 'string' && localValue.trim()) return localValue;
 if (currentProfile[field].trim()) return currentProfile[field];
 const legacyValue = legacy[field];
 if (typeof legacyValue === 'string' && legacyValue.trim()) return legacyValue;
 const cvValue = cvPrefill[field];
 return typeof cvValue === 'string' ? cvValue : currentProfile[field];
}

function resolveLegacyFamilyMembers(sources: LegacyProfileImportSources): FamilyMember[] {
 const { currentProfile, cloudProfile, localProfile, legacy, cvPrefill, editedFields } = sources;
 if (editedFields.has('familyMembersList')) return currentProfile.familyMembersList || [];

 const cloudFamily = cloudProfile?.familyMembersList;
 // Empty arrays are the same snapshot default as empty strings above. An
 // active-session deletion is already represented in editedFields.
 if (Array.isArray(cloudFamily) && cloudFamily.length) return cloudFamily as FamilyMember[];

 if (Array.isArray(localProfile?.familyMembersList) && localProfile.familyMembersList.length) {
  return localProfile.familyMembersList as FamilyMember[];
 }
 if (currentProfile.familyMembersList?.length) return currentProfile.familyMembersList;
 if (Array.isArray(legacy.familyMembersList) && legacy.familyMembersList.length) {
  return legacy.familyMembersList as FamilyMember[];
 }
 return Array.isArray(cvPrefill.familyMembersList) ? cvPrefill.familyMembersList : [];
}

export function mergeLegacyProfileImport(sources: LegacyProfileImportSources): UserProfileData {
 const merged = { ...DEFAULT_PROFILE } as UserProfileData;
 PROFILE_STRING_FIELDS.forEach((field) => {
  merged[field] = resolveLegacyStringField(field, sources);
 });
 const { currentProfile, cloudProfile, localProfile, editedFields } = sources;
 PRIVATE_PROFILE_STRING_FIELDS.forEach((field) => {
  const cloudValue = cloudProfile?.[field];
  const localValue = localProfile?.[field];
  const value = editedFields.has(field)
   ? currentProfile[field]
   : typeof cloudValue === 'string' && cloudValue.trim()
    ? cloudValue
    : typeof localValue === 'string' && localValue.trim()
     ? localValue
     : typeof cloudValue === 'string'
      ? cloudValue
      : typeof localValue === 'string'
       ? localValue
       : currentProfile[field];
  if (typeof value === 'string') merged[field] = value;
 });
 merged.familyMembersList = resolveLegacyFamilyMembers(sources);
 return merged;
}

const loadLegacyProfileFromFirestore = async (email: string): Promise<Partial<UserProfileData> | null> => {
 if (!email.trim()) return null;
 try {
 const db = await initFirestore();
 if (!db) return null;
 const { doc, getDoc } = await import('firebase/firestore');
 const key = email.trim().toLowerCase();
 const snap = await getDoc(doc(db, 'newsletter_subscribers', key));
   if (snap.exists()) {
    const data = snap.data();
    const profile: Partial<UserProfileData> = {};
    PROFILE_STRING_FIELDS.forEach((field) => {
     const value = data[field];
     // Legacy subscriber data is a migration fallback. An empty legacy value
     // must not erase a more recent profile cached on this device.
     if (typeof value === 'string' && value.trim()) profile[field] = value;
    });
    if (Array.isArray(data.familyMembersList) && data.familyMembersList.length) {
     profile.familyMembersList = data.familyMembersList;
    }
    return profile;
   }
 return null;
 } catch {
 return null;
 }
};

const loadProfileFromFirestore = async (uid: string, email: string): Promise<Partial<UserProfileData> | null> => {
 const [privateProfile, legacyProfile] = await Promise.all([
  loadPrivateUserProfile(uid),
  loadLegacyProfileFromFirestore(email),
 ]);
 if (!privateProfile && !legacyProfile) return null;
 const merged: Partial<UserProfileData> = {};
 PROFILE_STRING_FIELDS.forEach((field) => {
  const privateValue = privateProfile?.[field];
  const legacyValue = legacyProfile?.[field];
  if (privateProfile && Object.prototype.hasOwnProperty.call(privateProfile, field) && typeof privateValue === 'string') {
   // Preserve explicit private blanks so the owner can clear a CV-derived value.
   merged[field] = privateValue;
  } else if (typeof legacyValue === 'string' && legacyValue.trim()) {
   merged[field] = legacyValue;
  }
 });
 PRIVATE_PROFILE_STRING_FIELDS.forEach((field) => {
  const value = privateProfile?.[field];
  if (typeof value === 'string') merged[field] = value;
 });
 const privateFamily = privateProfile?.familyMembersList;
 if (Array.isArray(privateFamily)) {
  merged.familyMembersList = privateFamily as FamilyMember[];
 } else if (legacyProfile?.familyMembersList?.length) {
  merged.familyMembersList = legacyProfile.familyMembersList;
 }
 return merged;
};

// ─── Exported helpers (used by App.tsx for prefill) ────────────

export function loadUserProfile(uid?: string | null): UserProfileData {
 try {
 const stored = loadStoredUserProfile(uid);
 if (stored) return { ...DEFAULT_PROFILE, ...stored } as UserProfileData;
 } catch { /* ignore */ }
 return DEFAULT_PROFILE;
}

export function profileToSimInputs(profile: UserProfileData): Partial<SimulationInputs> {
 const partial: Partial<SimulationInputs> = {};
 if (profile.familySituation) {
 const map: Record<string, string> = { single: 'SINGLE', married: 'MARRIED', divorced: 'SINGLE', cohabiting: 'SINGLE' };
 partial.maritalStatus = (map[profile.familySituation] || 'SINGLE') as SimulationInputs['maritalStatus'];
 }
 if (profile.children) {
 const n = parseInt(profile.children, 10);
 if (!isNaN(n)) partial.children = n;
 }
 if (profile.familyMembers) {
 const n = parseInt(profile.familyMembers, 10);
 if (!isNaN(n)) partial.familyMembers = n;
 }
 if (profile.age) {
 const midpoints: Record<string, number> = { '18-25': 22, '26-35': 30, '36-45': 40, '46-55': 50, '56-65': 60, '65+': 67 };
 if (midpoints[profile.age]) partial.age = midpoints[profile.age];
 }
 if (profile.municipality) {
 const muni = findMunicipality(profile.municipality);
 if (muni) {
 // Il dataset e' l'elenco ufficiale dei comuni nella fascia di 20 km: chi c'e' e'
 // entro la fascia, anche se `distanceKm` (stima dal centro) supera 20.
 partial.distanceZone = 'WITHIN_20KM';
 }
 }
 if (profile.grossSalary) {
 const salary = parseFloat(profile.grossSalary);
 if (!isNaN(salary) && salary > 0) {
 partial.annualIncomeCHF = salary;
 }
 }
 return partial;
}

// ─── ProfileLoginCTA (reusable CTA for other sections) ────────

export const ProfileLoginCTA: React.FC<{
 onLogin: () => void;
 onDismiss?: () => void;
 t: (key: string) => string;
}> = ({ onLogin, onDismiss, t }) => {
 const [dismissed, setDismissed] = React.useState(false);
 if (dismissed) return null;
 return (
 <div className="flex items-center gap-3 rounded-xl border border-info-border bg-info-subtle p-3">
 <Sparkles size={18} className="text-info flex-shrink-0" />
 <p className="text-xs text-body flex-1">{t('profile.cta.title')}</p>
 <button
 onClick={onLogin}
 className="px-3 py-1 text-xs font-bold text-on-accent bg-info-strong hover:bg-info-strong-hover rounded-lg transition-colors"
 >
 {t('profile.cta.login')}
 </button>
 {onDismiss && (
 <button
 onClick={() => { setDismissed(true); onDismiss(); }}
 className="p-2 min-w-[44px] min-h-[44px] flex items-center justify-center text-xs text-muted hover:text-body rounded-lg"
 aria-label={t('profile.cta.dismiss')}
 >
 ✕
 </button>
 )}
 </div>
 );
};

type ProfileMapCardProps = {
 icon: React.ElementType;
 title: string;
 description: string;
 status: string;
 detail: React.ReactNode;
 action: string;
 onClick: () => void;
};

const ProfileMapCard: React.FC<ProfileMapCardProps> = ({
 icon,
 title,
 description,
 status,
 detail,
 action,
 onClick,
}) => {
 const Icon = icon;
 return (
 <button
  type="button"
  onClick={onClick}
  className="group flex w-full items-start gap-3 bg-surface p-4 text-left transition-colors hover:bg-surface-alt focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-inset sm:gap-4 sm:p-5"
 >
   <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-accent-border bg-accent-subtle text-accent">
    <Icon size={19} aria-hidden="true" />
   </span>
   <span className="min-w-0 flex-1">
    <span className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
     <span className="font-display text-base font-bold text-heading">{title}</span>
     <span className="text-xs font-semibold text-muted">{status}</span>
    </span>
    <span className="mt-1 block text-sm leading-5 text-subtle">{description}</span>
    <span className="mt-3 flex flex-wrap items-center justify-between gap-2">
     <span className="min-w-0 text-sm font-semibold text-strong">{detail}</span>
     <span className="inline-flex shrink-0 items-center gap-1 text-sm font-semibold text-accent">
      {action}
      <ChevronRight size={16} aria-hidden="true" className="transition-transform group-hover:translate-x-0.5" />
     </span>
   </span>
   </span>
 </button>
 );
};

// ─── Component ───────────────────────────────────────────────

const UserProfile: React.FC = () => {
 const { t, locale } = useTranslation();
 const { user, loading: authLoading, signIn, signInFacebook, logout } = useAuth();

 const [conciergeService, setConciergeService] = useState<ApplicationConciergeService | null>(null);
 const [profileImportBusy, setProfileImportBusy] = useState(false);
 const [profileImportError, setProfileImportError] = useState(false);
 const [profileFileProblem, setProfileFileProblem] = useState<FailedUpload | null>(null);
 const runProfileImportAction = async (action: 'authorize' | 'download' | 'delete' | 'enableEmail' | 'disableEmail' | 'replace' | 'deleteProfile', file?: File) => {
   if (!user?.uid) return;
   const uid = user.uid;
   if (action === 'delete' && !window.confirm(t('profile.cv.import.deleteConfirm'))) return;
   if (action === 'deleteProfile' && !window.confirm(t('profile.cv.import.deleteProfileConfirm'))) return;
   setProfileImportBusy(true);
   setProfileImportError(false);
   setProfileFileProblem(null);
   try {
     if (action === 'authorize') await authorizeApplicationProfileImport(uid);
     if (action === 'download') await downloadImportedCandidateCv(uid);
     if (action === 'delete') await deleteImportedCandidateCv(uid);
     if (action === 'deleteProfile') await deleteCandidateApplicationProfileData(uid);
     if (action === 'replace' && file) await uploadCandidateProfileCv(uid, file, true);
     if (action === 'enableEmail' || action === 'disableEmail') {
       const enabled = action === 'enableEmail';
       const result = await updateCandidateProposalEmail(uid, enabled, locale);
       if (result.enabled !== enabled) throw new Error('candidate_proposal_email_unavailable');
     }
     if (action !== 'download') setCvProfile(await loadUserCvProfile(uid));
   } catch (error) {
     if (action === 'replace' && file) setProfileFileProblem({ file, problem: problemOfError(error) });
     else setProfileImportError(true);
   } finally {
     setProfileImportBusy(false);
   }
 };
 const [cvProfile, setCvProfile] = useState<UserCvProfileRecord | null>(null);
 const [editingAnswer, setEditingAnswerValue] = useState<{ key: string; value: string } | null>(null);
 const [answerProblem, setAnswerProblem] = useState('');
 const setEditingAnswer = (next: { key: string; value: string } | null) => {
   setAnswerProblem('');
   setEditingAnswerValue(next);
 };
 const runAnswerAction = async (key: string, action: 'edit' | 'confirm' | 'delete') => {
   if (!user?.uid || !cvProfile?.confirmedProfileAnswers?.[key]) return;
   const record = cvProfile.confirmedProfileAnswers[key];
   const answer = profileAnswerFrom(editingAnswer?.value.trim() || '', record.answer);
   if (action === 'edit') {
     // The rule the server applies (updateConfirmedProfileAnswer): the reason is said here, next to the text.
     const check = validateAnswer(answer as string, record.question, { todayIso: new Date().toISOString().slice(0, 10) });
     setAnswerProblem(check.ok ? '' : answerMessage(check, record.question, locale));
     if (!check.ok) return;
   }
   setProfileImportBusy(true);
   setProfileImportError(false);
   try {
     await editCandidateProfileAnswer(user.uid, key, action, answer);
     setCvProfile(await loadUserCvProfile(user.uid));
     setEditingAnswer(null);
   } catch {
     setProfileImportError(true);
   } finally {
     setProfileImportBusy(false);
   }
 };
 const requestedProposalId = typeof window === 'undefined' ? null : candidateProposalIdFromSearch(window.location.search);
 const confirmedAnswers: NonNullable<UserCvProfileRecord['confirmedProfileAnswers']> = cvProfile?.confirmedProfileAnswers || {};
 const currentProposal = cvProfile?.currentApplicationProposal;
 const selectedProposal = !requestedProposalId || currentProposal?.proposalId === requestedProposalId
   ? currentProposal
   : Object.prototype.hasOwnProperty.call(cvProfile?.emailedApplicationProposals || {}, requestedProposalId)
     ? cvProfile?.emailedApplicationProposals?.[requestedProposalId] : null;
 const [cvProfileLoadedFor, setCvProfileLoadedFor] = useState<string | null>(null);
 useEffect(() => {
   if (requestedProposalId && user?.uid && cvProfileLoadedFor === user.uid) {
     document.getElementById(CANDIDATE_PROPOSAL_ANCHOR)?.scrollIntoView({ block: 'start' });
   }
 }, [requestedProposalId, selectedProposal?.proposalId, user?.uid, cvProfileLoadedFor]);
 const currentUidRef = useRef<string | null>(null);
 useEffect(() => { currentUidRef.current = user?.uid ?? null; }, [user?.uid]);
 const updateCvProfile = useCallback((record: UserCvProfileRecord) => {
  if (user?.uid === record.userId) setCvProfile(record);
 }, [user?.uid]);
 // Profile page needs auth immediately — skip the interaction-deferred loading
 useEffect(() => { eagerAuth(); }, []);
 // Show a "I miei annunci" shortcut only when the user has created publisher ads.
 const [hasPublisherAds, setHasPublisherAds] = useState(false);
 useEffect(() => {
   if (!user) { setHasPublisherAds(false); return; }
   let cancelled = false;
   (async () => {
     try {
       const db = await initFirestore();
       if (!db) return;
       const { collection, query, where, limit, getDocs } = await import('firebase/firestore');
       const snap = await getDocs(
         query(collection(db, 'publisher_jobs'), where('publisherUid', '==', user.uid), limit(1)),
       );
       if (!cancelled) setHasPublisherAds(!snap.empty);
     } catch {
       // best-effort: no shortcut if the lookup fails
     }
   })();
   return () => { cancelled = true; };
 }, [user]);
 // Show a "Redazione" shortcut only for accounts granted the journalist role
 // (managed by an admin from AdminPanel.tsx's "Giornalisti" section).
 const { isJournalist } = useJournalistRole(user);
 // The user's own applications to sponsored ads (in-house / forward-email apply
 // modes write an `applications` doc carrying the denormalised candidateUid +
 // jobTitle + jobSlug). Only paid/sponsored ads expose the in-house form, so
 // every doc here is a sponsored offer by construction.
 const [myApplications, setMyApplications] = useState<MyApplication[]>([]);
 useEffect(() => {
   if (!user) { setMyApplications([]); return; }
   let cancelled = false;
   (async () => {
     try {
       const db = await initFirestore();
       if (!db) return;
       const { collection, query, where, orderBy, limit, getDocs } = await import('firebase/firestore');
       const snap = await getDocs(
         query(
           collection(db, 'applications'),
           where('candidateUid', '==', user.uid),
           orderBy('createdAt', 'desc'),
           limit(20),
         ),
       );
       if (cancelled) return;
       const apps: MyApplication[] = snap.docs.map((d) => {
         const data = d.data() as Record<string, unknown>;
         const ts = data.createdAt as { toMillis?: () => number } | undefined;
         return {
           id: d.id,
           jobTitle: typeof data.jobTitle === 'string' ? data.jobTitle : '',
           jobSlug: typeof data.jobSlug === 'string' ? data.jobSlug : '',
           appliedAtMs: ts?.toMillis ? ts.toMillis() : 0,
         };
       });
       setMyApplications(apps);
     } catch {
       // best-effort: hide the section if the lookup fails (missing index, etc.)
     }
   })();
   return () => { cancelled = true; };
 }, [user]);

 // Keep an active 30-day concierge service one click away from the profile.
 // The API is owner-scoped; the profile never scans public job-board data to
 // infer an entitlement.
 useEffect(() => {
   if (!user) { setConciergeService(null); return; }
   let cancelled = false;
   fetchApplicationConciergeServices(user).then((services) => {
     if (cancelled) return;
     const active = services.find((service) => service.paymentStatus === 'paid'
       && service.serviceStatus === 'active'
       && (!service.expiresAt || new Date(service.expiresAt).getTime() > Date.now()));
     setConciergeService(active || null);
   }).catch(() => {
     if (!cancelled) setConciergeService(null);
   });
   return () => { cancelled = true; };
 }, [user?.uid]);

 // CV-derived data is kept in a private UID document. It is shown here as a
 // safe projection and merged into empty local profile fields so a CV uploaded
 // for either paid flow helps complete the same account profile.
 useEffect(() => {
   setCvProfile(null);
   setCvProfileLoadedFor(null);
   if (!user?.uid) return;
   const uid = user.uid;
   let cancelled = false;
   loadUserCvProfile(uid)
     .then((record) => {
       if (!cancelled) setCvProfile(record?.userId === uid ? record : null);
     })
     .catch(() => {
       if (!cancelled) setCvProfile(null);
     })
     .finally(() => {
       if (!cancelled) setCvProfileLoadedFor(uid);
     });
   return () => { cancelled = true; };
 }, [user?.uid]);

 // Saved jobs (account-gating follow-up to #4466/#4467). The Firestore sync
 // itself is mounted once at app root (App.tsx → subscribeSavedJobsFirestore,
 // keyed on authUser?.uid) — this component only reads the already-live
 // in-memory cache, same pattern JobBoard.tsx uses for its "Salvati" filter.
 const [savedJobs, setSavedJobs] = useState<SavedJobEntry[]>([]);
 useEffect(() => {
   setSavedJobs(loadSavedJobs());
   const onChanged = () => setSavedJobs(loadSavedJobs());
   window.addEventListener(SAVED_JOBS_CHANGED_EVENT, onChanged);
   return () => window.removeEventListener(SAVED_JOBS_CHANGED_EVENT, onChanged);
 }, []);
 // Cross-check saved jobs against the current live listing to flag expired
 // ones (job pruning has active churn — a stale link in the account page or
 // the weekly digest email is a dead end). `null` = not loaded yet, so the
 // section never flashes a false "expired" badge before the check lands.
 const [activeSavedJobIds, setActiveSavedJobIds] = useState<Set<string> | null>(null);
 useEffect(() => {
   if (savedJobs.length === 0) { setActiveSavedJobIds(null); return; }
   let cancelled = false;
   (async () => {
     try {
       const ids = await fetchActiveJobIds();
       if (cancelled) return;
       setActiveSavedJobIds(ids);
     } catch {
       // best-effort: no expired badges rather than a broken section.
     }
   })();
   return () => { cancelled = true; };
 }, [savedJobs.length]);
 // The "my applications" links resolve their canton section from the job slug
 // map (buildPath → getJobMetaForSlug). Ensure it is loaded so an applied
 // non-TI job links to /cerca-lavoro-<canton>/… instead of the legacy TI
 // default; the state bump re-renders once the map is in. Falls back to TI
 // for jobs no longer in the map (expired), preserving prior behaviour.
 const [, setSlugMapReady] = useState(false);
 useEffect(() => { void ensureJobSlugMapLoaded().then(() => setSlugMapReady(true)); }, []);
 const [profile, setProfile] = useState<UserProfileData>(DEFAULT_PROFILE);
 const [profileCloudLoadedFor, setProfileCloudLoadedFor] = useState<string | null>(null);
 const [saveStatus, setSaveStatus] = useState<'idle' | 'saving' | 'saved' | 'failed'>('idle');
 const [showFamily, setShowFamily] = useState(false);
 const [validationErrors, setValidationErrors] = useState<string[]>([]);
 const googleButtonRef = useRef<HTMLDivElement>(null);
 const userEditedProfileFieldsRef = useRef(new Set<keyof UserProfileData>());
 const legacyProfileImportAttemptedForRef = useRef(new Set<string>());
 const profileRef = useRef(profile);
 useLayoutEffect(() => { profileRef.current = profile; }, [profile]);
 const [gisButtonRendered, setGisButtonRendered] = useState(false);
 const linkedInAvailable = useLinkedInSignInAvailable();

 // Live border-wait snapshot for the "preferred dogana" badge below (issue
 // #4892 sibling fix): that badge showed avgWaitMorning/avgWaitEvening's
 // 'n.d.' for ~111/143 crossings — same root defect as BorderMunicipalitiesMap's
 // popup, fixed there via this same service. Fetched once at mount; a
 // failed/null fetch just leaves this null and the badge below falls back to
 // the static fields, same contract as the map popup.
 const [borderWaitSnapshot, setBorderWaitSnapshot] = useState<BorderWaitCurrentSnapshot | null>(null);
 useEffect(() => {
 let cancelled = false;
 fetchBorderWaitCurrent().then(data => {
 if (!cancelled && data) setBorderWaitSnapshot(data);
 });
 return () => { cancelled = true; };
 }, []);

 const municipalityNames = useMemo(() => getMunicipalityNames(), []);

 // Profile completeness calculation
 const completeness = useMemo(() => {
 const fields = ['workPosition', 'age', 'gender', 'familySituation', 'frontaliereType', 'municipality'] as const;
 const filled = fields.filter(f => !!profile[f]).length;
 return Math.round((filled / fields.length) * 100);
 }, [profile]);

 // Municipality info
 const selectedMuni = useMemo(() => {
 if (!profile.municipality) return null;
 return findMunicipality(profile.municipality);
 }, [profile.municipality]);

 // Exchange rate for sidebar widget
 const { rate: fxRate } = useExchangeRate();

 // Quick simulation for sidebar widget (net salary estimate)
 const quickSimResult = useMemo(() => {
 const salary = parseFloat(profile.grossSalary);
 if (!salary || salary <= 0) return null;
 try {
 const profilePartial = profileToSimInputs(profile);
 const simInputs: SimulationInputs = {
 ...DEFAULT_INPUTS,
 ...profilePartial,
 annualIncomeCHF: salary,
 customExchangeRate: fxRate,
 ticinoWithholdingTaxYear: defaultTicinoCalculatorTaxYear(),
 };
 return calculateSimulation(withDerivedHousehold(DEFAULT_INPUTS, simInputs));
 } catch {
 return null;
 }
 }, [profile, fxRate]);

 // Preferred dogana info
 const preferredCrossing = useMemo(() => {
 if (!profile.preferredDogana) return null;
 return borderCrossings.find(c => c.name === profile.preferredDogana) || null;
 }, [profile.preferredDogana]);
 // Keep browser profile cache isolated by authenticated UID.
 useLayoutEffect(() => {
 if (saveTimerRef.current) {
  clearTimeout(saveTimerRef.current);
  saveTimerRef.current = null;
 }
 setProfileCloudLoadedFor(null);
 setCvProfile(null);
 setCvProfileLoadedFor(null);
 userEditedProfileFieldsRef.current.clear();
 if (authLoading) {
  setProfile(DEFAULT_PROFILE);
  setCvProfile(null);
  return;
 }
 const uid = user?.uid || null;
 const stored = loadStoredUserProfile(uid);
 const parsed = { ...DEFAULT_PROFILE, ...(stored || {}) } as UserProfileData;
 setProfile(parsed);
 if (parsed.preferredLanguage && ['it', 'en', 'de', 'fr'].includes(parsed.preferredLanguage)) {
  setGlobalLocale(parsed.preferredLanguage as Locale);
 }
 }, [authLoading, user?.uid]);

 // Load autologin-enabled flag for the current user
 useEffect(() => {
 const email = user ? getAuthEmail(user) : null;
 if (!email) return;
 (async () => {
 try {
 const db = await initFirestore();
 if (!db) return;
 const { doc, getDoc } = await import('firebase/firestore');
 const key = email.trim().toLowerCase();
 const snap = await getDoc(doc(db, 'newsletter_subscribers', key));
 if (snap.exists()) {
 setAutologinEnabled(snap.data()?.autologin_enabled !== false);
 }
 } catch { /* ignore */ }
 })();
 }, [user?.uid]);

 const handleToggleAutologin = async (next: boolean) => {
 const email = user ? getAuthEmail(user) : null;
 if (!email) return;
 setAutologinSaving(true);
 try {
 const db = await initFirestore();
 if (!db) return;
 const { doc, getDoc, setDoc, collection, addDoc, serverTimestamp } = await import('firebase/firestore');
 const key = email.trim().toLowerCase();
 const subscriberRef = doc(db, 'newsletter_subscribers', key);
 const existingSubscriber = await getDoc(subscriberRef);
 if (!existingSubscriber.exists()) return;
 await setDoc(subscriberRef, {
  email: key,
  autologin_enabled: next,
  updated_at: serverTimestamp(),
 updatedAt: serverTimestamp(),
 }, { merge: true });
 await addDoc(collection(db, 'newsletter_subscribers', key, 'events'), {
 email: key,
 event_type: next ? 'autologin_enabled' : 'autologin_disabled',
 source_channel: 'user_profile',
 timestamp: serverTimestamp(),
 occurred_at: new Date().toISOString(),
 }).catch(() => {});
 setAutologinEnabled(next);
 } catch (e) {
 console.warn('[Profile] Toggle autologin failed:', e);
 } finally {
 setAutologinSaving(false);
 }
 };

 // When user signs in, try loading from Firestore (cloud sync)
 useEffect(() => {
 const uid = user?.uid;
 let cancelled = false;
 if (!uid) {
  setProfileCloudLoadedFor(null);
  return () => { cancelled = true; };
 }
 const email = user ? getAuthEmail(user) : null;
 loadProfileFromFirestore(uid, email || '').then((cloudProfile) => {
 if (cancelled) return;
 if (cloudProfile) {
 setProfile(prev => {
 const merged: UserProfileData = { ...prev };
 // Private cloud values, including explicit blanks, are authoritative unless
 // the user has edited that field while the async profile load was in flight.
 PROFILE_STRING_FIELDS.forEach(k => {
 if (Object.prototype.hasOwnProperty.call(cloudProfile, k) && !userEditedProfileFieldsRef.current.has(k)) merged[k] = cloudProfile[k]!;
 });
 PRIVATE_PROFILE_STRING_FIELDS.forEach((field) => {
  if (Object.prototype.hasOwnProperty.call(cloudProfile, field) && !userEditedProfileFieldsRef.current.has(field)) {
   merged[field] = cloudProfile[field] as string;
  }
 });
 if (Object.prototype.hasOwnProperty.call(cloudProfile, 'familyMembersList') && !userEditedProfileFieldsRef.current.has('familyMembersList')) {
 merged.familyMembersList = cloudProfile.familyMembersList || [];
 }
 saveStoredUserProfile(user?.uid, merged as unknown as Record<string, unknown>);
 // Apply saved language preference
 if (merged.preferredLanguage && ['it', 'en', 'de', 'fr'].includes(merged.preferredLanguage)) {
 setGlobalLocale(merged.preferredLanguage as Locale);
 }
 return merged;
 });
 }
 }).finally(() => {
  if (!cancelled) setProfileCloudLoadedFor(uid);
 });
 return () => { cancelled = true; };

 // Newsletter subscription is explicit and is not part of profile sync.
 }, [user?.uid]);

 useEffect(() => {
  const uid = user?.uid;
  if (!uid || profileCloudLoadedFor !== uid || cvProfileLoadedFor !== uid) return;
  if (legacyProfileImportAttemptedForRef.current.has(uid) || !hasLegacyStoredUserProfile()) return;
  legacyProfileImportAttemptedForRef.current.add(uid);

  void (async () => {
   try {
    const legacy = loadLegacyStoredUserProfileForImport();
    if (!legacy) return;

    const cloudRead = await loadUserProfileWithStatus(uid);
    if (!cloudRead.success) throw new Error('Private profile could not be read');
    if (currentUidRef.current !== uid) return;

    const cloudProfile = cloudRead.profile;
    const localProfile = loadStoredUserProfile(uid);
    const currentProfile = profileRef.current;
    const cvPrefill: Partial<UserProfileData> = cvProfile?.userId === uid && cvProfile.profile
      ? cvProfilePrefill(cvProfile.profile)
      : {};
    const merged = mergeLegacyProfileImport({
     currentProfile,
     cloudProfile,
     localProfile,
     legacy,
     cvPrefill,
     editedFields: userEditedProfileFieldsRef.current,
    });

    if (!saveStoredUserProfile(uid, merged as unknown as Record<string, unknown>)) {
     throw new Error('Scoped profile cache could not be saved');
    }
    if (currentUidRef.current !== uid) return;
    setProfile(merged);
    if (merged.preferredLanguage && ['it', 'en', 'de', 'fr'].includes(merged.preferredLanguage)) {
     setGlobalLocale(merged.preferredLanguage as Locale);
    }

    const savedPrivately = await saveProfileToFirestore(uid, merged as unknown as Record<string, unknown>);
    if (currentUidRef.current !== uid) return;
    if (!savedPrivately) {
     throw new Error('Profile recovery could not be completed');
    }
    const latestProfile = profileRef.current;
    const lateEdits: Record<string, unknown> = {};
    PROFILE_STRING_FIELDS.forEach((field) => {
     if (userEditedProfileFieldsRef.current.has(field) && latestProfile[field] !== merged[field]) {
      lateEdits[field] = latestProfile[field];
     }
    });
    PRIVATE_PROFILE_STRING_FIELDS.forEach((field) => {
     if (userEditedProfileFieldsRef.current.has(field) && latestProfile[field] !== merged[field]) {
      lateEdits[field] = latestProfile[field] || '';
     }
    });
    if (userEditedProfileFieldsRef.current.has('familyMembersList')
      && latestProfile.familyMembersList !== merged.familyMembersList) {
     lateEdits.familyMembersList = latestProfile.familyMembersList || [];
    }
    if (Object.keys(lateEdits).length && !await saveProfileToFirestore(uid, lateEdits)) {
     throw new Error('Profile edits made during recovery could not be saved');
    }
    if (!removeLegacyStoredUserProfileAfterImport()) {
     throw new Error('Profile recovery could not be completed');
    }
   } catch (error) {
    console.warn('[Profile] Automatic legacy profile import failed:', error);
   }
  })();
 }, [user?.uid, profileCloudLoadedFor, cvProfileLoadedFor, cvProfile]);

 // Merge Facebook Graph API profile data (age from birthday) into profile
 useEffect(() => {
 const fbData = consumeFacebookProfilePrefill();
 if (!fbData) return;

 setProfile(prev => {
 const merged = { ...prev };
 let changed = false;

 // Age bracket: only if user hasn't set it yet
 if (fbData.age && !prev.age) {
 merged.age = fbData.age;
 changed = true;
 }

 if (changed) {
 saveStoredUserProfile(user?.uid, merged as unknown as Record<string, unknown>);
 }
 return merged;
 });
 }, [user?.uid]);

 useEffect(() => {
   if (!user || profileCloudLoadedFor !== user.uid || cvProfile?.userId !== user.uid) return;
   const parsed = cvProfile?.profile;
   if (!parsed) return;
   const extracted = cvProfilePrefill(parsed);
   const merged = { ...profile };
   const applied: Record<string, unknown> = {};
   Object.entries(extracted).forEach(([field, value]) => {
     if (value == null) return;
     const key = field as keyof UserProfileData;
     if (userEditedProfileFieldsRef.current.has(key)) return;
     const isEmpty = key === 'familyMembersList'
       ? !merged.familyMembersList?.length
       : !String(merged[key] || '').trim();
     if (!isEmpty) return;
     (merged as unknown as Record<string, unknown>)[key] = value;
     applied[key] = value;
   });
   if (!Object.keys(applied).length) return;
   setProfile(merged);
   saveStoredUserProfile(user.uid, merged as unknown as Record<string, unknown>);
   if (applied.preferredLanguage && merged.preferredLanguage) {
     setGlobalLocale(merged.preferredLanguage as Locale);
   }
   if (Object.keys(applied).length) {
    void saveProfileToFirestore(user.uid, applied);
   }
 }, [cvProfile, profile, profileCloudLoadedFor, user]);

 // Google One Tap: prompt when user is not signed in. Authentication here is
 // access-only; newsletter consent is collected only by an explicit
 // communications form or contextual gate. One Tap draws its own prompt in a
 // cross-origin iframe, so it cannot be used to display a newsletter notice.
 // Listed in `SIGN_IN_SURFACES`, tests/consent-shown-at-signup.test.tsx; the
 // `merge-update` verdict in the same file covers only the preference write.
 useEffect(() => {
 if (user || authLoading) return;
 
 // Show One Tap prompt after a brief delay
 const oneTapTimer = setTimeout(() => {
 void promptOneTap().catch(error => reportCaughtError(error, 'profile.oneTapPrompt'));
 }, 1500);
 
 // Render the Google button in the container (wait for ref to be available)
 const buttonTimer = setTimeout(() => {
 if (googleButtonRef.current) {
 // Readiness is read after GIS has loaded: the fallback covers the container until then
 void renderGoogleButtonWithReadiness(googleButtonRef.current, {
 theme: 'outline',
 size: 'large',
 text: 'signin_with',
 }).then(setGisButtonRendered)
 .catch(error => reportCaughtError(error, 'profile.renderGoogleButton'));
 }
 }, 100);
 
 return () => {
 clearTimeout(oneTapTimer);
 clearTimeout(buttonTimer);
 cancelOneTap();
 };
 }, [user, authLoading]);

 useEffect(() => {
 }, []);

 const handleGoogleSignIn = async () => {
 Analytics.trackUIInteraction('profile', 'auth', 'google_signin', 'click');
 const result = await signIn();
 if (result) {
 unlockAchievement('social_login');
 Analytics.trackUIInteraction('profile', 'auth', 'google_signin', 'success');
 }
 };

 const handleFacebookSignIn = async () => {
 Analytics.trackUIInteraction('profile', 'auth', 'facebook_signin', 'click');
 const result = await signInFacebook();
 if (result) {
 unlockAchievement('social_login');
 Analytics.trackUIInteraction('profile', 'auth', 'facebook_signin', 'success');
 }
 };

 const handleLogout = async () => {
 await logout();
 Analytics.trackUIInteraction('profile', 'auth', 'logout', 'click');
 };

 const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
 const [deleting, setDeleting] = useState(false);
 const [privacyOpen, setPrivacyOpen] = useState(false);
 const [prefersReducedMotion, setPrefersReducedMotion] = useState(false);
 const [autologinEnabled, setAutologinEnabled] = useState<boolean>(true);
 const [autologinSaving, setAutologinSaving] = useState<boolean>(false);
 const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

 useEffect(() => {
 try {
 const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
 setPrefersReducedMotion(mq.matches);
 const handler = (e: MediaQueryListEvent) => setPrefersReducedMotion(e.matches);
 if (mq.addEventListener) mq.addEventListener('change', handler);
 else mq.addListener(handler as any);
 return () => {
 if (mq.removeEventListener) mq.removeEventListener('change', handler);
 else mq.removeListener(handler as any);
 };
 } catch {
 setPrefersReducedMotion(false);
 }
 }, []);

 const handleDeleteAccount = async () => {
 if (!user?.uid) return;
 if (saveTimerRef.current) {
 clearTimeout(saveTimerRef.current);
 saveTimerRef.current = null;
 }
 setDeleting(true);
 try {
 // 1. Delete Firestore profile
 const db = await (async () => {
 try {
 const { getFirestore } = await import('firebase/firestore');
 const { app } = await import('@/services/firebase');
 return getFirestore(app);
 } catch { return null; }
 })();
 if (db) {
 const { deleteDoc, collection, getDocs, query, where } = await import('firebase/firestore');
 // Newsletter / job-alert rows are email-keyed and the client cannot delete
 // `newsletter_subscribers/{email}` (no `allow delete` in firestore.rules).
 // Swallowing that denial used to look like a PII wipe while the pending
 // subscriber stayed and still got the confirmation email. Erasure of those
 // docs is Admin-SDK `cleanupUserDataOnAccountDelete` (auth onDelete), which
 // runs after `deleteCurrentUser` below. A pending auto-save is cancelled
 // above so it cannot recreate the row between here and Auth delete.
 // Delete feedback entries
 const feedbackQuery = query(collection(db, 'feedback'), where('userId', '==', user.uid));
 const feedbackSnap = await getDocs(feedbackQuery).catch(() => null);
 if (feedbackSnap) {
 for (const d of feedbackSnap.docs) {
 await deleteDoc(d.ref).catch(() => {});
 }
 }
 }
 // The app owns the shared Firestore client. Account deletion can fail or
 // require reauthentication, so this flow must leave that client usable.
 // 2. Clear localStorage
 localStorage.removeItem(userProfileStorageKey(user.uid));
 localStorage.removeItem(userWeatherCacheKey(user.uid));
 localStorage.removeItem(userLocationCacheKey(user.uid));
 localStorage.removeItem('frontaliere_user_profile');
 localStorage.removeItem('morning_weather_cache');
 localStorage.removeItem('user_location_cache');
 localStorage.removeItem('frontaliere_achievements');
 // 3. Delete Firebase Auth account
 const deleted = await deleteCurrentUser();
 if (deleted) {
 localStorage.removeItem('newsletter_subscribed');
 localStorage.removeItem('newsletter_pending_email');
 localStorage.removeItem('newsletter_pending_since');
 setShowDeleteConfirm(false);
 // Reset profile to default
 setProfile(DEFAULT_PROFILE);
 Analytics.trackUIInteraction('profile', 'account', 'delete', 'success');
 }
 } catch (e) {
 console.warn('[Profile] Account deletion error:', e);
 reportCaughtError(e, 'userProfile.deleteAccount');
 } finally {
 setDeleting(false);
 }
 };

 const handleExportData = () => {
 const exportData: Record<string, unknown> = {
 exportDate: new Date().toISOString(),
 source: 'Frontaliere Ticino',
 profile: profile,
 achievements: (() => { try { return JSON.parse(localStorage.getItem('frontaliere_achievements') || '{}'); } catch { return {}; } })(),
 preferences: {
 theme: localStorage.getItem('theme') || 'light',
 locale: getLocale(),
 },
 };
 if (typeof Blob === 'undefined' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function' || typeof URL.revokeObjectURL !== 'function' || typeof document === 'undefined') return;
 const blob = new Blob([JSON.stringify(exportData, null, 2)], { type: 'application/json' });
 const url = URL.createObjectURL(blob);
 let a: HTMLAnchorElement | null = null;
 try {
 a = document.createElement('a');
 a.href = url;
 a.download = `frontaliere-dati-personali-${new Date().toISOString().slice(0, 10)}.json`;
 document.body.appendChild(a);
 a.click();
 } finally {
 a?.remove();
 URL.revokeObjectURL(url);
 }
 Analytics.trackUIInteraction('profile', 'gdpr', 'export_data', 'click');
 };

 const autoSave = useCallback((updatedProfile: UserProfileData) => {
 saveStoredUserProfile(user?.uid, updatedProfile as unknown as Record<string, unknown>);
 if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
 saveTimerRef.current = setTimeout(async () => {
 setSaveStatus('saving');
 const uid = user?.uid;
 if (uid && !await saveProfileToFirestore(uid, savableProfile(updatedProfile))) {
 setSaveStatus('failed');
 return;
 }
 setSaveStatus('saved');
 const fields = ['workPosition', 'age', 'familySituation', 'frontaliereType', 'municipality', 'grossSalary'] as const;
 const filled = fields.filter(f => !!updatedProfile[f]).length;
 if (filled === fields.length) unlockAchievement('profile_complete');
 setTimeout(() => setSaveStatus('idle'), 2000);
 }, 800);
 }, [user?.uid]);

 const updateField = (field: keyof UserProfileData, value: string) => {
 userEditedProfileFieldsRef.current.add(field);
 setProfile(prev => {
 const updated = { ...prev, [field]: value };
 autoSave(updated);
 return updated;
 });
 };

 const updateResidenceLocation = (value: string, country: string) => {
  userEditedProfileFieldsRef.current.add('residenceLocation');
  userEditedProfileFieldsRef.current.add('residenceCountry');
  setProfile(prev => {
   const updated = { ...prev, residenceLocation: value, residenceCountry: country };
   autoSave(updated);
   return updated;
  });
 };

 const scrollToProfileForm = useCallback((field?: keyof UserProfileData) => {
  const target = document.getElementById(field || 'profile-personal-info');
  if (!target) return;
  target.scrollIntoView?.({ behavior: prefersReducedMotion ? 'auto' : 'smooth', block: 'start' });
  if (field) {
   window.setTimeout(() => document.getElementById(field)?.focus(), prefersReducedMotion ? 0 : 350);
  }
 }, [prefersReducedMotion]);

 // Family members management
 // Helper to sync counters from family members list
 const syncFamilyCounters = (members: FamilyMember[]): Partial<UserProfileData> => {
 const childCount = members.filter(m => m.relationship === 'child').length;
 return {
 children: String(childCount),
 familyMembers: String(members.length + 1), // +1 for self
 };
 };

 const markFamilyProfileEdited = () => {
 userEditedProfileFieldsRef.current.add('familyMembersList');
 userEditedProfileFieldsRef.current.add('children');
 userEditedProfileFieldsRef.current.add('familyMembers');
 };

 const addFamilyMember = () => {
 markFamilyProfileEdited();
 const newMember: FamilyMember = {
 id: Date.now().toString(36),
 relationship: 'child',
 liveTogether: true,
 dependent: true,
 };
 setProfile(prev => {
 const newList = [...(prev.familyMembersList || []), newMember];
 const updated = { ...prev, familyMembersList: newList, ...syncFamilyCounters(newList) };
 autoSave(updated);
 return updated;
 });
 };

 const updateFamilyMember = (updatedMember: FamilyMember) => {
 markFamilyProfileEdited();
 setProfile(prev => {
 const newList = (prev.familyMembersList || []).map(m => m.id === updatedMember.id ? updatedMember : m);
 const updated = { ...prev, familyMembersList: newList, ...syncFamilyCounters(newList) };
 autoSave(updated);
 return updated;
 });
 };

 const removeFamilyMember = (id: string) => {
 markFamilyProfileEdited();
 setProfile(prev => {
 const newList = (prev.familyMembersList || []).filter(m => m.id !== id);
 const updated = { ...prev, familyMembersList: newList, ...syncFamilyCounters(newList) };
 autoSave(updated);
 return updated;
 });
 };

 // ─── Sign-in screen ─────────────────────────────────────────

 if (!user && !authLoading) {
 return (
 <div className="mx-auto max-w-lg animate-fade-in">
 <div className="overflow-hidden rounded-2xl border border-edge bg-surface shadow-stripe-sm">
 {/* Header */}
 <div className="bg-surface-inverted p-4 text-center text-on-accent sm:p-8">
 <div className="w-20 h-20 mx-auto bg-on-accent/25 rounded-full flex items-center justify-center mb-4">
 <User size={40} className="text-on-accent/90" />
 </div>
 <h1 className="text-2xl font-extrabold font-display">{t('profile.title')}</h1>
 <p className="text-on-accent/70 text-sm mt-2">{t('profile.subtitle')}</p>
 </div>

 {/* Sign-in card */}
 <div className="p-4 sm:p-8 space-y-6">
 <div className="text-center space-y-3">
 <p className="text-subtle text-sm leading-relaxed">
 {t('profile.signInDescription')}
 </p>
 </div>

 {/* Benefits list */}
 <div className="space-y-2">
 {['personalizedSim', 'cloudSync', 'contextual'].map(key => (
 <div key={key} className="flex items-center gap-2 text-xs text-subtle">
 <CheckCircle2 size={14} className="text-success flex-shrink-0" />
 {t(`profile.benefit.${key}`)}
 </div>
 ))}
 </div>

 {/* One fixed box: the fallback overlays the GIS container, so «LinkedIn» below never moves */}
 <div className="relative h-[44px]" data-google-signin-slot>
 {/* Google Sign-In Button Container (rendered by Google Identity Services) */}
 <div ref={googleButtonRef} className="absolute inset-0 flex w-full items-center justify-center overflow-hidden rounded-xl" />

 {/* Fallback button if GIS doesn't load */}
 {!gisButtonRendered && (
 <button
 onClick={handleGoogleSignIn}
 className="group absolute inset-0 flex w-full items-center justify-center gap-3 rounded-xl border border-edge bg-surface px-6 transition-[border-color,box-shadow] hover:border-accent hover:shadow-stripe-sm"
 >
 <svg viewBox="0 0 24 24" className="w-5 h-5" aria-hidden="true">
 <path d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 01-2.2 3.32v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.1z" fill="#4285F4" />
 <path d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" fill="#34A853" />
 <path d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z" fill="#FBBC05" />
 <path d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" fill="#EA4335" />
 </svg>
 <span className="font-semibold text-body group-hover:text-accent transition-colors">
 {t('profile.signInWithGoogle')}
 </span>
 </button>
 )}
 </div>

 {/* LinkedIn Sign-In Button (conditional on Remote Config) */}
 {linkedInAvailable !== false && (
 <button
 type="button"
 onClick={() => signInWithLinkedIn()}
 className={`flex min-h-11 w-full items-center justify-center gap-3 rounded-xl border border-brand-linkedin bg-brand-linkedin px-6 py-3.5 font-semibold text-on-accent transition-[color,background-color,border-color,box-shadow] hover:border-brand-linkedin-hover hover:bg-brand-linkedin-hover hover:shadow-stripe-sm${linkedInPendingClass(linkedInAvailable)}`}
 >
 <svg className="w-5 h-5" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M20.447 20.452h-3.554v-5.569c0-1.328-.027-3.037-1.852-3.037-1.853 0-2.136 1.445-2.136 2.939v5.667H9.351V9h3.414v1.561h.046c.477-.9 1.637-1.85 3.37-1.85 3.601 0 4.267 2.37 4.267 5.455v6.286zM5.337 7.433a2.062 2.062 0 0 1-2.063-2.065 2.064 2.064 0 1 1 2.063 2.065zm1.782 13.019H3.555V9h3.564v11.452zM22.225 0H1.771C.792 0 0 .774 0 1.729v20.542C0 23.227.792 24 1.771 24h20.451C23.2 24 24 23.227 24 22.271V1.729C24 .774 23.2 0 22.222 0h.003z"/></svg>
 <span>{locale === 'it' ? 'Continua con LinkedIn' : locale === 'de' ? 'Mit LinkedIn fortfahren' : locale === 'fr' ? 'Continuer avec LinkedIn' : 'Continue with LinkedIn'}</span>
 </button>
 )}

 {/* Facebook Sign-In Button — hidden until Facebook app approval
 <button
 onClick={handleFacebookSignIn}
 className="w-full flex items-center justify-center gap-3 px-6 py-3.5 bg-brand-facebook border-2 border-brand-facebook rounded-2xl hover:bg-brand-facebook-hover hover:shadow-lg transition-[color,background-color,box-shadow] group"
 >
 <svg viewBox="0 0 24 24" className="w-5 h-5" fill="white" aria-hidden="true">
 <path d="M24 12.073c0-6.627-5.373-12-12-12s-12 5.373-12 12c0 5.99 4.388 10.954 10.125 11.854v-8.385H7.078v-3.47h3.047V9.43c0-3.007 1.792-4.669 4.533-4.669 1.312 0 2.686.235 2.686.235v2.953H15.83c-1.491 0-1.956.925-1.956 1.874v2.25h3.328l-.532 3.47h-2.796v8.385C19.612 23.027 24 18.062 24 12.073z" />
 </svg>
 <span className="font-semibold text-on-accent">
 {t('profile.signInWithFacebook')}
 </span>
 </button>
 */}

 <div className="flex items-center gap-2 justify-center text-xs text-muted">
 <Shield size={12} />
 <span>{t('profile.privacyNote')}</span>
 </div>
 </div>
 </div>
 </div>
 );
 }

 // ─── Loading ─────────────────────────────────────────────────

 if (authLoading) {
 return (
 <div className="mx-auto max-w-6xl animate-pulse rounded-2xl border border-edge bg-surface p-4 shadow-stripe-sm sm:p-6" role="status" aria-label={t('profile.title')}>
  <div className="flex items-center gap-4">
   <div className="h-14 w-14 rounded-full bg-surface-raised" />
   <div className="space-y-2">
    <div className="h-4 w-40 rounded bg-surface-raised" />
    <div className="h-3 w-56 rounded bg-surface-raised" />
   </div>
  </div>
  <div className="mt-6 h-3 w-full rounded bg-surface-raised" />
  <div className="mt-3 h-3 w-2/3 rounded bg-surface-raised" />
 </div>
 );
 }

 // ─── Signed-in:"Il tuo spazio" ────────────────────────────

 const photoURL = getUserPhotoURL(user, user?.uid);
 const displayName = getUserDisplayName(user);
 const missingProfileField = (['municipality', 'frontaliereType', 'workPosition', 'age', 'familySituation', 'gender'] as const)
  .find((field) => !profile[field]) || null;
 const nextProfileLabel = missingProfileField ? t(`profile.${missingProfileField}`) : null;
 const preferredCrossingWait = preferredCrossing
  ? effectiveWaitMinutes(borderWaitSnapshot?.perCrossing?.[slugifyCrossingName(preferredCrossing.name)])
  : null;
 const dispatchNavigation = (tab: string, subTab?: string) => {
  window.dispatchEvent(new CustomEvent('navigate-tab', { detail: { tab, ...(subTab ? { subTab } : {}) } }));
 };

 return (
 <div className="mx-auto max-w-6xl space-y-6 animate-fade-in">
 {/* Profile header card */}
 <div className="overflow-hidden rounded-2xl border border-edge bg-surface shadow-stripe-sm">
 <div className="bg-surface-inverted p-4 text-on-accent sm:p-6">
 <div className="flex items-center gap-5">
 <div className="relative">
 {photoURL ? (
 <img
 src={photoURL}
 alt={displayName}
 width={72}
 height={72}
 loading="lazy"
 className="h-[72px] w-[72px] rounded-full object-cover ring-2 ring-on-accent/40"
 referrerPolicy="no-referrer"
 />
 ) : (
 <div className="flex h-[72px] w-[72px] items-center justify-center rounded-full bg-on-accent/20 ring-2 ring-on-accent/40">
 <Camera size={28} className="text-on-accent/70" />
 </div>
 )}
 </div>
 <div className="flex-1 min-w-0">
 <h2 className="text-xl font-bold font-display truncate">{displayName}</h2>
 {getAuthEmail(user) ? (
 <p className="text-on-accent/70 text-sm truncate">{getAuthEmail(user)}</p>
 ) : getLinkedProviders(user).includes('facebook.com') ? (
 <button
 onClick={async () => { await reAuthFacebook(); }}
 className="flex items-center gap-1.5 text-on-accent text-xs hover:text-on-accent transition-colors mt-0.5"
 title={t('profile.facebookReauth') || 'Riprova per ottenere l\'email'}
 >
 <AlertCircle size={12} />
 <span>{t('profile.emailNotShared') || 'Email non condivisa — riprova'}</span>
 </button>
 ) : null}
 </div>
 <button
 onClick={handleLogout}
 className="flex-shrink-0 rounded-xl bg-on-accent/15 p-2.5 transition-colors hover:bg-on-accent/25"
 aria-label={t('profile.logout')}
 title={t('profile.logout')}
 >
 <LogOut size={18} />
 </button>
 </div>

 {/* Profile completeness bar */}
 <div className="mt-4">
 <div className="flex items-center justify-between text-xs mb-1.5">
 <span className="text-on-accent/70 font-medium">{t('profile.completeness')}</span>
 <span className="font-bold">{completeness}%</span>
 </div>
 <div className="w-full bg-on-accent/20 rounded-full h-2 overflow-hidden">
 <div
 className="bg-surface rounded-full h-2 transition-transform duration-500 origin-left [transform:var(--bar-sx)]"
 style={{ ['--bar-sx']: `scaleX(${completeness / 100})` } as React.CSSProperties}
 />
 </div>
 {completeness < 100 && (
 <p className="text-on-accent/70 text-xs mt-1">{t('profile.completeForBetter')}</p>
 )}
 </div>
 </div>

 {/* ─── Today panel: one clear next step ─────────────────── */}
 <section className="rounded-2xl border border-edge bg-surface p-4 text-heading shadow-stripe-sm sm:p-6 lg:p-7" aria-labelledby="profile-today-title">
  <div className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
   <div>
    <h2 id="profile-today-title" className="font-display text-xl font-bold tracking-tight text-heading">{t('profile.dashboard.todayTitle')}</h2>
    <p className="mt-1 max-w-2xl text-sm leading-6 text-subtle">{t('profile.dashboard.todayDescription')}</p>
   </div>
   <span className="inline-flex w-fit items-center rounded-full border border-edge bg-surface-alt px-3 py-1 text-xs font-semibold text-subtle">
    {completeness}% {t('profile.dashboard.progress')}
   </span>
  </div>

  <div className="mt-5 grid gap-4 lg:grid-cols-[minmax(0,1.45fr)_minmax(16rem,0.75fr)]">
   <div className="rounded-xl border border-edge bg-surface-alt/60 p-4 text-heading sm:p-5">
    <div className="flex items-start gap-3">
     <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-accent-subtle text-accent">
      <Sparkles size={19} aria-hidden="true" />
     </span>
     <div className="min-w-0 flex-1">
      <h3 className="font-display text-lg font-bold text-heading">
       {nextProfileLabel ? `${t('profile.dashboard.completeField')}: ${nextProfileLabel}` : t('profile.dashboard.profileReady')}
      </h3>
      <p className="mt-1 text-sm leading-5 text-subtle">
       {nextProfileLabel ? t('profile.dashboard.completeFieldDescription') : t('profile.dashboard.profileReadyDescription')}
      </p>
      <button
       type="button"
       onClick={() => missingProfileField ? scrollToProfileForm(missingProfileField) : dispatchNavigation('calculator')}
       className="mt-4 inline-flex min-h-11 items-center gap-2 rounded-xl bg-accent-strong px-4 py-2.5 text-sm font-bold text-on-accent transition-colors hover:bg-accent-strong-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2"
      >
       {nextProfileLabel ? t('profile.dashboard.completeProfile') : t('profile.dashboard.openSimulation')}
       <ChevronRight size={16} aria-hidden="true" />
      </button>
     </div>
    </div>
   </div>

   <div className="rounded-xl border border-edge bg-surface-alt p-4 sm:p-5">
    <div className="flex items-center justify-between gap-3">
     <p className="text-sm font-semibold text-subtle">{t('profile.completeness')}</p>
     <CheckCircle2 size={18} className={completeness === 100 ? 'text-success' : 'text-muted'} aria-hidden="true" />
    </div>
    <p className="mt-2 font-display text-4xl font-bold tabular-nums">{completeness}%</p>
    <div className="mt-3 h-2 overflow-hidden rounded-full bg-surface-raised" role="progressbar" aria-valuenow={completeness} aria-valuemin={0} aria-valuemax={100} aria-label={t('profile.completeness')}>
     <div className="h-full origin-left rounded-full bg-accent transition-transform duration-500 [transform:var(--bar-sx)]" style={{ ['--bar-sx']: `scaleX(${completeness / 100})` } as React.CSSProperties} />
    </div>
    <p className="mt-3 text-sm leading-5 text-subtle">
     {completeness === 100 ? t('profile.dashboard.profileReady') : t('profile.completeForBetter')}
    </p>
   </div>
  </div>

  <div className="mt-5 flex items-center gap-2 overflow-x-auto pb-1" aria-label={t('profile.quickActions')}>
   <span className="shrink-0 text-xs font-semibold text-muted">{t('profile.quickActions')}</span>
   {[
    { icon: Calculator, label: t('profile.action.simulate'), tab: 'calculator' },
    { icon: Sparkles, label: t('profile.action.whatif'), tab: 'calculator', subTab: 'whatif' },
    { icon: ArrowRightLeft, label: t('profile.action.exchange'), tab: 'confronti', subTab: 'exchange' },
    { icon: BookOpen, label: t('profile.action.guide'), tab: 'guida' },
   ].map((action) => (
    <button
     type="button"
     key={action.label}
     onClick={() => dispatchNavigation(action.tab, action.subTab)}
     className="inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-xl border border-edge bg-surface px-3 py-2 text-xs font-semibold text-subtle transition-colors hover:border-accent-border hover:bg-surface-alt hover:text-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
    >
     <action.icon size={14} aria-hidden="true" />
     {action.label}
    </button>
   ))}
   {hasPublisherAds && (
    <a href={buildPath({ activeTab: 'publisher-dashboard' }, locale)} className="inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-xl border border-edge bg-surface px-3 py-2 text-xs font-semibold text-subtle transition-colors hover:border-accent-border hover:bg-surface-alt hover:text-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent">
     <Briefcase size={14} aria-hidden="true" />
     {t('profile.action.myListings')}
    </a>
   )}
   {isJournalist && (
    <a href={buildPath({ activeTab: 'journalist-dashboard' }, locale)} className="inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-xl border border-edge bg-surface px-3 py-2 text-xs font-semibold text-subtle transition-colors hover:border-accent-border hover:bg-surface-alt hover:text-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent">
     <Newspaper size={14} aria-hidden="true" />
     {t('profile.action.journalistDashboard')}
    </a>
   )}
  </div>
 </section>

 {/* ─── Profile map: four areas, one tap away ─────────────── */}
 <section className="overflow-hidden rounded-2xl border border-edge bg-surface shadow-stripe-sm" aria-labelledby="profile-map-title">
  <div className="border-b border-edge p-4 sm:p-5">
   <h2 id="profile-map-title" className="font-display text-xl font-bold tracking-tight text-heading">{t('profile.dashboard.mapTitle')}</h2>
   <p className="mt-1 max-w-2xl text-sm leading-6 text-subtle">{t('profile.dashboard.mapDescription')}</p>
  </div>
  <div className="divide-y divide-edge">
   <ProfileMapCard
    icon={Calculator}
    title={t('profile.dashboard.financeTitle')}
    description={t('profile.dashboard.financeDescription')}
    status={quickSimResult ? t('profile.dashboard.statusReady') : t('profile.dashboard.statusStart')}
    detail={quickSimResult ? (
     <span className="block tabular-nums">
      <span className="block">{Math.round(quickSimResult.chResident.netIncomeMonthly).toLocaleString('de-CH')} CHF · {Math.round(quickSimResult.itResident.netIncomeMonthly).toLocaleString('de-CH')} EUR</span>
      <span className="mt-1 block text-xs font-medium text-warning">1 CHF = {fxRate.toFixed(4)} EUR · {t('profile.widget.live')}</span>
     </span>
    ) : t('profile.dashboard.financeEmpty')}
    action={t('profile.dashboard.financeAction')}
    onClick={() => dispatchNavigation('calculator')}
   />
   <ProfileMapCard
    icon={Navigation}
    title={t('profile.dashboard.mobilityTitle')}
    description={t('profile.dashboard.mobilityDescription')}
    status={preferredCrossing ? t('profile.dashboard.statusReady') : t('profile.dashboard.statusStart')}
    detail={preferredCrossing ? (
     <span className="block min-w-0">
      <span className="block truncate">{preferredCrossing.name}</span>
      {preferredCrossingWait !== null && <span className="mt-1 block text-xs font-medium text-success">{t('guide.municipalities.detail.currentWait')}: {fmtMinutes(preferredCrossingWait)}</span>}
     </span>
    ) : t('profile.dashboard.mobilityEmpty')}
    action={t('profile.dashboard.mobilityAction')}
    onClick={() => preferredCrossing ? dispatchNavigation('morning') : scrollToProfileForm('preferredDogana')}
   />
   <ProfileMapCard
    icon={Building2}
    title={t('profile.dashboard.homeTitle')}
    description={t('profile.dashboard.homeDescription')}
    status={profile.municipality && profile.familySituation ? t('profile.dashboard.statusReady') : t('profile.dashboard.statusStart')}
    detail={selectedMuni ? (
     <span className="block truncate">{selectedMuni.name}{profile.familyMembers ? ` · ${profile.familyMembers} ${t('profile.familyMembers').toLocaleLowerCase()}` : ''}</span>
    ) : t('profile.dashboard.homeEmpty')}
    action={t('profile.dashboard.homeAction')}
    onClick={() => scrollToProfileForm(selectedMuni ? 'familySituation' : 'municipality')}
   />
   <ProfileMapCard
    icon={Briefcase}
    title={t('profile.dashboard.workTitle')}
    description={t('profile.dashboard.workDescription')}
    status={profile.workPosition || profile.workplace || myApplications.length > 0 ? t('profile.dashboard.statusReady') : t('profile.dashboard.statusStart')}
    detail={profile.workPosition || profile.workplace || (myApplications.length > 0 ? t('profile.applications.title') : t('profile.dashboard.workEmpty'))}
    action={profile.workPosition || profile.workplace ? t('profile.dashboard.workAction') : t('profile.dashboard.workSetupAction')}
    onClick={() => profile.workPosition || profile.workplace ? dispatchNavigation('job-board') : scrollToProfileForm('workPosition')}
   />
  </div>
 </section>

 <div className="overflow-hidden rounded-2xl border border-edge bg-surface shadow-stripe-sm">
 {/* ─── Permit Deadline Tracker Card ─────────────────── */}
 {profile.permitExpiry && (() => {
 const today = new Date();
 today.setHours(0, 0, 0, 0);
 const expiry = new Date(profile.permitExpiry + 'T00:00:00');
 const diffMs = expiry.getTime() - today.getTime();
 const diffDays = Math.ceil(diffMs / (1000 * 60 * 60 * 24));
 const diffMonths = Math.max(0, Math.round(diffDays / 30.44));
 const isExpired = diffDays <= 0;
 const isUrgent = diffDays > 0 && diffDays <= 60;
 const isSoon = diffDays > 60 && diffDays <= 180;

 const bgColor = isExpired
 ? 'bg-danger-subtle border-danger-border'
 : isUrgent
 ? 'bg-warning-subtle border-warning-border'
 : isSoon
 ? 'bg-accent-subtle border-accent-border'
 : 'bg-success-subtle border-success-border';

 const textColor = isExpired
 ? 'text-danger'
 : isUrgent
 ? 'text-warning'
 : isSoon
 ? 'text-accent'
 : 'text-success';

 const numColor = isExpired
 ? 'text-danger'
 : isUrgent
 ? 'text-warning'
 : isSoon
 ? 'text-link'
 : 'text-success';

 const permitLabel = profile.frontaliereType === 'permit-g' ? t('profile.permitG') : t('profile.permitB');

 return (
 <div className={`border-b border-edge p-4 sm:p-6 ${bgColor}`}>
 <div className="flex items-start gap-3">
 <div className={`p-2 rounded-xl ${isExpired ? 'bg-danger-subtle' : isUrgent ? 'bg-warning-subtle' : isSoon ? 'bg-accent-subtle' : 'bg-success-subtle'}`}>
 <FileCheck size={20} className={numColor} />
 </div>
 <div className="flex-1 min-w-0">
 <h3 className={`text-sm font-bold ${textColor}`}>{t('profile.permit.tracker')}</h3>
 <p className="text-xs text-subtle mt-0.5">
 {permitLabel} — {t('profile.permit.expires')} {expiry.toLocaleDateString(locale === 'it' ? 'it-IT' : locale === 'de' ? 'de-DE' : locale === 'fr' ? 'fr-FR' : 'en-GB', { day: 'numeric', month: 'long', year: 'numeric' })}
 </p>
 <div className="flex items-baseline gap-1 mt-2">
 {isExpired ? (
 <span className={`text-2xl font-bold ${numColor}`}>{t('profile.permit.expired')}</span>
 ) : (
 <>
 <span className={`text-2xl font-bold tabular-nums ${numColor}`}>{diffDays}</span>
 <span className={`text-sm font-medium ${textColor}`}>{t('profile.permit.daysLeft')}</span>
 {diffMonths > 0 && <span className="text-sm text-muted ml-1">({diffMonths} {t('profile.permit.months')})</span>}
 </>
 )}
 </div>
 {/* Contextual tips */}
 <p className={`text-xs mt-2 ${textColor}`}>
 {isExpired ? t('profile.permit.tipExpired')
 : isUrgent ? t('profile.permit.tipUrgent')
 : isSoon ? t('profile.permit.tipSoon')
 : t('profile.permit.tipOk')}
 </p>
 </div>
 </div>
 </div>
 );
 })()}

 {/* ─── My applications to sponsored ads ─────────────────── */}
 {myApplications.length > 0 && (
 <section className="border-b border-edge bg-surface-alt/45 p-4 sm:p-6">
 <h3 className="text-sm font-bold text-strong flex items-center gap-2">
 <Briefcase size={16} className="text-accent" />
 {t('profile.applications.title')}
 </h3>
 <p className="text-xs text-subtle mt-0.5">{t('profile.applications.subtitle')}</p>
 <ul className="mt-3 space-y-2">
 {myApplications.map((app) => {
 const dateLabel = app.appliedAtMs
 ? new Date(app.appliedAtMs).toLocaleDateString(
 locale === 'it' ? 'it-IT' : locale === 'de' ? 'de-DE' : locale === 'fr' ? 'fr-FR' : 'en-GB',
 { day: 'numeric', month: 'long', year: 'numeric' },
 )
 : '';
 const title = app.jobTitle || t('profile.applications.untitled');
 const inner = (
 <>
 <span className="flex-1 min-w-0">
 <span className="block text-sm font-medium text-strong truncate">{title}</span>
 {dateLabel && (
 <span className="block text-xs text-muted">{t('profile.applications.appliedOn')} {dateLabel}</span>
 )}
 </span>
 {app.jobSlug && <ExternalLink size={14} className="text-link flex-shrink-0 mt-0.5" />}
 </>
 );
 return (
 <li key={app.id}>
 {app.jobSlug ? (
 <a
 href={buildPath({ activeTab: 'job-board', jobSlug: app.jobSlug }, locale)}
 className="flex items-start gap-2 p-3 rounded-xl border border-edge bg-surface hover:border-info-border transition-[border-color]"
 >
 {inner}
 </a>
 ) : (
 <div className="flex items-start gap-2 p-3 rounded-xl border border-edge bg-surface">
 {inner}
 </div>
 )}
 </li>
 );
 })}
 </ul>
 </section>
 )}

 {/* ─── Saved jobs (#4466/#4467 account-gating follow-up) ────── */}
 {savedJobs.length > 0 && (
 <section className="border-b border-edge bg-surface-alt/45 p-4 sm:p-6">
 <h3 className="text-sm font-bold text-strong flex items-center gap-2">
 <Bookmark size={16} className="text-accent" />
 {t('profile.savedJobs.title')}
 </h3>
 <p className="text-xs text-subtle mt-0.5">{t('profile.savedJobs.subtitle')}</p>
 <ul className="mt-3 space-y-2">
 {savedJobs.map((job) => {
 const dateLabel = new Date(job.savedAt).toLocaleDateString(
 locale === 'it' ? 'it-IT' : locale === 'de' ? 'de-DE' : locale === 'fr' ? 'fr-FR' : 'en-GB',
 { day: 'numeric', month: 'long', year: 'numeric' },
 );
 const isExpired = activeSavedJobIds !== null && !activeSavedJobIds.has(job.id);
 const inner = (
 <>
 <span className="flex-1 min-w-0">
 <span className="block text-sm font-medium text-strong truncate">{job.title}</span>
 <span className="block text-xs text-muted truncate">
 {job.company}{job.canton ? ` · ${job.canton}` : ''}
 </span>
 <span className="block text-xs text-muted">{t('profile.savedJobs.savedOn')} {dateLabel}</span>
 </span>
 {isExpired ? (
 <span className="mt-0.5 flex-shrink-0 rounded-md border border-edge bg-surface px-1.5 py-0.5 text-xs font-medium text-subtle">
 {t('profile.savedJobs.expired')}
 </span>
 ) : (
 job.slug && <ExternalLink size={14} className="text-link flex-shrink-0 mt-0.5" />
 )}
 </>
 );
 return (
 <li key={job.id}>
 {job.slug && !isExpired ? (
 <a
 href={buildPath({ activeTab: 'job-board', jobSlug: job.slug }, locale)}
 className="flex items-start gap-2 p-3 rounded-xl border border-edge bg-surface hover:border-info-border transition-[border-color]"
 >
 {inner}
 </a>
 ) : (
 <div className="flex items-start gap-2 p-3 rounded-xl border border-edge bg-surface opacity-70">
 {inner}
 </div>
 )}
 </li>
 );
 })}
 </ul>
 </section>
 )}

 {conciergeService && (
 <a
   href={`${getApplicationConciergePath(locale)}?application_concierge_service_id=${encodeURIComponent(conciergeService.serviceId)}`}
   className="m-4 block rounded-xl border border-accent-border bg-accent-subtle/60 p-4 transition-[border-color,transform] hover:-translate-y-0.5 hover:border-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent sm:m-6"
 >
   <div className="flex items-start gap-3">
     <div className="rounded-xl bg-accent p-2 text-on-accent"><Sparkles size={18} aria-hidden="true" /></div>
     <div className="min-w-0 flex-1">
       <div className="flex flex-wrap items-center justify-between gap-2">
         <h3 className="text-sm font-bold text-heading">{t('profile.concierge.title')}</h3>
         <ExternalLink size={15} className="shrink-0 text-accent" aria-hidden="true" />
       </div>
       <p className="mt-1 text-xs leading-5 text-body">{t('profile.concierge.subtitle')}</p>
       <p className="mt-2 text-xs font-semibold text-accent">{t('profile.concierge.open')}{conciergeService.expiresAt ? ` · ${t('profile.concierge.expires')} ${new Date(conciergeService.expiresAt).toLocaleDateString(locale)}` : ''}</p>
     </div>
   </div>
 </a>
 )}

 {user && (
 <div className="border-b border-edge px-4 sm:px-6">
   <a
     href={`${buildPath({ activeTab: 'profile' }, locale)}?profile_view=applications`}
     onClick={(event) => {
       // profile_view is query state, not part of the SPA route model. Reload
       // this same route so App reads the new view on mount.
       event.preventDefault();
       window.location.assign(event.currentTarget.href);
     }}
     className="flex min-h-16 items-center justify-between gap-4 py-3 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2"
   >
     <span className="flex min-w-0 items-center gap-3">
       <FileCheck size={18} className="shrink-0 text-accent" aria-hidden="true" />
       <span className="min-w-0">
         <span className="block text-sm font-semibold text-strong">{t('profile.paidApplications.linkTitle')}</span>
         <span className="mt-0.5 block text-sm leading-5 text-subtle">{t('profile.paidApplications.linkSubtitle')}</span>
       </span>
     </span>
     <ChevronRight size={18} className="shrink-0 text-accent" aria-hidden="true" />
   </a>
 </div>
 )}

 {user && cvProfileLoadedFor === user.uid && (
   selectedProposal && cvProfile?.userId === user.uid && !cvProfile.declinedApplicationProposals?.[selectedProposal.proposalId]
     ? <CandidateApplicationProposal key={selectedProposal.proposalId} proposal={selectedProposal} user={user} />
     : requestedProposalId && <p id={CANDIDATE_PROPOSAL_ANCHOR} className="p-4 text-sm text-body">
         {t('profile.cv.proposal.unavailable')}
       </p>
 )}

 {user && (
 <section className="space-y-3 border-b border-edge p-4 sm:p-6" aria-labelledby="profile-application-import-title">
   <h3 id="profile-application-import-title" className="text-sm font-bold text-heading">{t('profile.cv.import.title')}</h3>
   {!cvProfile?.profileDeletionPending && !cvProfile?.applicationImportAuthorization && (
     <>
       <p className="text-sm text-subtle">{t('profile.cv.import.description')}</p>
       <button type="button" disabled={profileImportBusy} onClick={() => void runProfileImportAction('authorize')}
         className="min-h-[44px] rounded-md border border-edge px-3 text-sm font-semibold text-body">
         {t('profile.cv.import.authorize')}
       </button>
     </>
   )}
   {cvProfile?.savedCv && (
     <>
       <p className="text-sm text-body">{cvProfile.savedCv.fileName} · {t(cvProfile.savedCv.sourceType === 'candidate_profile' ? 'profile.cv.import.profileOrigin' : 'profile.cv.import.origin')}</p>
       <div className="flex flex-wrap gap-2">
         <button type="button" disabled={profileImportBusy || cvProfile.savedCv.deleting}
           onClick={() => void runProfileImportAction('download')} className="min-h-[44px] rounded-md border border-edge px-3 text-sm">
           {t('profile.cv.import.download')}
         </button>
         <button type="button" disabled={profileImportBusy}
           onClick={() => void runProfileImportAction('delete')} className="min-h-[44px] rounded-md border border-edge px-3 text-sm">
           {t('profile.cv.import.delete')}
         </button>
       </div>
     </>
   )}
   {!cvProfile?.cvDocument && <label className="block space-y-1 text-sm text-body">
     <span>{t(cvProfile?.savedCv ? 'profile.cv.import.replaceFile' : 'profile.cv.import.addFile')}</span>
     <input type="file" disabled={profileImportBusy || cvProfile?.profileDeletionPending}
       className="block min-h-[44px] max-w-full rounded-md border border-edge p-2"
       onChange={event => {
         const file = event.currentTarget.files?.[0];
         event.currentTarget.value = '';
         if (file) void runProfileImportAction('replace', file);
       }} />
     <span className="block text-xs text-subtle">{t('upload.anyFormat', { mb: MAX_UPLOAD_BYTES / (1024 * 1024) })}</span>
   </label>}
   <UploadProblemNotice failed={profileFileProblem} onRetry={file => void runProfileImportAction('replace', file)} disabled={profileImportBusy} />
   {Object.entries(confirmedAnswers).map(([key, record]) => (
     <div key={key} className="text-sm text-body">
       <p className="font-semibold">{record.question.question}</p>
       <p>{Array.isArray(record.answer) ? record.answer.join(', ') : typeof record.answer === 'boolean'
         ? t(record.answer ? 'profile.cv.import.yes' : 'profile.cv.import.no') : record.answer}</p>
       <p className="text-xs text-subtle">{t(record.provenance.confirmedInProfile ? 'profile.cv.import.profileOrigin' : 'profile.cv.import.origin')} · {new Date(record.provenance.confirmedAt).toLocaleDateString(locale)}
         {record.updateStatus === 'reconfirmation_required' && <> · {t('profile.cv.import.reconfirm')}</>}
       </p>
       {editingAnswer?.key === key ? (
         <form className="flex flex-wrap items-center gap-2" onSubmit={event => {
           event.preventDefault();
           void runAnswerAction(key, 'edit');
         }}>
           <label className="min-w-0 grow">
             <span className="sr-only">{record.question.question}</span>
             {typeof record.answer === 'boolean' || record.question.type === 'choice' && record.question.options?.length
               ? <select className="min-h-[44px] w-full rounded-md border border-edge bg-surface px-2" value={editingAnswer.value}
                   onChange={event => setEditingAnswer({ key, value: event.target.value })}>
                   {typeof record.answer === 'boolean' ? <>
                     <option value="true">{t('profile.cv.import.yes')}</option>
                     <option value="false">{t('profile.cv.import.no')}</option>
                   </> : record.question.options?.map(option => <option key={option} value={option}>{option}</option>)}
                 </select>
               : <input className="min-h-[44px] w-full rounded-md border border-edge bg-surface px-2"
                   type={record.question.type === 'date' ? 'date' : 'text'} value={editingAnswer.value} required
                   aria-invalid={Boolean(answerProblem) || undefined}
                   onChange={event => setEditingAnswer({ key, value: event.target.value })} />}
             {typeof record.answer === 'string' && record.question.type !== 'choice' && <TextLimitHint length={editingAnswer.value.trim().length} max={answerMaxLength(record.question)} />}
             {answerProblem && <span role="alert" className="mt-1 block text-sm text-danger">{answerProblem}</span>}
           </label>
           <button type="submit" disabled={profileImportBusy} className="min-h-[44px] px-2">{t('profile.cv.import.answerConfirm')}</button>
           <button type="button" disabled={profileImportBusy} className="min-h-[44px] px-2"
             onClick={() => setEditingAnswer(null)}>{t('profile.cv.import.answerCancel')}</button>
         </form>
       ) : (
         <div className="flex flex-wrap gap-2">
           <button type="button" disabled={profileImportBusy} className="min-h-[44px] px-2"
             onClick={() => setEditingAnswer({ key, value: Array.isArray(record.answer) ? record.answer.join(', ') : String(record.answer) })}>
             {t('profile.cv.import.answerEdit')}
           </button>
           <button type="button" disabled={profileImportBusy} className="min-h-[44px] px-2"
             onClick={() => void runAnswerAction(key, 'confirm')}>{t('profile.cv.import.answerConfirm')}</button>
           <button type="button" disabled={profileImportBusy} className="min-h-[44px] px-2"
             onClick={() => void runAnswerAction(key, 'delete')}>{t('profile.cv.import.answerDelete')}</button>
         </div>
       )}

     </div>
   ))}
   {cvProfile?.applicationImportAuthorization && (
     <button type="button" disabled={profileImportBusy}
       onClick={() => void runProfileImportAction(cvProfile.proposalEmail?.enabled ? 'disableEmail' : 'enableEmail')}
       className="min-h-[44px] rounded-md border border-edge px-3 text-sm font-semibold text-body">
       {t(cvProfile.proposalEmail?.enabled ? 'profile.cv.proposal.emailDisable' : 'profile.cv.proposal.emailEnable')}
     </button>
   )}
   {cvProfile && (!cvProfile.profileDeletedAt || cvProfile.profileDeletionPending) && (
     <button type="button" disabled={profileImportBusy}
       onClick={() => void runProfileImportAction('deleteProfile')}
       className="min-h-[44px] rounded-md border border-edge px-3 text-sm font-semibold text-body">
       {t('profile.cv.import.deleteProfile')}
     </button>
   )}
   {profileImportError && <p role="alert" className="text-sm text-body">{t('profile.cv.import.error')}</p>}
 </section>
 )}

 {cvProfile?.cvDocument && user?.uid === cvProfile.userId && (
   <UserProfileCvSection userId={cvProfile.userId} profile={cvProfile} onProfileChange={updateCvProfile} fileOnly>
     {cvProfile.profile && <CandidateCvDataEditor record={cvProfile} onChange={async () => {
       const updated = await loadUserCvProfile(cvProfile.userId);
       if (updated) updateCvProfile(updated);
     }} />}
   </UserProfileCvSection>
 )}

 {/* Profile data form */}
 <div id="profile-personal-info" className="scroll-mt-24 border-b border-edge p-4 space-y-5 sm:p-6">
 <div className="flex items-center justify-between">
 <h2 className="text-lg font-bold font-display text-strong flex items-center gap-2">
 <Edit3 size={18} className="text-accent" />
 {t('profile.personalInfo')}
 </h2>
 {saveStatus === 'saved' && (
 <span className="flex items-center gap-1 text-sm text-success font-medium">
 <CheckCircle2 size={13} />
 {t('profile.saved')}
 </span>
 )}
 {saveStatus === 'saving' && (
 <span className="flex items-center gap-1 text-xs text-muted font-medium">
 <Loader2 size={13} className="animate-spin" />
 {t('profile.saving')}
 </span>
 )}
 </div>

 {saveStatus === 'failed' && (
 <div role="alert" className="flex flex-wrap items-center gap-3 rounded-xl border border-danger-border bg-danger-subtle/40 p-3 text-sm text-body">
 <span>{t('profile.saveFailed')}</span>
 <button type="button" onClick={() => autoSave(profile)}
 className="inline-flex min-h-[44px] items-center rounded-lg border border-edge bg-surface px-4 font-semibold text-body hover:border-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent">
 {t('upload.retry')}
 </button>
 </div>
 )}

 {/* Validation errors */}
 {validationErrors.length > 0 && (
 <div className="p-3 bg-danger-subtle border border-danger-border rounded-xl space-y-1">
 {validationErrors.map((err, i) => (
 <div key={i} className="flex items-center gap-2 text-xs text-danger">
 <AlertCircle size={13} className="flex-shrink-0" />
 {err}
 </div>
 ))}
 </div>
 )}

 <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
 {/* Frontaliere Type */}
 <div>
 <label htmlFor="frontaliereType" className="flex items-center gap-1.5 text-xs font-bold text-subtle uppercase mb-1.5">
 <MapPin size={13} />
 {t('profile.frontaliereType')}
 </label>
 <select
 id="frontaliereType"
 value={profile.frontaliereType}
 onChange={(e) => updateField('frontaliereType', e.target.value)}
 className="w-full px-4 py-2.5 bg-surface-alt border border-edge rounded-xl text-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
 >
 <option value="">{t('profile.selectOption')}</option>
 <option value="permit-g">{t('profile.permitG')}</option>
 <option value="permit-b">{t('profile.permitB')}</option>
 <option value="considering">{t('profile.considering')}</option>
 </select>
 </div>

 {/* Permit expiry date — shown only for G or B */}
 {(profile.frontaliereType === 'permit-g' || profile.frontaliereType === 'permit-b') && (
 <div>
 <label htmlFor="permitExpiry" className="flex items-center gap-1.5 text-xs font-bold text-subtle uppercase mb-1.5">
 <Clock size={13} />
 {t('profile.permitExpiry')}
 </label>
 <input
 id="permitExpiry"
 type="date"
 value={profile.permitExpiry}
 onChange={(e) => updateField('permitExpiry', e.target.value)}
 min={new Date().toISOString().split('T')[0]}
 className="w-full px-4 py-2.5 bg-surface-alt border border-edge rounded-xl text-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
 />
 <p className="text-xs text-muted mt-1">{t('profile.permitExpiryHint')}</p>
 </div>
 )}

 {/* Age */}
 <div>
 <label htmlFor="age" className="flex items-center gap-1.5 text-xs font-bold text-subtle uppercase mb-1.5">
 <Calendar size={13} />
 {t('profile.age')}
 </label>
 <select
 id="age"
 value={profile.age}
 onChange={(e) => updateField('age', e.target.value)}
 className="w-full px-4 py-2.5 bg-surface-alt border border-edge rounded-xl text-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
 >
 <option value="">{t('profile.selectOption')}</option>
 <option value="18-25">18-25</option>
 <option value="26-35">26-35</option>
 <option value="36-45">36-45</option>
 <option value="46-55">46-55</option>
 <option value="56-65">56-65</option>
 <option value="65+">65+</option>
 </select>
 </div>

 {/* Gender */}
 <div>
 <label htmlFor="gender" className="flex items-center gap-1.5 text-xs font-bold text-subtle uppercase mb-1.5">
 <User size={13} />
 {t('profile.gender')}
 </label>
 <select
 id="gender"
 value={profile.gender}
 onChange={(e) => updateField('gender', e.target.value)}
 className="w-full px-4 py-2.5 bg-surface-alt border border-edge rounded-xl text-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
 >
 <option value="">{t('profile.selectOption')}</option>
 <option value="male">{t('profile.genderMale')}</option>
 <option value="female">{t('profile.genderFemale')}</option>
 <option value="other">{t('profile.genderOther')}</option>
 </select>
 </div>

 {/* Family Situation */}
 <div>
 <label htmlFor="familySituation" className="flex items-center gap-1.5 text-xs font-bold text-subtle uppercase mb-1.5">
 <Heart size={13} />
 {t('profile.familySituation')}
 </label>
 <select
 id="familySituation"
 value={profile.familySituation}
 onChange={(e) => updateField('familySituation', e.target.value)}
 className="w-full px-4 py-2.5 bg-surface-alt border border-edge rounded-xl text-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
 >
 <option value="">{t('profile.selectOption')}</option>
 <option value="single">{t('profile.single')}</option>
 <option value="married">{t('profile.married')}</option>
 <option value="divorced">{t('profile.divorced')}</option>
 <option value="cohabiting">{t('profile.cohabiting')}</option>
 </select>
 </div>

 {/* Preferred language */}
 <div>
 <label htmlFor="preferredLanguage" className="flex items-center gap-1.5 text-xs font-bold text-subtle uppercase mb-1.5">
 <Globe size={13} />
 {t('profile.preferredLanguage')}
 </label>
 <select
 id="preferredLanguage"
 value={profile.preferredLanguage || getLocale()}
 onChange={(e) => {
 const locale = e.target.value as Locale;
 updateField('preferredLanguage', locale);
 setGlobalLocale(locale);
 }}
 className="w-full px-4 py-2.5 bg-surface-alt border border-edge rounded-xl text-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
 >
 {(Object.entries(LOCALE_LABELS) as [Locale, typeof LOCALE_LABELS[Locale]][]).map(([locale, label]) => (
 <option key={locale} value={locale}>{label.flag} {label.nativeName}</option>
 ))}
 </select>
 </div>

 {/* Municipality (autocomplete) */}
 <div className="sm:col-span-2">
 <ResidenceLocationInput
  value={profile.residenceLocation || profile.municipality}
  countryCode={profile.residenceCountry ?? ''}
  onChange={(value, country) => updateResidenceLocation(value, country || '')}
  label={t('profile.applicationResidence')}
  error={residenceTooLong(profile) ? t('profile.residenceNotSaved') : undefined}
 />
 </div>

 {/* Municipality used by the existing frontier tax and border simulators */}
 <div className="sm:col-span-2">
 <label htmlFor="municipality" className="flex items-center gap-1.5 text-xs font-bold text-subtle uppercase mb-1.5">
 <MapPin size={13} />
 {t('profile.municipality')}
 </label>
 <Autocomplete
 id="municipality"
 value={profile.municipality}
 onChange={(v) => updateField('municipality', v)}
 suggestions={municipalityNames}
 placeholder={t('profile.municipalityPlaceholder')}
 autoComplete="address-level2"
 className="w-full px-4 py-2.5 bg-surface-alt border border-edge rounded-xl text-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
 />
 {/* Municipality info badges */}
 {selectedMuni && (
 <div className="flex flex-wrap gap-2 mt-2">
 <span className="px-2 py-0.5 bg-accent-subtle text-accent text-xs font-bold rounded-md">
 {t('profile.muniDistance')}: {selectedMuni.distanceKm} km
 </span>
 <span className="px-2 py-0.5 bg-warning-subtle text-warning text-xs font-bold rounded-md">
 {t('profile.muniIrpef')}: <IrpefAddizionaleValue municipality={selectedMuni} />
 </span>
 <span className="px-2 py-0.5 bg-success-subtle text-success text-xs font-bold rounded-md">
 {t('profile.muniFascia')}: {selectedMuni.fascia}
 </span>
 <span className="px-2 py-0.5 bg-accent-subtle text-accent text-xs font-bold rounded-md">
 {t('profile.muniRent')}: <AvgRentValue municipality={selectedMuni} suffix="/m" />
 </span>
 </div>
 )}
 </div>
 </div>

 {/* ─── Family Members Section ─────────────────────────── */}
 <div className="border-t border-edge pt-4">
 <button
 onClick={() => setShowFamily(!showFamily)}
 className="flex items-center justify-between w-full text-left"
 >
 <h3 className="text-sm font-bold text-strong flex items-center gap-2">
 <Users size={16} className="text-accent" />
 {t('profile.family.title')}
 {(profile.familyMembersList?.length || 0) > 0 && (
 <span className="text-xs font-bold px-1.5 py-0.5 bg-accent-subtle text-accent rounded-md">
 {profile.familyMembersList!.length}
 </span>
 )}
 </h3>
 <span className="text-muted text-lg font-medium" aria-hidden>
 {showFamily ? '−' : '+'}
 </span>
 </button>

 {showFamily && (
 <div className="mt-3 space-y-3 animate-fade-in">
 {/* Legacy selects for children/members */}
 <div className="grid grid-cols-2 gap-3">
 <div>
 <label htmlFor="children" className="flex items-center gap-1.5 text-xs font-bold text-subtle uppercase mb-1.5">
 <Baby size={13} />
 {t('profile.children')}
 </label>
 <select
 id="children"
 value={profile.children}
 onChange={(e) => updateField('children', e.target.value)}
 className="w-full px-4 py-2.5 bg-surface-alt border border-edge rounded-xl text-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
 >
 <option value="">{t('profile.selectOption')}</option>
 <option value="0">0</option>
 <option value="1">1</option>
 <option value="2">2</option>
 <option value="3">3</option>
 <option value="4+">4+</option>
 </select>
 </div>
 <div>
 <label htmlFor="familyMembers" className="flex items-center gap-1.5 text-xs font-bold text-subtle uppercase mb-1.5">
 <Users size={13} />
 {t('profile.familyMembers')}
 </label>
 <select
 id="familyMembers"
 value={profile.familyMembers}
 onChange={(e) => updateField('familyMembers', e.target.value)}
 className="w-full px-4 py-2.5 bg-surface-alt border border-edge rounded-xl text-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
 >
 <option value="">{t('profile.selectOption')}</option>
 <option value="1">1 ({t('profile.justMe')})</option>
 <option value="2">2</option>
 <option value="3">3</option>
 <option value="4">4</option>
 <option value="5">5</option>
 <option value="6+">6+</option>
 </select>
 </div>
 </div>

 {/* Detailed family members list */}
 <div className="space-y-2">
 <p className="text-xs text-muted font-medium">{t('profile.family.detailLabel')}</p>
 {(profile.familyMembersList || []).map(member => (
 <FamilyMemberRow
 key={member.id}
 member={member}
 onUpdate={updateFamilyMember}
 onRemove={() => removeFamilyMember(member.id)}
 disabled={saveStatus === 'saving'}
 t={t}
 />
 ))}
 <button
 onClick={addFamilyMember}
 className="flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-accent hover:bg-accent-subtle rounded-xl transition-colors w-full justify-center border border-dashed border-accent-border"
 >
 <Plus size={14} />
 {t('profile.family.addMember')}
 </button>
 </div>
 </div>
 )}
 </div>

 {/* ─── Work Info Section ─────────────────────────── */}
 <div className="border-t border-edge pt-5">
 <h2 className="text-lg font-bold font-display text-strong flex items-center gap-2 mb-4">
 <Briefcase size={18} className="text-success" />
 {t('profile.workInfo')}
 </h2>
 <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
 {/* Gross Salary CHF */}
 <div>
 <label htmlFor="grossSalary" className="flex items-center gap-1.5 text-xs font-bold text-subtle uppercase mb-1.5">
 <Banknote size={13} />
 {t('profile.grossSalary')}
 </label>
 <input
 id="grossSalary"
 type="number"
 inputMode="numeric"
 min="0"
 step="1000"
 value={profile.grossSalary}
 onChange={(e) => updateField('grossSalary', e.target.value)}
 placeholder="e.g. 85000"
 className="w-full px-4 py-2.5 bg-surface-alt border border-edge rounded-xl text-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
 />
 </div>

 {/* Work Position (autocomplete) */}
 <div>
 <label htmlFor="workPosition" className="flex items-center gap-1.5 text-xs font-bold text-subtle uppercase mb-1.5">
 <Briefcase size={13} />
 {t('profile.workPosition')}
 </label>
 <Autocomplete
 id="workPosition"
 value={profile.workPosition}
 onChange={(v) => updateField('workPosition', v)}
 suggestions={COMMON_POSITIONS}
 placeholder={t('profile.workPositionPlaceholder')}
 autoComplete="organization-title"
 className="w-full px-4 py-2.5 bg-surface-alt border border-edge rounded-xl text-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
 />
 </div>

 {/* Workplace (autocomplete) */}
 <div>
 <label htmlFor="workplace" className="flex items-center gap-1.5 text-xs font-bold text-subtle uppercase mb-1.5">
 <Building2 size={13} />
 {t('profile.workplace')}
 </label>
 <Autocomplete
 id="workplace"
 value={profile.workplace}
 onChange={(v) => updateField('workplace', v)}
 suggestions={COMMON_WORKPLACES}
 placeholder={t('profile.workplacePlaceholder')}
 autoComplete="address-level2"
 className="w-full px-4 py-2.5 bg-surface-alt border border-edge rounded-xl text-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
 />
 </div>

 {/* Preferred border crossing (dogana) */}
 <div>
 <label htmlFor="preferredDogana" className="flex items-center gap-1.5 text-xs font-bold text-subtle uppercase mb-1.5">
 <Navigation size={13} />
 {t('profile.preferredDogana')}
 </label>
 <select
 id="preferredDogana"
 value={profile.preferredDogana}
 onChange={(e) => updateField('preferredDogana', e.target.value)}
 className="w-full px-4 py-2.5 bg-surface-alt border border-edge rounded-xl text-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
 >
 <option value="">{t('profile.selectDogana')}</option>
 {borderCrossings.map(bc => (
 <option key={bc.name} value={bc.name}>{bc.name} ({bc.foreignSide})</option>
 ))}
 </select>
 {/* Dogana traffic info badge */}
 {profile.preferredDogana && (() => {
 const bc = borderCrossings.find(b => b.name === profile.preferredDogana);
 if (!bc) return null;
 const levelColors: Record<string, string> = {
 high: 'bg-danger-subtle text-danger',
 medium: 'bg-warning-subtle text-warning',
 low: 'bg-success-subtle text-success',
 closed: 'bg-surface-raised text-subtle',
 };
 // Crossings without traffic-history data yet (e.g. future non-Ticino
 // borders) fall back to the neutral "closed" tone/n.d. label rather
 // than crashing on an undefined lookup key.
 const trafficKey = bc.trafficLevel ?? 'closed';
 // Live wait (issue #4892 sibling fix): merged from borderWaitSnapshot
 // fetched once at mount above; null when not yet loaded/absent for this
 // crossing, in which case the badge below simply doesn't render.
 const liveMinutes = effectiveWaitMinutes(borderWaitSnapshot?.perCrossing?.[slugifyCrossingName(bc.name)]);
 return (
 <div className="flex flex-wrap gap-2 mt-2">
 <span className={`px-2 py-0.5 text-xs font-bold rounded-md ${levelColors[trafficKey]}`}>
 {bc.trafficLevel === 'high' ? '🔴' : bc.trafficLevel === 'medium' ? '🟡' : bc.trafficLevel === 'low' ? '🟢' : '⚪'} {t('profile.doganaTraffic')}: {bc.trafficLevel ?? 'n.d.'}
 </span>
 {liveMinutes !== null && (
 <span className="px-2 py-0.5 bg-success-subtle text-success text-xs font-bold rounded-md">
 ⏱ {t('guide.municipalities.detail.currentWait')}: {fmtMinutes(liveMinutes)}
 </span>
 )}
 <span className="px-2 py-0.5 bg-accent-subtle text-accent text-xs font-bold rounded-md">
 🌅 {t('profile.doganaMorning')}: {bc.avgWaitMorning ?? 'n.d.'}
 </span>
 <span className="px-2 py-0.5 bg-warning-subtle text-warning text-xs font-bold rounded-md">
 🌆 {t('profile.doganaEvening')}: {bc.avgWaitEvening ?? 'n.d.'}
 </span>
 <span className="px-2 py-0.5 bg-accent-subtle text-accent text-xs font-bold rounded-md">
 ⏰ {t('profile.doganaPeak')}: {bc.peak ?? 'n.d.'}
 </span>
 </div>
 );
 })()}
 </div>
 </div>
 </div>


 </div>
 </div>

 {/* Contextual CTA card */}
 {completeness < 100 && (
 <div className="border-b border-edge bg-warning-subtle/35 p-4 sm:p-6">
 <div className="flex items-start gap-3">
 <Award size={20} className="text-warning flex-shrink-0 mt-0.5" />
 <div>
 <p className="text-sm font-bold text-warning">{t('profile.cta.completeProfile')}</p>
 <p className="text-sm text-warning mt-1">{t('profile.cta.completeDesc')}</p>
 </div>
 </div>
 </div>
 )}

 {/* ─── Email & Notifications Section ─── */}
 {user && (() => {
 const profileEmail = getAuthEmail(user);
 if (!profileEmail) return null;
 return (
 <section className="border-b border-edge p-4 sm:p-6" aria-labelledby="profile-email-title">
 <div className="space-y-4">
 <div className="flex items-center gap-2 text-lg font-bold text-strong">
 <Mail size={18} className="text-muted" />
 <h2 id="profile-email-title">{t('profile.emailSection')}</h2>
 </div>

 <SubscriptionPreferencesController
 mode="auth"
 email={profileEmail}
 userId={user.uid}
 emailVerified={user.emailVerified === true}
 locale={getLocale()}
 />
 </div>
 </section>
 );
 })()}

 {/* ─── Privacy & Data Management Section ─── */}
 <section className="p-4 sm:p-6" aria-labelledby="profile-privacy-title">
 <div className="space-y-4">
 <button
 type="button"
 onClick={() => setPrivacyOpen(o => !o)}
 aria-expanded={privacyOpen}
 aria-controls="profile-privacy-content"
 className="flex w-full items-center gap-2 rounded-md text-left text-lg font-bold text-strong focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
 >
 <Shield size={18} className="text-muted" />
 <span id="profile-privacy-title">{t('profile.privacySection')}</span>
 <span className="ml-auto text-muted" aria-hidden="true">{privacyOpen ? '−' : '+'}</span>
 </button>

 <div
 id="profile-privacy-content"
 className={`grid ${privacyOpen ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0'} ${prefersReducedMotion ? '' : 'transition-[grid-template-rows,opacity] duration-300 ease-[cubic-bezier(.2,.8,.2,1)]'}`}
 >
 <div className="overflow-hidden space-y-3 mt-3">
 {/* Privacy note */}
 <div className="flex items-center gap-3 px-4 py-3 bg-surface-alt rounded-xl border border-edge text-xs text-muted">
 <Shield size={14} className="flex-shrink-0" />
 <p>{t('profile.dataPrivacy')}</p>
 </div>

 {/* GDPR Data Export */}
 <div className="flex items-center justify-between px-4 py-3 bg-accent-subtle rounded-xl border border-accent-border">
 <div className="flex items-center gap-2 text-sm text-accent font-medium">
 <Shield size={14} className="flex-shrink-0" />
 <span>{t('profile.gdprExportDesc')}</span>
 </div>
 <button
 onClick={handleExportData}
 className="min-h-10 flex-shrink-0 rounded-xl bg-accent px-3 py-1.5 text-xs font-bold uppercase text-on-accent transition-colors hover:bg-accent-hover"
 >
 {t('profile.gdprExport')}
 </button>
 </div>

 {/* Account Deletion */}
 {user && (
 <div className="px-4 py-3 bg-danger-subtle rounded-xl border border-danger-border">
 {!showDeleteConfirm ? (
 <button
 onClick={() => setShowDeleteConfirm(true)}
 className="flex items-center gap-2 text-sm text-danger font-medium hover:text-danger transition-colors"
 aria-label={t('profile.deleteAccount')}
 >
 <Trash2 size={14} className="flex-shrink-0" />
 {t('profile.deleteAccount')}
 </button>
 ) : (
 <div className="space-y-3">
 <div className="flex items-start gap-2">
 <AlertCircle size={16} className="text-danger flex-shrink-0 mt-0.5" />
 <p className="text-xs text-danger font-medium">
 {t('profile.deleteAccountConfirm')}
 </p>
 </div>
 <div className="flex gap-2">
 <button
 onClick={handleDeleteAccount}
 disabled={deleting}
 className="flex items-center gap-1.5 px-3 py-1.5 bg-danger-strong hover:bg-danger-strong-hover disabled:bg-danger text-on-accent text-xs font-bold uppercase rounded-lg transition-colors"
 >
 {deleting ? <Loader2 size={12} className="animate-spin" /> : <Trash2 size={12} />}
 {t('profile.deleteAccountConfirmBtn')}
 </button>
 <button
 onClick={() => setShowDeleteConfirm(false)}
 className="px-3 py-1.5 bg-surface-raised text-body text-xs font-bold uppercase rounded-lg transition-colors hover:bg-surface-raised"
 >
 {t('profile.deleteAccountCancel')}
 </button>
 </div>
 </div>
 )}
 </div>
 )}
 </div>
 </div>
 </div>
 </section>
 </div>
 </div>
 );
};

export default UserProfile;
