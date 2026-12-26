import { useEffect, useState, type MouseEvent } from 'react';
import { Mail, Newspaper, Users } from 'lucide-react';
import { type Locale, getLocale, onLocaleChange, useTranslation, LOCALE_LABELS } from '@/services/i18n';
import { Analytics } from '@/services/analytics';
import { buildPath, type ActiveTab } from '@/services/router';
import { switchSiteLanguage } from '@/services/routerLocaleSwitch';
import { useAvailableLocales } from '@/components/shared/useAvailableLocales';

const ITEM = 'flex items-center gap-3 px-3 py-2.5 min-h-[44px] rounded-xl text-body hover:bg-surface-raised transition-colors w-full text-left no-underline';

/**
 * Phone menu: the pages otherwise reachable only from the bottom of very long
 * pages, and the language.
 */
export function MobileMenuLinks({ onOpenTab }: { onOpenTab: (tab: ActiveTab) => void }) {
  const { t } = useTranslation();
  const locales = useAvailableLocales(true);
  const [current, setCurrent] = useState<Locale>(getLocale());
  useEffect(() => onLocaleChange(setCurrent), []);

  const link = (tab: ActiveTab, label: string, Icon: typeof Mail) => (
    <a
      href={buildPath({ activeTab: tab })}
      onClick={(event: MouseEvent) => {
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        onOpenTab(tab);
      }}
      className={ITEM}
    >
      <Icon size={18} aria-hidden="true" />
      <span className="text-sm font-medium">{label}</span>
    </a>
  );

  return (
    <>
      {link('blog', t('nav.blog'), Newspaper)}
      {link('chi-siamo', t('footer.aboutUs'), Users)}
      {link('contact', t('footer.contactTitle'), Mail)}
      <div role="group" aria-label="Lingua / Language" className="grid grid-cols-2 gap-1 px-1 py-1 border-y border-edge">
        {locales.map((locale) => (
          <button
            key={locale}
            type="button"
            lang={locale}
            aria-pressed={locale === current}
            onClick={() => {
              Analytics.trackSettingsChange('locale', locale);
              void switchSiteLanguage(locale);
            }}
            className={`min-h-[44px] rounded-xl px-2 text-sm font-medium transition-colors ${locale === current ? 'bg-accent-subtle text-link' : 'text-body hover:bg-surface-raised'}`}
          >
            {LOCALE_LABELS[locale].nativeName}
          </button>
        ))}
      </div>
    </>
  );
}
