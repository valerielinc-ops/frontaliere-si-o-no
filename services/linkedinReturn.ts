import { deriveAnalyticsPageContext } from './analyticsPageContext';
import type { Locale } from './i18n';

export const LINKEDIN_CALLBACK_SESSION_KEY = '__fr_linkedin_callback_v1';

interface LinkedInCallbackEnvelope {
  code: string;
  state: string;
}

type LinkedInCallbackWindow = Window & {
  __FR_LINKEDIN_CALLBACK__?: unknown;
};

export interface LinkedInCallbackCopy {
  readonly inProgress: string;
  readonly failed: string;
  readonly retry: string;
  readonly returnToJob: string;
  readonly returnToPage: string;
  readonly jobSignInHint: string;
}

const LINKEDIN_CALLBACK_COPY: Record<Locale, LinkedInCallbackCopy> = {
  it: {
    inProgress: 'Accesso con LinkedIn in corso…',
    failed: 'Non siamo riusciti a completare l’accesso con LinkedIn.',
    retry: 'Riprova con LinkedIn',
    returnToJob: 'Torna all’annuncio',
    returnToPage: 'Torna alla pagina',
    jobSignInHint: 'Lì puoi entrare anche con Google o con la tua email.',
  },
  en: {
    inProgress: 'Signing in with LinkedIn…',
    failed: 'We could not complete your LinkedIn sign-in.',
    retry: 'Try LinkedIn again',
    returnToJob: 'Back to the job ad',
    returnToPage: 'Back to the page',
    jobSignInHint: 'You can also sign in there with Google or your email.',
  },
  de: {
    inProgress: 'LinkedIn-Anmeldung läuft…',
    failed: 'Wir konnten die Anmeldung mit LinkedIn nicht abschließen.',
    retry: 'Noch einmal mit LinkedIn anmelden',
    returnToJob: 'Zurück zur Stellenanzeige',
    returnToPage: 'Zurück zur Seite',
    jobSignInHint: 'Dort kannst du dich auch mit Google oder deiner E-Mail-Adresse anmelden.',
  },
  fr: {
    inProgress: 'Connexion avec LinkedIn en cours…',
    failed: 'Nous n’avons pas pu terminer la connexion avec LinkedIn.',
    retry: 'Réessayer avec LinkedIn',
    returnToJob: 'Retour à l’offre d’emploi',
    returnToPage: 'Retour à la page',
    jobSignInHint: 'Sur cette page, tu peux aussi te connecter avec Google ou ton adresse e-mail.',
  },
};

export function getLinkedInCallbackCopy(locale: Locale): LinkedInCallbackCopy {
  return LINKEDIN_CALLBACK_COPY[locale];
}

function isCallbackEnvelope(value: unknown): value is LinkedInCallbackEnvelope {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const envelope = value as Partial<LinkedInCallbackEnvelope>;
  return typeof envelope.code === 'string'
    && envelope.code.length > 0
    && typeof envelope.state === 'string';
}

/** Consume the bootstrap's one-use code, bound to the callback's exact state. */
export function consumeLinkedInCallbackCode(expectedState: string): string | null {
  if (typeof window === 'undefined') return null;

  let storedEnvelope: unknown;
  try {
    const raw = window.sessionStorage.getItem(LINKEDIN_CALLBACK_SESSION_KEY);
    window.sessionStorage.removeItem(LINKEDIN_CALLBACK_SESSION_KEY);
    if (raw) storedEnvelope = JSON.parse(raw) as unknown;
  } catch {
    // The synchronous bootstrap also keeps a same-document copy for browsers
    // that refuse sessionStorage access. The URL is already scrubbed there.
  }

  const callbackWindow = window as LinkedInCallbackWindow;
  const memoryEnvelope = callbackWindow.__FR_LINKEDIN_CALLBACK__;
  delete callbackWindow.__FR_LINKEDIN_CALLBACK__;

  for (const candidate of [storedEnvelope, memoryEnvelope]) {
    if (!isCallbackEnvelope(candidate) || candidate.state !== expectedState) continue;
    return candidate.code;
  }
  return null;
}

/** Use the router's page-family classifier to distinguish an ad from a list. */
export function isLinkedInReturnToJob(path: string): boolean {
  let pathname: string;
  try {
    pathname = new URL(path, 'https://frontaliereticino.ch').pathname;
  } catch {
    return false;
  }

  return deriveAnalyticsPageContext(pathname).pageTemplate === 'job_detail';
}

/** Return to the validated state destination when auth already restored. */
export function getLinkedInFailureReturnPath(
  returnPath: string | null,
  hasRestoredUser: boolean,
): string | null {
  return hasRestoredUser ? returnPath : null;
}
