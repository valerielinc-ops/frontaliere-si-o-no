import { useEffect, useState } from 'react';
import { ASSISTED_APPLICATION_PRICE_EUR_CENTS } from '@/functions/src/assistedApplicationConstants.js';

interface AssistedApplicationPriceDisclosure {
  referencePriceEurCents: number;
  sourceUrl: string;
  expiresAt: string;
}

// Populate only once the owner has documented the actual reference price and promotion deadline.
const approvedOffer: { readonly priceDisclosure: AssistedApplicationPriceDisclosure | null } = {
  priceDisclosure: null,
};

export function isTruthfulAssistedApplicationPriceDisclosure(
  disclosure: AssistedApplicationPriceDisclosure | null = approvedOffer.priceDisclosure,
): disclosure is AssistedApplicationPriceDisclosure {
  if (
    !disclosure
    || !Number.isSafeInteger(disclosure.referencePriceEurCents)
    || disclosure.referencePriceEurCents <= ASSISTED_APPLICATION_PRICE_EUR_CENTS
  ) return false;

  try {
    if (new URL(disclosure.sourceUrl).protocol !== 'https:') return false;
  } catch {
    return false;
  }

  // Require an explicit UTC instant and reject dates Date.parse silently normalizes.
  const { expiresAt } = disclosure;
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/.test(expiresAt)) return false;
  const expiry = Date.parse(expiresAt);
  const canonicalExpiry = expiresAt.includes('.') ? expiresAt : expiresAt.replace('Z', '.000Z');
  return expiry > Date.now() && new Date(expiry).toISOString() === canonicalExpiry;
}

export function useAssistedApplicationPriceDisclosure(): AssistedApplicationPriceDisclosure | null {
  const [expired, setExpired] = useState(false);
  const { priceDisclosure } = approvedOffer;
  const disclosure = !expired && isTruthfulAssistedApplicationPriceDisclosure(priceDisclosure) ? priceDisclosure : null;

  useEffect(() => {
    if (!disclosure) return undefined;
    const expiry = Date.parse(disclosure.expiresAt);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const scheduleExpiry = () => {
      const remaining = expiry - Date.now();
      if (remaining <= 0) {
        setExpired(true);
        return;
      }
      timer = setTimeout(scheduleExpiry, Math.min(remaining, 2_147_483_647));
    };
    scheduleExpiry();
    return () => clearTimeout(timer);
  }, [disclosure]);

  return disclosure;
}
