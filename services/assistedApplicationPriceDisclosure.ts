import { useEffect, useState } from 'react';
import {
  ASSISTED_APPLICATION_ON_SUBMISSION_PRICE_EUR_CENTS,
  ASSISTED_APPLICATION_PRICE_EUR_CENTS,
} from '@/functions/src/assistedApplicationConstants.js';

interface AssistedApplicationPriceDisclosure {
  evidenceId: string;
  referencePriceEurCents: number;
  expiresAt?: string;
}

type VerifiedPriceEvidence =
  | { kind: 'public_source'; referencePriceEurCents: number; sourceUrl: string }
  | { kind: 'owner_attestation'; referencePriceEurCents: number; attestedAt: string };

// Owner decision (2026-12-23): the reference is the price asked for «pay once it is sent» on the same screen,
// so it is that constant and no other figure. A screen that does not offer that way to pay shows no discount.
const approvedPriceEvidence: ReadonlyMap<string, VerifiedPriceEvidence> = new Map<string, VerifiedPriceEvidence>([
  ['owner-decision-2026-12-23', {
    kind: 'owner_attestation',
    referencePriceEurCents: ASSISTED_APPLICATION_ON_SUBMISSION_PRICE_EUR_CENTS,
    attestedAt: '2026-12-23',
  }],
]);

const approvedOffer: { readonly priceDisclosure: AssistedApplicationPriceDisclosure | null } = {
  priceDisclosure: {
    evidenceId: 'owner-decision-2026-12-23',
    referencePriceEurCents: ASSISTED_APPLICATION_ON_SUBMISSION_PRICE_EUR_CENTS,
  },
};

export function isTruthfulAssistedApplicationPriceDisclosure(
  disclosure: AssistedApplicationPriceDisclosure | null = approvedOffer.priceDisclosure,
): disclosure is AssistedApplicationPriceDisclosure {
  if (
    !disclosure
    || !Number.isSafeInteger(disclosure.referencePriceEurCents)
    || disclosure.referencePriceEurCents <= ASSISTED_APPLICATION_PRICE_EUR_CENTS
  ) return false;

  const evidence = approvedPriceEvidence.get(disclosure.evidenceId);
  if (
    !evidence
    || evidence.referencePriceEurCents !== disclosure.referencePriceEurCents
  ) return false;

  if (evidence.kind === 'public_source') {
    try {
      const source = new URL(evidence.sourceUrl);
      if (
        source.protocol !== 'https:'
        || !source.hostname
        || source.username
        || source.password
        || source.href !== evidence.sourceUrl
      ) return false;
    } catch {
      return false;
    }
  } else {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(evidence.attestedAt)) return false;
    const attestedAt = new Date(`${evidence.attestedAt}T00:00:00.000Z`);
    if (
      Number.isNaN(attestedAt.getTime())
      || attestedAt.toISOString().slice(0, 10) !== evidence.attestedAt
      || attestedAt.getTime() > Date.now()
    ) return false;
  }

  if (disclosure.expiresAt === undefined) return true;
  // Require an explicit UTC instant and reject dates Date.parse silently normalizes.
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/.test(disclosure.expiresAt)) return false;
  const expiry = Date.parse(disclosure.expiresAt);
  const canonicalExpiry = disclosure.expiresAt.includes('.') ? disclosure.expiresAt : disclosure.expiresAt.replace('Z', '.000Z');
  return expiry > Date.now() && new Date(expiry).toISOString() === canonicalExpiry;
}

export function useAssistedApplicationPriceDisclosure(): AssistedApplicationPriceDisclosure | null {
  const [expired, setExpired] = useState(false);
  const { priceDisclosure } = approvedOffer;
  const disclosure = !expired && isTruthfulAssistedApplicationPriceDisclosure(priceDisclosure) ? priceDisclosure : null;

  useEffect(() => {
    if (!disclosure?.expiresAt) return undefined;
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
