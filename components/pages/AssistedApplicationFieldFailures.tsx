import { useState } from 'react';
import { Loader2, RefreshCw } from 'lucide-react';
import {
  fetchAssistedApplicationFieldMemory,
  type AssistedApplicationFieldFailure,
  type AssistedApplicationFieldMemory,
} from '@/services/assistedApplicationAdminService';

type AuthLike = Parameters<typeof fetchAssistedApplicationFieldMemory>[0];

const CAUSE_LABELS: Record<string, string> = {
  value_lost: 'Il portale ha svuotato il campo dopo «Salva/Avanti»',
  value_rejected: 'Il portale ha segnato il valore come non valido',
  value_mismatch: 'Prima dell’invio il valore mostrato era diverso',
  value_differs_optional: 'Valore diverso su un campo facoltativo',
  value_unclear: 'Confronto non decidibile',
  choice_not_registered: 'Scelta non registrata dal portale',
  option_not_found: 'Opzione non trovata nel menu',
  apply_error: 'Compilazione non riuscita',
};

function causeLabel(cause: string): string {
  return CAUSE_LABELS[cause] || cause;
}

function lastTime(lastAt: number): string {
  return lastAt ? new Date(lastAt).toLocaleString('it-IT', { dateStyle: 'short', timeStyle: 'short' }) : '—';
}

/** Pure view of the queue (most frequent first), so the test renders it without the endpoint. */
export function FieldFailuresView({ memory }: { memory: AssistedApplicationFieldMemory }) {
  if (memory.failures.length === 0) {
    return <p className="text-sm text-subtle">Nessun campo segnalato dal robot.</p>;
  }
  return (
    <div className="space-y-2" data-testid="assisted-application-field-failures">
      {memory.partial && (
        <p role="status" className="rounded-stripe border border-warning-border bg-warning-subtle px-3 py-2 text-sm text-warning">
          Elenco parziale: i portali annotati sono più del limite di lettura.
        </p>
      )}
      <ul className="grid gap-2">
        {memory.failures.map((failure: AssistedApplicationFieldFailure) => (
          <li key={`${failure.host}|${failure.control}|${failure.label}|${failure.cause}`} className="rounded-stripe border border-edge bg-surface px-3 py-2">
            <div className="flex w-full items-start justify-between gap-2">
              <span className="min-w-0 break-words text-sm font-semibold text-strong">{failure.label}</span>
              <span className="shrink-0 rounded-full border border-edge bg-surface-alt px-2 py-0.5 text-xs font-semibold text-body">{failure.count}</span>
            </div>
            <p className="break-words text-xs text-subtle">
              {failure.host} · controllo «{failure.control || 'sconosciuto'}» · {causeLabel(failure.cause)} · ultima volta {lastTime(failure.lastAt)}
            </p>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** «Campi che il portale non salva»: opened on demand, like the send statistics next to it. */
export function FieldFailuresPanel({ user }: { user: AuthLike }) {
  const [memory, setMemory] = useState<AssistedApplicationFieldMemory | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const load = async () => {
    setLoading(true);
    setError('');
    try {
      setMemory(await fetchAssistedApplicationFieldMemory(user));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Impossibile caricare i campi segnalati.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <details
      className="rounded-stripe border border-edge bg-surface p-4"
      onToggle={(event) => { if ((event.currentTarget as HTMLDetailsElement).open && !memory && !loading) void load(); }}
    >
      <summary className="min-h-11 cursor-pointer text-sm font-semibold text-strong">Campi che il portale non salva</summary>
      <div className="mt-3 space-y-3">
        <button
          type="button"
          onClick={() => { void load(); }}
          disabled={loading}
          className="inline-flex min-h-11 items-center gap-2 rounded-stripe border border-edge px-3 text-sm font-medium text-subtle hover:border-accent disabled:opacity-60 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
        >
          {loading ? <Loader2 size={14} className="animate-spin" aria-hidden="true" /> : <RefreshCw size={14} aria-hidden="true" />}
          Ricarica
        </button>
        {error && <p role="alert" className="rounded-stripe border border-danger-border bg-danger-subtle px-3 py-2 text-sm text-danger">{error}</p>}
        {memory && <FieldFailuresView memory={memory} />}
        {!memory && loading && <p role="status" className="text-sm text-subtle">Caricamento…</p>}
      </div>
    </details>
  );
}
