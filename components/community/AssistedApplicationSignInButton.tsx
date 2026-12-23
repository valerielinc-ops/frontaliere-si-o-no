import { useContext } from 'react';
import { createPortal } from 'react-dom';
import { CreditCard, Loader2 } from 'lucide-react';
import { useTranslation } from '@/services/i18n';
import { AssistedApplicationActionSlotContext } from '@/components/community/assistedApplicationActionSlot';
import type { AssistedApplicationPaymentOption } from '@/services/assistedApplicationPaymentOptions';

/**
 * Takes the place of the payment form for a visitor without an account. Like the card panel's button, it
 * sits in the offer's fixed bottom bar when there is one.
 */
export default function AssistedApplicationSignInButton({ option, price, busy = false, onClick }: {
  option: AssistedApplicationPaymentOption;
  /** Today's price, formatted. */
  price: string;
  busy?: boolean;
  onClick: () => void;
}) {
  const { t } = useTranslation();
  const actionSlot = useContext(AssistedApplicationActionSlotContext);
  const button = (
    <button
      type="button"
      onClick={onClick}
      disabled={busy}
      aria-busy={busy}
      className="inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-stripe bg-accent px-4 py-2 text-base font-semibold text-on-accent shadow-stripe-sm transition-colors hover:bg-accent-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-60"
      data-testid="assisted-application-sign-in"
    >
      {busy
        ? <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />
        : <CreditCard className="h-4 w-4" aria-hidden="true" />}
      {option === 'on_submission'
        ? t('jobBoard.assisted.signInAndContinue')
        : t('jobBoard.assisted.signInAndPay', { price })}
    </button>
  );
  return actionSlot ? createPortal(button, actionSlot) : button;
}
