import { useMemo, useState } from 'react';
import { Loader2, RefreshCw } from 'lucide-react';
import {
  fetchAssistedApplicationSendStats,
  type AssistedApplicationAdminOrder,
  type AssistedApplicationSendStats,
  type AssistedApplicationSendStatsRow,
} from '@/services/assistedApplicationAdminService';
import { groupStuckByCause } from '../../functions/src/assistedApplicationHoldCauses.js';
import { FieldFailuresPanel } from './AssistedApplicationFieldFailures';

type AuthLike = Parameters<typeof fetchAssistedApplicationSendStats>[0];

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/** A wait or a duration in the shortest honest unit: «da 3 giorni», «12 min». */
export function formatSpan(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return '—';
  if (ms < 90 * 1000) return `${Math.max(1, Math.round(ms / 1000))} s`;
  if (ms < HOUR_MS) return `${Math.round(ms / 60000)} min`;
  if (ms < 48 * HOUR_MS) return `${Math.round(ms / HOUR_MS)} h`;
  return `${Math.round(ms / DAY_MS)} giorni`;
}

/** «Coda per causa»: the stuck orders grouped by why, biggest group first; a row narrows the queue below to it. */
export function CauseQueue({
  orders,
  selected,
  onSelect,
  nowMs = Date.now(),
}: {
  orders: AssistedApplicationAdminOrder[];
  selected: string;
  onSelect: (key: string) => void;
  nowMs?: number;
}) {
  const groups = useMemo(() => groupStuckByCause(orders, nowMs), [orders, nowMs]);
  if (groups.length === 0) return null;
  return (
    <section aria-labelledby="assisted-application-causes-title" className="rounded-stripe border border-edge bg-surface p-4" data-testid="assisted-application-causes">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 id="assisted-application-causes-title" className="text-sm font-semibold text-strong">Coda per causa</h3>
        {selected !== 'all' && (
          <button type="button" onClick={() => onSelect('all')} className="min-h-11 rounded-stripe px-3 text-sm font-medium text-link hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent">
            Mostra tutte
          </button>
        )}
      </div>
      <ul className="mt-2 grid gap-2 sm:grid-cols-2">
        {groups.map((group) => {
          const active = selected === group.key;
          return (
            <li key={group.key}>
              <button
                type="button"
                aria-pressed={active}
                onClick={() => onSelect(active ? 'all' : group.key)}
                className={`flex min-h-11 w-full flex-col items-start gap-1 rounded-stripe border px-3 py-2 text-left transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent ${active ? 'border-accent bg-accent-subtle/40' : group.known ? 'border-edge hover:border-accent' : 'border-danger-border bg-danger-subtle/40 hover:border-accent'}`}
              >
                <span className="flex w-full items-start justify-between gap-2">
                  <span className="text-sm font-semibold text-strong">{group.label}</span>
                  <span className="shrink-0 rounded-full border border-edge bg-surface-alt px-2 py-0.5 text-xs font-semibold text-body">{group.count}</span>
                </span>
                <span className="text-xs text-subtle">
                  {group.oldestAgeMs !== null ? `La più vecchia aspetta da ${formatSpan(group.oldestAgeMs)}. ` : ''}Azione: {group.action}.
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

const PAYMENT_OPTION_LABELS: Record<string, string> = { subito: 'Subito', on_submission: 'A candidatura inviata' };

function paymentOptionLabel(option: string): string {
  return PAYMENT_OPTION_LABELS[option] || option;
}

function tokensLine(row: AssistedApplicationSendStatsRow): string {
  if (!row.tokenOrders) return 'token non registrati';
  return `${row.inputTokens.toLocaleString('it-IT')} in · ${row.outputTokens.toLocaleString('it-IT')} out`;
}

function Figure({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted">{label}</dt>
      <dd className="text-sm font-semibold text-strong">{value}</dd>
    </div>
  );
}

function FamilyCard({ row, highlight = false }: { row: AssistedApplicationSendStatsRow; highlight?: boolean }) {
  return (
    <article className={`rounded-stripe border p-3 ${highlight ? 'border-accent-border bg-accent-subtle/30' : 'border-edge bg-surface'}`} data-testid={`assisted-application-send-stats-${row.family}`}>
      <h4 className="text-sm font-semibold text-strong">{row.label}</h4>
      <dl className="mt-2 grid grid-cols-3 gap-x-3 gap-y-2 sm:grid-cols-7">
        <Figure label="Inviate" value={row.sent} />
        <Figure label="Senza intervento" value={row.automatic} />
        <Figure label="Robot" value={row.portal} />
        <Figure label="A mano" value={row.manual} />
        <Figure label="Con estensione" value={row.extension} />
        <Figure label="Via e-mail" value={row.email} />
        <Figure label="Altro canale" value={row.other} />
      </dl>
      <dl className="mt-2 grid gap-x-3 gap-y-2 border-t border-edge pt-2 sm:grid-cols-3">
        <Figure label="Dal pagamento all’invio (mediana)" value={formatSpan(row.medianPayToSendMs)} />
        <Figure label="Durata del robot (mediana)" value={formatSpan(row.medianRunMs)} />
        <Figure label="Uso AI" value={tokensLine(row)} />
      </dl>
      <p className="mt-2 text-xs text-subtle">
        {row.topCauses.length
          ? <>Cause di fermo: {row.topCauses.map((cause) => `${cause.label} (${cause.count})`).join(' · ')}</>
          : 'Nessun ordine fermo.'}
      </p>
    </article>
  );
}

/** Pure view of the server's sums, so the test renders it without the endpoint. */
export function SendStatsView({ stats }: { stats: AssistedApplicationSendStats }) {
  const [windowKey, setWindowKey] = useState<'week' | 'month'>('month');
  const view = stats.windows[windowKey];
  return (
    <div className="space-y-3" data-testid="assisted-application-send-stats">
      <div role="group" aria-label="Periodo" className="flex flex-wrap gap-2">
        {(['week', 'month'] as const).map((key) => (
          <button
            key={key}
            type="button"
            aria-pressed={windowKey === key}
            onClick={() => setWindowKey(key)}
            className={`min-h-11 rounded-stripe border px-3 text-sm font-medium focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent ${windowKey === key ? 'border-accent bg-accent-subtle/40 text-strong' : 'border-edge text-subtle hover:border-accent'}`}
          >
            {key === 'week' ? 'Ultimi 7 giorni' : 'Ultimi 30 giorni'}
          </button>
        ))}
      </div>
      {stats.partial && (
        <p role="status" className="rounded-stripe border border-warning-border bg-warning-subtle px-3 py-2 text-sm text-warning" data-testid="assisted-application-send-stats-partial">
          Numeri parziali: gli ordini degli ultimi {stats.maxAgeDays} giorni sono più del limite di lettura, quindi i totali qui sotto non li contano tutti.
        </p>
      )}
      <FamilyCard row={view.totals} highlight />
      {view.families.length === 0 ? (
        <p className="text-sm text-subtle">Nessun invio né ordine fermo nel periodo.</p>
      ) : (
        <div className="grid gap-3 lg:grid-cols-2">{view.families.map((row) => <FamilyCard key={row.family} row={row} />)}</div>
      )}
      <section aria-label="Per opzione di pagamento" className="rounded-stripe border border-edge bg-surface p-3">
        <h4 className="text-sm font-semibold text-strong">Per opzione di pagamento</h4>
        <ul className="mt-2 grid gap-1 text-sm text-body sm:grid-cols-2">
          {view.byPaymentOption.length === 0 && <li className="text-subtle">Nessun ordine pagato nel periodo.</li>}
          {view.byPaymentOption.map((entry) => (
            <li key={entry.option}>
              <strong>{paymentOptionLabel(entry.option)}</strong>: {entry.orders} {entry.orders === 1 ? 'ordine' : 'ordini'}, {entry.sent} {entry.sent === 1 ? 'inviato' : 'inviati'}, {entry.stuck} {entry.stuck === 1 ? 'fermo' : 'fermi'}
            </li>
          ))}
        </ul>
        <p className="mt-2 text-sm text-body">
          <strong>Addebiti rifiutati</strong>: {view.chargeFailed}
          {(view.chargeHeld > 0 || view.chargeUnknown > 0) && <> · <strong>da decidere</strong>: {view.chargeHeld} · <strong>esito incerto</strong>: {view.chargeUnknown}</>}
        </p>
      </section>
      <p className="text-xs text-muted">
        Le inviate sono contate nel periodo in cui sono partite, gli ordini fermi in quello in cui sono stati pagati. «Senza intervento» = inviata dal robot (portale o e-mail) senza che l’ordine sia mai passato dalle tue mani. Calcolo sugli ultimi {stats.maxAgeDays} giorni, aggiornato {new Date(stats.generatedAt).toLocaleString('it-IT', { dateStyle: 'short', timeStyle: 'short' })}.
      </p>
    </div>
  );
}

/** «Invii per portale»: opened on demand, so the queue does not ask the server for sums nobody looks at. */
export function SendStatsPanel({ user }: { user: AuthLike }) {
  const [stats, setStats] = useState<AssistedApplicationSendStats | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const load = async (refresh = false) => {
    setLoading(true);
    setError('');
    try {
      setStats(await fetchAssistedApplicationSendStats(user, { refresh }));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Impossibile caricare gli invii per portale.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <>
    <details
      className="rounded-stripe border border-edge bg-surface p-4"
      onToggle={(event) => { if ((event.currentTarget as HTMLDetailsElement).open && !stats && !loading) void load(); }}
    >
      <summary className="min-h-11 cursor-pointer text-sm font-semibold text-strong">Invii per portale</summary>
      <div className="mt-3 space-y-3">
        <button
          type="button"
          onClick={() => { void load(true); }}
          disabled={loading}
          className="inline-flex min-h-11 items-center gap-2 rounded-stripe border border-edge px-3 text-sm font-medium text-subtle hover:border-accent disabled:opacity-60 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
        >
          {loading ? <Loader2 size={14} className="animate-spin" aria-hidden="true" /> : <RefreshCw size={14} aria-hidden="true" />}
          Ricalcola
        </button>
        {error && <p role="alert" className="rounded-stripe border border-danger-border bg-danger-subtle px-3 py-2 text-sm text-danger">{error}</p>}
        {stats && <SendStatsView stats={stats} />}
        {!stats && loading && <p role="status" className="text-sm text-subtle">Calcolo in corso…</p>}
      </div>
    </details>
    <FieldFailuresPanel user={user} />
    </>
  );
}
