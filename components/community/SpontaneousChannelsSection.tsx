import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from '@/services/i18n';
import SpontaneousApplicationCard from '@/components/community/SpontaneousApplicationCard';
import {
  channelsMatchingQuery,
  channelsOfCompany,
  spontaneousJobFromChannel,
  isSpontaneousChannelFresh,
  normalizeDesiredArea,
  normalizeDesiredRole,
  useSpontaneousApplicationsStatus,
  useSpontaneousChannels,
  type SpontaneousChannel,
  type SpontaneousChoice,
} from '@/services/spontaneousApplications';

const SEARCH_PAGE_SIZE = 6;

interface SpontaneousChannelsSectionProps {
  /** `company`: the card(s) of one employer's page; `search`: a filter, off by default, over every channel. */
  mode: 'company' | 'search';
  company?: string | null;
  companyKey?: string | null;
  companySlug?: string | null;
  query?: string;
  offerAvailable: boolean;
  offerReady?: boolean;
  boardPath?: string;
  /** Opens the paid offer for the channel's job (the job board's own offer). */
  onApply?: (job: Record<string, unknown>) => void;
}

/**
 * Candidature spontanee on the job board. With the switch off, or without a channel, it renders nothing at all:
 * the page is the one of today. The channels never join the job list, its counts or its structured data.
 */
export default function SpontaneousChannelsSection({ mode, company, companyKey, companySlug, query = '', offerAvailable, offerReady = true, boardPath, onApply }: SpontaneousChannelsSectionProps) {
  const { t } = useTranslation();
  const enabled = useSpontaneousApplicationsStatus();
  const channels = useSpontaneousChannels(enabled === true);
  const [entry, setEntry] = useState<{ channel: SpontaneousChannel; choice: SpontaneousChoice } | null>(null);
  const [filterOn, setFilterOn] = useState(false);
  const [visible, setVisible] = useState(SEARCH_PAGE_SIZE);

  const matches = useMemo(
    () => (mode === 'company' ? channelsOfCompany(channels ?? [], { company, companyKey, companySlug }) : channelsMatchingQuery(channels ?? [], query)),
    [mode, channels, company, companyKey, companySlug, query],
  );

  const apply = (channel: SpontaneousChannel, choice: SpontaneousChoice) => {
    const description = t('jobBoard.spontaneous.honest');
    onApply?.(spontaneousJobFromChannel(channel, choice, { it: description, en: description, de: description, fr: description }));
  };

  useEffect(() => {
    if (mode !== 'search' || enabled === null || (enabled && channels === null)) return;
    const url = new URL(window.location.href);
    const id = url.searchParams.get('spontanea');
    if (id === null) return;
    const channel = enabled ? channels?.find((item) => item.id === id && isSpontaneousChannelFresh(item)) : undefined;
    const role = url.searchParams.get('spontaneaRuolo')?.slice(0, 80) ?? '';
    const area = url.searchParams.get('spontaneaArea')?.slice(0, 60) ?? '';
    const desiredRole = normalizeDesiredRole(role);
    if (channel && desiredRole && !offerReady) return;

    url.searchParams.delete('spontanea');
    url.searchParams.delete('spontaneaRuolo');
    url.searchParams.delete('spontaneaArea');
    window.history.replaceState(window.history.state, '', url);

    if (!channel) return;
    setFilterOn(true);
    setEntry({ channel, choice: { desiredRole: role, desiredArea: area } });
    if (desiredRole && offerAvailable) {
      const desiredArea = normalizeDesiredArea(area);
      apply(channel, { desiredRole, ...(desiredArea ? { desiredArea } : {}) });
    }
  });

  if (!enabled || !channels?.length) return null;
  if (mode === 'company' && matches.length === 0) return null;

  if (mode === 'company') {
    return (
      <section aria-label={t('jobBoard.spontaneous.badge')} className="space-y-3" data-testid="spontaneous-company-section">
        {matches.map((channel) => (
          <SpontaneousApplicationCard key={channel.id} channel={channel} offerAvailable={Boolean(boardPath || (offerAvailable && onApply))} boardPath={boardPath} onApply={apply} />
        ))}
      </section>
    );
  }

  const results = entry ? [entry.channel, ...matches.filter((item) => item.id !== entry.channel.id)] : matches;
  const shown = results.slice(0, visible);
  return (
    <section className="space-y-3" data-testid="spontaneous-search-section">
      <button
        type="button"
        onClick={() => { setFilterOn((previous) => !previous); setVisible(SEARCH_PAGE_SIZE); setEntry(null); }}
        aria-pressed={filterOn}
        data-job-board-filter-control
        className={`inline-flex min-h-11 items-center gap-1.5 rounded-xl border px-3 py-2 text-sm font-medium transition-colors ${
          filterOn
            ? 'border-accent bg-accent-strong text-on-accent hover:bg-accent-strong-hover'
            : 'border-edge bg-surface text-subtle hover:bg-surface-raised'
        }`}
      >
        {t('jobBoard.spontaneous.filter')}
      </button>
      {filterOn && (
        <div className="space-y-3" data-testid="spontaneous-search-results">
          <p className="text-sm text-subtle">{t('jobBoard.spontaneous.panelIntro')}</p>
          {shown.length === 0 && <p className="text-sm text-body" role="status">{t('jobBoard.spontaneous.empty')}</p>}
          {shown.map((channel) => (
            <SpontaneousApplicationCard key={channel.id} channel={channel} offerAvailable={offerAvailable && Boolean(onApply)} onApply={apply} startOpen={entry?.channel.id === channel.id} initialChoice={entry?.channel.id === channel.id ? entry.choice : undefined} />
          ))}
          {results.length > shown.length && (
            <button
              type="button"
              onClick={() => setVisible((previous) => previous + SEARCH_PAGE_SIZE)}
              className="inline-flex min-h-11 items-center rounded-xl border border-edge bg-surface px-4 text-sm font-semibold text-heading hover:bg-surface-raised focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              {t('jobBoard.spontaneous.showMore')}
            </button>
          )}
        </div>
      )}
    </section>
  );
}
