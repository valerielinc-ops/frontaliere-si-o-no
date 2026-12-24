import { useEffect, useSyncExternalStore, type ReactNode } from 'react';
import { Menu, X } from 'lucide-react';

/**
 * Whether the phone menu is open. It lives here and not in the state of App:
 * there, opening the menu re-rendered the whole page under it, job board
 * included (a tap cost 200ms on /cerca-lavoro-ticino/, CPU 6x).
 */
let open = false;
const listeners = new Set<() => void>();

export function setMobileMenuOpen(next: boolean): void {
  if (open === next) return;
  open = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

const useMobileMenuOpen = (): boolean => useSyncExternalStore(subscribe, () => open, () => false);

/** Hamburger of the header — phones only. */
export function MobileMenuButton() {
  const isOpen = useMobileMenuOpen();
  return (
    <button
      onClick={() => setMobileMenuOpen(!isOpen)}
      className="md:hidden p-2 rounded-xl text-muted hover:bg-surface-raised transition-colors shrink-0 min-w-[44px] min-h-[44px] flex items-center justify-center"
      aria-label={isOpen ? 'Chiudi menu' : 'Apri menu'}
      aria-expanded={isOpen}
    >
      {isOpen ? <X size={20} /> : <Menu size={20} />}
    </button>
  );
}

/** Drawer under the header. `children` is called only while the menu is open. */
export function MobileMenuPanel({ children }: { children: () => ReactNode }) {
  const isOpen = useMobileMenuOpen();

  useEffect(() => () => setMobileMenuOpen(false), []);
  useEffect(() => {
    if (!isOpen) return undefined;
    const close = (event: KeyboardEvent) => { if (event.key === 'Escape') setMobileMenuOpen(false); };
    window.addEventListener('keydown', close);
    return () => window.removeEventListener('keydown', close);
  }, [isOpen]);

  return isOpen ? (
    <div className="md:hidden border-t border-edge bg-surface px-4 py-3 animate-slide-down">
      <div className="flex flex-col gap-1">{children()}</div>
    </div>
  ) : null;
}
