import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MobileMenuLinks } from '@/components/navigation/MobileMenuLinks';
import { buildPath } from '@/services/router';

const { switchSiteLanguageMock } = vi.hoisted(() => ({ switchSiteLanguageMock: vi.fn(async () => {}) }));
vi.mock('@/services/routerLocaleSwitch', () => ({ switchSiteLanguage: switchSiteLanguageMock }));

afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe('phone menu links', () => {
  it('reaches news, about and contacts, and switches language', () => {
    const onOpenTab = vi.fn();
    render(<MobileMenuLinks onOpenTab={onOpenTab} />);
    for (const tab of ['blog', 'chi-siamo', 'contact'] as const) {
      const link = document.querySelector(`a[href="${buildPath({ activeTab: tab })}"]`)!;
      expect(link, tab).not.toBeNull();
      fireEvent.click(link);
      expect(onOpenTab).toHaveBeenLastCalledWith(tab);
    }
    expect(screen.getByRole('button', { name: 'Italiano' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'Deutsch' }));
    expect(switchSiteLanguageMock).toHaveBeenCalledWith('de');
  });
});
