import { useEffect, useRef, useState } from 'react';

const VISIBILITY_RETURN_SETTLE_MS = 1_000;
type ReturnSource = 'pageshow' | 'visibility' | null;

interface UseLinkedInReturnRecoveryOptions {
 linkedInBusy: boolean;
 emailBusy: boolean;
 authLoading?: boolean;
 hasAccess: boolean;
 clearLinkedInBusy: () => void;
}

/** Unlock a LinkedIn button when a page restored from an external sign-in did not authenticate. */
export function useLinkedInReturnRecovery({
 linkedInBusy,
 emailBusy,
 authLoading = false,
 hasAccess,
 clearLinkedInBusy,
}: UseLinkedInReturnRecoveryOptions): boolean {
 const [returnedWithoutAccess, setReturnedWithoutAccess] = useState(false);
 const currentStateRef = useRef({ linkedInBusy, emailBusy, authLoading, hasAccess });
 currentStateRef.current = { linkedInBusy, emailBusy, authLoading, hasAccess };
 const pendingReturnRef = useRef(false);
 const handledReturnRef = useRef(false);
 const pendingSourceRef = useRef<ReturnSource>(null);
 const eligibleAtRef = useRef(0);
 const previousLinkedInBusyRef = useRef(linkedInBusy);
 const clearLinkedInBusyRef = useRef(clearLinkedInBusy);
 clearLinkedInBusyRef.current = clearLinkedInBusy;
 const attemptRecoveryRef = useRef<() => void>(() => undefined);

 useEffect(() => {
  let visibilityTimer: number | null = null;

  const attemptRecovery = () => {
   if (!pendingReturnRef.current || handledReturnRef.current) return;
   const state = currentStateRef.current;
   if (state.hasAccess) {
    pendingReturnRef.current = false;
    pendingSourceRef.current = null;
    handledReturnRef.current = true;
    setReturnedWithoutAccess(false);
    return;
   }
   if (!state.linkedInBusy) {
    pendingReturnRef.current = false;
    pendingSourceRef.current = null;
    return;
   }
   if (state.emailBusy || state.authLoading) return;
   if (pendingSourceRef.current === 'visibility' && document.visibilityState !== 'visible') return;
   if (Date.now() < eligibleAtRef.current) return;

   pendingReturnRef.current = false;
   pendingSourceRef.current = null;
   handledReturnRef.current = true;
   setReturnedWithoutAccess(true);
   clearLinkedInBusyRef.current();
  };
  attemptRecoveryRef.current = attemptRecovery;

  const onPageShow = (event: PageTransitionEvent) => {
   if (!event.persisted) return;
   pendingReturnRef.current = true;
   pendingSourceRef.current = 'pageshow';
   eligibleAtRef.current = Date.now();
   attemptRecovery();
  };

  const onVisibilityChange = () => {
   if (document.visibilityState !== 'visible') {
    if (visibilityTimer !== null) window.clearTimeout(visibilityTimer);
    visibilityTimer = null;
    if (pendingSourceRef.current === 'visibility') {
     pendingReturnRef.current = false;
     pendingSourceRef.current = null;
    }
    return;
   }

   if (visibilityTimer !== null) window.clearTimeout(visibilityTimer);
   pendingReturnRef.current = true;
   pendingSourceRef.current = 'visibility';
   eligibleAtRef.current = Date.now() + VISIBILITY_RETURN_SETTLE_MS;
   visibilityTimer = window.setTimeout(() => {
    visibilityTimer = null;
    attemptRecovery();
   }, VISIBILITY_RETURN_SETTLE_MS);
  };

  window.addEventListener('pageshow', onPageShow);
  document.addEventListener('visibilitychange', onVisibilityChange);
  return () => {
   window.removeEventListener('pageshow', onPageShow);
   document.removeEventListener('visibilitychange', onVisibilityChange);
   if (visibilityTimer !== null) window.clearTimeout(visibilityTimer);
  };
 }, []);

 useEffect(() => {
  const startedLinkedInAttempt = linkedInBusy && !previousLinkedInBusyRef.current;
  previousLinkedInBusyRef.current = linkedInBusy;
  if (startedLinkedInAttempt) {
   pendingReturnRef.current = false;
   pendingSourceRef.current = null;
   handledReturnRef.current = false;
   setReturnedWithoutAccess(false);
  }
  if (hasAccess) {
   pendingReturnRef.current = false;
   pendingSourceRef.current = null;
   handledReturnRef.current = true;
   setReturnedWithoutAccess(false);
  }
  attemptRecoveryRef.current();
 }, [authLoading, emailBusy, hasAccess, linkedInBusy]);

 return returnedWithoutAccess && !hasAccess;
}
