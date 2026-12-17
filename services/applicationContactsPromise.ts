import { useEffect, useState } from 'react';
import { getPublicConfigValue } from './firebase';

/** Public Remote Config key: `on` shows the «chi contattare in azienda» line in the offers. Local default: off. */
export const APPLICATION_CONTACTS_PROMISE_RC_KEY = 'APPLICATION_CONTACTS_PROMISE';

/** Only the exact word `on` turns the line on; a missing, odd or failed value leaves the offer as it was. */
export function contactsPromiseIsOn(value: string | null | undefined): boolean {
  return String(value ?? '').trim().toLowerCase() === 'on';
}

/** Whether the offers show the one-line contacts note. Starts off and never blocks the render. */
export function useApplicationContactsPromise(): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    let active = true;
    getPublicConfigValue(APPLICATION_CONTACTS_PROMISE_RC_KEY)
      .then((value) => { if (active) setOn(contactsPromiseIsOn(value)); })
      .catch(() => { /* default stays off */ });
    return () => { active = false; };
  }, []);
  return on;
}
