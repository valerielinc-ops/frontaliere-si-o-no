import { Inbox, Link2, Loader2, Send } from 'lucide-react';
import { useState } from 'react';
import type { AssistedApplicationAutomationView } from '@/services/assistedApplicationAdminService';
import { runAutomationAdminAction } from '@/services/assistedApplicationAdminService';
import { useAdminConfirm } from '@/components/admin/ui/AdminConfirmDialog';

// Why a message stayed with the automation instead of reaching the candidate.
const KEPT: Record<string, string> = {
  portal_verification: 'Verifica account gestita dall’automazione',
  portal_account_notice: 'Avviso dell’account portale gestito dall’automazione',
  application_receipt: 'Ricevuta automatica registrata, non inoltrata',
  account_verification: 'Verifica account trattenuta nella pagina',
  owner_review: 'In attesa della revisione del proprietario',
  not_candidate_action: 'Nessuna risposta richiesta al candidato',
  forward_by_queue: 'Inoltro in corso dalla coda «da abbinare»',
};

// How the forward to the candidate went; an uncertain outcome is never repeated, so the owner has to see it.
const FORWARD_LABEL = (status: string | null | undefined, reason?: string | null) => status === 'sent' ? 'Inoltrata al candidato'
  : status === 'skipped' ? (KEPT[reason || ''] || 'Gestita dall’automazione, non inoltrata')
  : status === 'failed' ? 'Inoltro al candidato non riuscito'
  : status === 'ambiguous' ? 'Esito dell’inoltro incerto: non viene ripetuto. Controlla con il candidato se l’ha ricevuto.'
  : 'Inoltro non ancora confermato';

const CATEGORIES: Record<string, string> = {
  processing: 'In elaborazione', interview_invite: 'Invito a colloquio', rejection: 'Esito negativo',
  documents_request: 'Documenti richiesti', question: 'Domanda del datore', assessment: 'Test',
  auto_acknowledgement: 'Candidatura ricevuta', verification: 'Verifica account', offer: 'Offerta', other: 'Messaggio',
};

