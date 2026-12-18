import { useMemo, useState } from 'react';
import { useTranslation } from '@/services/i18n';
import SpontaneousApplicationCard from '@/components/community/SpontaneousApplicationCard';
import {
  channelsMatchingQuery,
  channelsOfCompany,
  spontaneousJobFromChannel,
  useSpontaneousApplicationsEnabled,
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
  /** Opens the paid offer for the channel's job (the job board's own offer). */
  onApply?: (job: Record<string, unknown>) => void;
}

/**
 * Candidature spontanee on the job board. With the switch off, or without a channel, it renders nothing at all:
 * the page is the one of today. The channels never join the job list, its counts or its structured data.
 */
export default function SpontaneousChannelsSection({ mode, company, companyKey, companySlug, query = '', offerAvailable, onApply }: SpontaneousChannelsSectionProps) {
  const { t } = useTranslation();
  const enabled = useSpontaneousApplicationsEnabled();
  const channels = useSpontaneousChannels(enabled);
  const [filterOn, setFilterOn] = useState(false);
  const [visible, setVisible] = useState(SEARCH_PAGE_SIZE);

  const matches = useMemo(
    () => (mode === 'company' ? channelsOfCompany(channels, { company, companyKey, companySlug }) : channelsMatchingQuery(channels, query)),
    [mode, channels, company, companyKey, companySlug, query],
  );

  if (!enabled || channels.length === 0) return null;
  if (mode === 'company' && matches.length === 0) return null;

  const apply = (channel: SpontaneousChannel, choice: SpontaneousChoice) => {
    const description = t('jobBoard.spontaneous.honest');
    onApply?.(spontaneousJobFromChannel(channel, choice, { it: description, en: description, de: description, fr: description }));
  };

  if (mode === 'company') {
    return (
      <section aria-label={t('jobBoard.spontaneous.badge')} className="space-y-3" data-testid="spontaneous-company-section">
        {matches.map((channel) => (
          <SpontaneousApplicationCard key={channel.id} channel={channel} offerAvailable={offerAvailable && Boolean(onApply)} onApply={apply} />
        ))}
      </section>
    );
  }

  const shown = matches.slice(0, visible);
  return (
    <section className="space-y-3" data-testid="spontaneous-search-section">
      <button
        type="button"
        onClick={() => { setFilterOn((previous) => !previous); setVisible(SEARCH_PAGE_SIZE); }}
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
            <SpontaneousApplicationCard key={channel.id} channel={channel} offerAvailable={offerAvailable && Boolean(onApply)} onApply={apply} />
          ))}
          {matches.length > shown.length && (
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
