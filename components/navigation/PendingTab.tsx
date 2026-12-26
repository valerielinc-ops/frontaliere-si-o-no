import { useLayoutEffect, useState, type ReactNode } from 'react';
import type { ActiveTab } from '@/services/router';

/**
 * Highlights the tapped section of a navigation bar before the section itself
 * is on screen. The state lives here and not in App, so the tap re-renders the
 * bar only; it is dropped as soon as the real section changes.
 */
export function PendingTab({ activeTab, children }: {
  activeTab: ActiveTab;
  children: (shownTab: ActiveTab, press: (tab: ActiveTab) => void) => ReactNode;
}) {
  const [pressed, setPressed] = useState<ActiveTab | null>(null);
  useLayoutEffect(() => setPressed(null), [activeTab]);
  return <>{children(pressed ?? activeTab, setPressed)}</>;
}
