import { useState } from 'react';
import { Loader2, RefreshCw } from 'lucide-react';
import {
  fetchAssistedApplicationDecisionStats,
  type AssistedApplicationDecisionStats,
  type AssistedApplicationDecisionStatsRow,
} from '@/services/assistedApplicationAdminService';

type AuthLike = Parameters<typeof fetchAssistedApplicationDecisionStats>[0];

const MODE_LABELS: Record<AssistedApplicationDecisionStatsRow['mode'], string> = { off: 'Spento', shadow: 'In ombra', on: 'Acceso' };

function percent(part: number, whole: number): string {
  return whole > 0 ? `${Math.round((part / whole) * 100)}%` : '—';
}

function Figure({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted">{label}</dt>
      <dd className="text-sm font-semibold text-strong">{value}</dd>
    </div>
  );
}

function UseCard({ row, minCases }: { row: AssistedApplicationDecisionStatsRow; minCases: number }) {
  const languages = Object.entries(row.byLocale).sort(([a], [b]) => a.localeCompare(b));
  const falseSent = row.falseSent;
  return (
    <article className="rounded-stripe border border-edge bg-surface p-3" data-testid={`assisted-application-decision-${row.use}`}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h4 className="text-sm font-semibold text-strong">{row.label}</h4>
        <span className="rounded-full border border-edge bg-surface-alt px-2 py-0.5 text-xs font-semibold text-body">{MODE_LABELS[row.mode]}</span>
      </div>
      <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-2 sm:grid-cols-3">
        <Figure label="Casi visti" value={row.cases} />
        <Figure label={`Risposte sopra ${row.threshold.toString().replace('.', ',')}`} value={`${row.answered} (${percent(row.answered, row.cases)})`} />
        <Figure label="Accordo con le regole" value={row.agreement.compared ? `${percent(row.agreement.agree, row.agreement.compared)} su ${row.agreement.compared}` : '—'} />
        <Figure
          label="False «inviata» dopo"
          value={falseSent ? (falseSent.checked ? `${falseSent.wrong} su ${falseSent.checked}` : 'nessuna verifica') : 'non applicabile'}
        />
        <Figure label="Fornitore" value={row.providers.length ? row.providers.map((item) => `${item.provider} ${item.count}`).join(' · ') : '—'} />
        <Figure label="Tempo (mediana)" value={row.medianMs === null ? '—' : `${(row.medianMs / 1000).toFixed(1).replace('.', ',')} s`} />
      </dl>
      <p className="mt-2 text-xs text-subtle">
        {languages.length
          ? <>Per lingua: {languages.map(([language, count]) => `${language} ${count}`).join(' · ')} (servono almeno {minCases} per lingua). </>
          : 'Nessun caso nel periodo. '}
        {row.failed > 0 && <>Chiamate fallite: {row.failed}.</>}
      </p>
    </article>
  );
}

/** Pure view of the server's sums, so the test renders it without the endpoint. */
export function DecisionStatsView({ stats }: { stats: AssistedApplicationDecisionStats }) {
  if (!Array.isArray(stats?.uses)) {
    return <p role="status" className="text-sm text-subtle" data-testid="assisted-application-decision-stats">Numeri non disponibili.</p>;
  }
  return (
    <div className="space-y-3" data-testid="assisted-application-decision-stats">
      {stats.partial && (
        <p role="status" className="rounded-stripe border border-warning-border bg-warning-subtle px-3 py-2 text-sm text-warning">
          Numeri parziali: i casi del periodo sono più del limite di lettura.
        </p>
      )}
      <div className="grid gap-3 lg:grid-cols-2">
        {stats.uses.map((row) => <UseCard key={row.use} row={row} minCases={stats.minCasesPerLanguage} />)}
      </div>
      <p className="text-xs text-muted">
        Ultimi {stats.windowDays} giorni, solo gli usi in ombra registrano i casi. «False inviata»: il modello ha letto la pagina come già inviata e l’ordine, dopo almeno un giorno, non risultava inviato: deve restare a zero prima di accendere l’uso. Aggiornato {new Date(stats.generatedAt).toLocaleString('it-IT', { dateStyle: 'short', timeStyle: 'short' })}.
      </p>
    </div>
  );
}

/** «Modello di decisione»: opened on demand, like the send stats. */
export function DecisionStatsPanel({ user }: { user: AuthLike }) {
  const [stats, setStats] = useState<AssistedApplicationDecisionStats | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const load = async () => {
    setLoading(true);
    setError('');
    try {
      setStats(await fetchAssistedApplicationDecisionStats(user));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Impossibile caricare i numeri del modello di decisione.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <details
      className="rounded-stripe border border-edge bg-surface p-4"
      onToggle={(event) => { if ((event.currentTarget as HTMLDetailsElement).open && !stats && !loading) void load(); }}
    >
      <summary className="min-h-11 cursor-pointer text-sm font-semibold text-strong">Modello di decisione</summary>
      <div className="mt-3 space-y-3">
        <button
          type="button"
          onClick={() => { void load(); }}
          disabled={loading}
          className="inline-flex min-h-11 items-center gap-2 rounded-stripe border border-edge px-3 text-sm font-medium text-subtle hover:border-accent disabled:opacity-60 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
        >
          {loading ? <Loader2 size={14} className="animate-spin" aria-hidden="true" /> : <RefreshCw size={14} aria-hidden="true" />}
          Ricalcola
        </button>
        {error && (
          <p role="alert" className="rounded-stripe border border-danger-border bg-danger-subtle px-3 py-2 text-sm text-danger">
            {error}{stats ? ' I numeri qui sotto sono della lettura precedente.' : ''}
          </p>
        )}
        {stats && <DecisionStatsView stats={stats} />}
        {!stats && loading && <p role="status" className="text-sm text-subtle">Calcolo in corso…</p>}
      </div>
    </details>
  );
}