export default function AssistedApplicationInbox({
  automation,
  orderId,
  user,
  onForwarded,
}: {
  automation?: AssistedApplicationAutomationView | null;
  orderId?: string;
  user?: Parameters<typeof runAutomationAdminAction>[0];
  onForwarded?: () => Promise<void> | void;
}) {
  const { requestConfirmation } = useAdminConfirm();
  const [busyMessageId, setBusyMessageId] = useState('');
  const [feedback, setFeedback] = useState('');
  const messages = automation?.inbox || [];
  const unmatched = automation?.unmatchedInbox || [];

  const forwardAfterReview = async (item: NonNullable<AssistedApplicationAutomationView['inbox']>[number]) => {
    if (!orderId || !user || busyMessageId) return;
    const confirmed = await requestConfirmation({
      title: 'Inoltra il messaggio al candidato',
      what: `Stai autorizzando l’inoltro di «${item.subject || 'messaggio senza oggetto'}».`,
      impact: 'Il candidato riceverà il messaggio originale. Un esito incerto non verrà inviato di nuovo automaticamente.',
      input: `ordine ${orderId}, ricevuto ${item.receivedAt || 'data non disponibile'}`,
      expectedDuration: 'invio immediato',
      confirmLabel: 'Inoltra una volta',
    });
    if (!confirmed) return;
    setBusyMessageId(item.messageId);
    setFeedback('');
    try {
      const result = await runAutomationAdminAction(user, orderId, 'automationForwardInbound', { messageId: item.messageId });
      const status = String(result.forwarded || '');
      setFeedback(status === 'sent'
        ? 'Messaggio inoltrato al candidato.'
        : status === 'retry_scheduled'
          ? 'Inoltro non confermato dal provider: sono previsti solo i tentativi limitati già configurati.'
          : status === 'ambiguous'
            ? 'Esito dell’inoltro incerto: il sistema non lo invierà una seconda volta.'
            : 'Revisione registrata; nessun nuovo invio automatico è stato avviato.');
      await onForwarded?.();
    } catch (error) {
      setFeedback(error instanceof Error ? error.message : 'Inoltro non riuscito.');
    } finally {
      setBusyMessageId('');
    }
  };

  const assignToOrder = async (item: NonNullable<AssistedApplicationAutomationView['unmatchedInbox']>[number], target: { orderId: string; companyName: string; jobTitle: string }) => {
    if (!user || busyMessageId) return;
    const label = [target.companyName, target.jobTitle].filter(Boolean).join(' — ') || target.orderId;
    const confirmed = await requestConfirmation({
      title: 'Abbina il messaggio a una candidatura',
      what: `Stai assegnando «${item.subject || 'messaggio senza oggetto'}» alla candidatura ${label}.`,
      impact: 'Il messaggio viene trattato come ricevuto da quella candidatura (classificazione, registrazione, eventuali effetti). L’inoltro al candidato non riparte: se non è ancora arrivato prosegue dalla coda, una volta sola.',
      input: `ordine ${target.orderId}, ricevuto ${item.receivedAt || 'data non disponibile'}`,
      expectedDuration: 'immediato',
      confirmLabel: 'Assegna',
    });
    if (!confirmed) return;
    setBusyMessageId(item.messageId);
    setFeedback('');
    try {
      await runAutomationAdminAction(user, target.orderId, 'automationAssignInbound', { messageId: item.messageId });
      setFeedback('Messaggio assegnato: ora è nella casella di quella candidatura.');
      await onForwarded?.();
    } catch (error) {
      setFeedback(error instanceof Error ? error.message : 'Assegnazione non riuscita.');
    } finally {
      setBusyMessageId('');
    }
  };

  return (
    <section className="mt-4 border-t border-edge pt-4" aria-label="Inbox della candidatura">
      <h4 className="flex items-center gap-2 text-sm font-semibold text-strong"><Inbox size={16} aria-hidden="true" />Inbox della candidatura ({messages.length})</h4>
      {automation?.candidateAlias && <p className="mt-1 break-all text-xs text-subtle">{automation.candidateAlias}</p>}
      {unmatched.length > 0 && (
        <div className="mt-3 rounded-stripe border border-warning-border bg-warning-subtle p-3 text-sm text-warning" aria-label="Messaggi da abbinare">
          <h5 className="flex items-center gap-2 font-semibold"><Link2 size={15} aria-hidden="true" />Da abbinare ({unmatched.length})</h5>
          <p className="mt-1">Arrivati sull’indirizzo del candidato: più candidature potrebbero essere la destinataria. Il candidato li riceve subito in inoltro; finché non li assegni non cambia nulla nello stato.</p>
          <ul className="mt-2 divide-y divide-edge">
            {unmatched.map((item) => (
              <li key={item.messageId} className="space-y-1 py-3 text-body">
                <p className="break-words font-medium">{item.subject || 'Senza oggetto'}</p>
                <p className="break-all text-xs text-subtle">Da: {item.from || 'Mittente non disponibile'} · {item.receivedAt ? new Date(item.receivedAt).toLocaleString('it-CH') : 'Data non disponibile'}</p>
                <p className={`text-xs ${item.forwarded === 'ambiguous' || item.forwarded === 'failed' ? 'text-danger' : 'text-subtle'}`}>{item.forwarded === 'sent' ? 'Inoltrato al candidato' : item.forwarded === 'failed' ? 'Inoltro al candidato non riuscito' : item.forwarded === 'ambiguous' ? 'Esito dell’inoltro incerto: non viene ripetuto. Controlla con il candidato se l’ha ricevuto.' : 'Inoltro al candidato in corso'}</p>
                {(() => {
                  const suggested = item.orders.some((target) => target.suggested);
                  const first = suggested ? item.orders.filter((target) => target.suggested) : item.orders.slice(0, 6);
                  const others = item.orders.filter((target) => !first.includes(target));
                  const assignButton = (target: typeof item.orders[number]) => (
                    <button
                      key={target.orderId}
                      type="button"
                      onClick={() => { void assignToOrder(item, target); }}
                      disabled={!user || Boolean(busyMessageId)}
                      className="inline-flex min-h-11 items-center justify-start gap-2 rounded-stripe border border-edge bg-surface px-3 text-left text-sm font-semibold text-heading hover:border-accent focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      {busyMessageId === item.messageId ? <Loader2 size={15} className="animate-spin" aria-hidden="true" /> : <Link2 size={15} aria-hidden="true" />}
                      <span className="break-words">Assegna a {[target.companyName, target.jobTitle].filter(Boolean).join(' — ') || target.orderId}</span>
                    </button>
                  );
                  return (
                    <>
                      <div className="flex flex-col gap-2 pt-1 sm:flex-row sm:flex-wrap">{first.map(assignButton)}</div>
                      {others.length > 0 && (
                        <details className="pt-1">
                          <summary className="inline-flex min-h-11 cursor-pointer items-center text-sm font-semibold text-heading focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent">
                            {suggested ? 'Altre candidature' : 'Tutte le altre candidature'} ({others.length})
                          </summary>
                          <div className="flex flex-col gap-2 pt-1 sm:flex-row sm:flex-wrap">{others.map(assignButton)}</div>
                        </details>
                      )}
                    </>
                  );
                })()}
              </li>
            ))}
          </ul>
        </div>
      )}
      {messages.length === 0 ? (
        <p className="mt-2 text-sm text-subtle">{automation?.candidateAlias ? 'Nessun messaggio ricevuto dal datore finora.' : 'La casella sarà disponibile quando l’automazione crea l’indirizzo della candidatura.'}</p>
      ) : (
        <ul className="mt-2 divide-y divide-edge">
          {messages.map((item, index) => (
            <li key={`${item.receivedAt}-${index}`} className="space-y-1 py-3 text-sm text-body">
              <div className="flex flex-wrap justify-between gap-2">
                <strong>{CATEGORIES[item.category] || item.category}</strong>
                <span className="text-xs text-subtle">{item.receivedAt ? new Date(item.receivedAt).toLocaleString('it-CH') : 'Data non disponibile'}</span>
              </div>
              <p className="break-words font-medium">{item.subject || 'Senza oggetto'}</p>
              <p className="break-all text-xs text-subtle">Da: {item.from || 'Mittente non disponibile'}</p>
              {item.summaryIt && <p className="max-w-prose">{item.summaryIt}</p>}
              {item.interviewWhen && <p>Colloquio: {item.interviewWhen}</p>}
              {item.ownerReviewRequired && item.ownerReviewStatus === 'pending' && (
                <div className="rounded-stripe border border-warning-border bg-warning-subtle p-3 text-sm text-warning">
                  <p>Mittente automatico e contenuto non classificato con sicurezza. Il messaggio è trattenuto per la revisione del proprietario.</p>
                  <button
                    type="button"
                    onClick={() => { void forwardAfterReview(item); }}
                    disabled={!user || !orderId || Boolean(busyMessageId)}
                    className="mt-2 inline-flex min-h-10 items-center gap-2 rounded-stripe border border-warning-border bg-surface px-3 text-sm font-semibold text-warning hover:border-accent disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    {busyMessageId === item.messageId ? <Loader2 size={15} className="animate-spin" aria-hidden="true" /> : <Send size={15} aria-hidden="true" />}
                    Inoltra al candidato
                  </button>
                </div>
              )}
              <p className={`text-xs ${item.forwarded === 'sent' ? 'text-success' : item.forwarded === 'failed' || item.forwarded === 'ambiguous' ? 'text-danger' : 'text-subtle'}`}>
                {FORWARD_LABEL(item.forwarded, item.forwardedReason)}
              </p>
            </li>
          ))}
        </ul>
      )}
      {feedback && <p role="status" className="mt-2 text-sm text-subtle">{feedback}</p>}
      {messages.length > 10 && <p className="text-xs text-subtle">Messaggi recenti e messaggi in attesa di revisione del proprietario.</p>}
      {messages.length === 10 && <p className="text-xs text-subtle">Ultimi 10 messaggi ricevuti.</p>}
    </section>
  );
}
