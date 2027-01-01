import type { MissedFileReason, OwnerReceivedFiles } from '@/services/assistedApplicationReceivedFiles';

const MISSED: Record<MissedFileReason, string> = {
  program: 'è un programma',
  empty: 'vuoto',
  storage_failed: 'non si è riusciti a salvarlo',
  message_too_large: 'email troppo pesante: gli allegati sono solo nella posta',
  too_many: 'email con troppi allegati: gli altri sono solo nella posta',
};

const STATUS = {
  waiting: 'il candidato deve ancora dire a che cosa serve',
  cv: 'usato come CV',
  previous_cv: 'CV di prima: non si leggeva, il candidato ha mandato un’altra versione',
  document: 'usato per',
  removed: 'il candidato ha detto che non serve (eliminato)',
} as const;

const formatSize = (bytes: number) => (bytes >= 1024 * 1024
  ? `${(bytes / (1024 * 1024)).toLocaleString('it-CH', { maximumFractionDigits: 1 })} MB`
  : `${Math.max(1, Math.round(bytes / 1024))} KB`);
const formatDay = (ms: number | null) => (ms ? new Date(ms).toLocaleString('it-CH', { timeZone: 'Europe/Zurich', dateStyle: 'short', timeStyle: 'short' }) : '');

/** In the owner's panel: every file the candidate sent by e-mail, what became of it, and those that did not arrive. */
export function AssistedApplicationReceivedFilesPanel({ received }: { received: OwnerReceivedFiles }) {
  return (
    <section aria-label="File arrivati per email" className="rounded-stripe border border-edge bg-surface p-3 text-xs text-body">
      <p className="font-semibold uppercase tracking-wide text-muted">File arrivati per email</p>
      <ul className="mt-1 space-y-1">
        {received.files.map((file) => (
          <li key={file.id} className="break-words">
            {file.url
              ? <a className="text-link hover:underline" href={file.url} target="_blank" rel="noreferrer">{file.name || 'File senza nome'}</a>
              : <strong>{file.name || 'File senza nome'}</strong>}
            {' · '}{formatSize(file.size)} · {formatDay(file.receivedAt)}{' · '}
            {STATUS[file.status]}{file.status === 'document' ? ` «${file.documentLabel || ''}»` : ''}
            {file.status === 'waiting' && file.looksLikeCv ? '. Sembra un CV: non ha sostituito quello dell’ordine' : ''}
            {file.tooLarge ? '. Troppo grande per partire con la candidatura' : ''}
          </li>
        ))}
        {received.missed.map((file) => (
          <li key={file.id} className="break-words text-warning">
            <strong>Non arrivato:</strong> {file.name || 'allegati'} · {formatDay(file.at)} · {MISSED[file.reason]}
            {file.dismissed ? ' · il candidato ha visto l’avviso' : ''}
          </li>
        ))}
      </ul>
    </section>
  );
}
