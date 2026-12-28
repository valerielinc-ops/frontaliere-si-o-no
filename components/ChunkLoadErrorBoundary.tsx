import React, { Component, type ReactNode } from 'react';
import {
  isModuleLinkSkewMessage,
  clearAssetCaches,
  createPageReloadGuard,
  type PageReloadCancelReason,
  type PageReloadGuard,
  CHUNK_LOAD_ERROR_PATTERN_SOURCE,
} from '@/services/resilientImport';

/**
 * Last-resort boundary for Vite chunk-load failures during render.
 *
 * Defence-in-depth layer that sits ABOVE the regular `ErrorBoundary`:
 * - `index.tsx` listens to `vite:preloadError` and reloads (catches most cases)
 * - `services/lazyRetry.ts` wraps every `React.lazy()` with retry + reload
 * - This boundary catches the residual ~93/30 d render-time chunk errors
 *   that escape both paths (e.g. dynamic import outside `lazy()`, third-party
 *   render path, or a chunk error thrown synchronously from a Suspense child
 *   that the lazyRetry guard already burned its one reload on).
 *
 * Behaviour:
 * 1. If the error matches a chunk-load pattern AND we have not reloaded in
 *    the last 60 s, force a hard reload to pick up the new asset hashes.
 * 2. Otherwise, fall through (`getDerivedStateFromError` returns null) so
 *    the regular `ErrorBoundary` below us renders its full error UI.
 * 3. Between the reload trigger and the actual page swap, render a minimal
 *    Italian fallback so the user never sees a blank white screen.
 *
 * Intentionally narrow scope — does NOT swallow non-chunk errors. The regex
 * is the one place to extend if new chunk-error wording appears in the wild.
 * It also matches LINK-TIME version-skew SyntaxErrors (issue #3097, e.g.
 * "...does not provide an export named 'House'") via the shared
 * isModuleLinkSkewMessage predicate — same stale-deploy root cause, same reload
 * recovery — so a module-graph mismatch that escapes the inner ErrorBoundary
 * still reloads here instead of white-screening.
 */

// Built from the shared CHUNK_LOAD_ERROR_SUBSTRINGS (resilientImport.ts)
// instead of a hand-copied literal — this pattern had drifted from the other
// chunk-load detectors in the codebase (issue #3216 item 1; AGENTS.md
// §Non-Negotiables #6). 'ChunkLoadError' stays as a bare message-content
// alternative (distinct from the `.name === 'ChunkLoadError'` check other
// consumers use) to preserve this boundary's existing behaviour.
const CHUNK_ERROR_PATTERN = new RegExp(`${CHUNK_LOAD_ERROR_PATTERN_SOURCE}|ChunkLoadError`, 'i');
const RELOAD_FLAG = 'fr_chunk_reload_attempted_at';
const RELOAD_COOLDOWN_MS = 60_000;

interface State {
  hasError: boolean;
  reloadHref?: string;
}

interface Props {
  children: ReactNode;
}

export class ChunkLoadErrorBoundary extends Component<Props, State> {
  state: State = { hasError: false };
  private mounted = false;
  private reloadGuard?: PageReloadGuard;
  private pendingRestore?: { error: Error; href: string };

  componentDidMount() {
    this.mounted = true;
    window.addEventListener('pageshow', this.onPageShow);
  }

  componentWillUnmount() {
    this.mounted = false;
    window.removeEventListener('pageshow', this.onPageShow);
    this.pendingRestore = undefined;
    this.reloadGuard?.cancel();
  }

  private onPageShow = (event: PageTransitionEvent) => {
    if (!event.persisted) return;
    const pending = this.pendingRestore;
    this.pendingRestore = undefined;
    if (pending && this.state.hasError && this.state.reloadHref === pending.href
      && window.location.href === pending.href) {
      this.recover(pending.error, pending.href, false);
    }
  };

  // A real componentDidCatch keeps React 19 development from re-throwing a
  // matched error after getDerivedStateFromError chooses the recovery fallback.
  componentDidCatch(error: Error) {
    if (!this.state.reloadHref) return;
    this.pendingRestore = undefined;
    this.recover(error, this.state.reloadHref, true);
  }

  private recover(error: Error, href: string, canRestore: boolean) {
    this.reloadGuard?.cancel();
    const reset = () => {
      if (this.mounted && this.reloadGuard === navigation) {
        this.setState({ hasError: false, reloadHref: undefined });
      }
    };
    const navigation = createPageReloadGuard(href, (reason: PageReloadCancelReason) => {
      if (reason === 'pagehide' && canRestore) {
        this.pendingRestore = { error, href };
      } else {
        reset();
      }
    });
    this.reloadGuard = navigation;
    void clearAssetCaches(error)
      .then(() => navigation.reloadIfCurrent(() => {
        try {
          const last = Number(sessionStorage.getItem(RELOAD_FLAG) ?? '0');
          if (Date.now() - last <= RELOAD_COOLDOWN_MS) return false;
          // Spend the cooldown only when navigation is still on this page and
          // the actual reload is about to run.
          sessionStorage.setItem(RELOAD_FLAG, String(Date.now()));
          return true;
        } catch {
          return false;
        }
      }))
      .then((outcome) => {
        if (outcome === 'blocked') reset();
      })
      .catch(() => {
        navigation.cancel();
        if (!this.pendingRestore) reset();
      });
  }

  static getDerivedStateFromError(error: Error): State | null {
    const message = error?.message ?? '';
    if (!CHUNK_ERROR_PATTERN.test(message) && !isModuleLinkSkewMessage(message)) {
      // Not our concern — let the next boundary handle it.
      return null;
    }
    try {
      const last = Number(sessionStorage.getItem(RELOAD_FLAG) ?? '0');
      if (Date.now() - last > RELOAD_COOLDOWN_MS) {
        // Capture the URL before cache busting starts. A route may change while
        // those requests are being cleared, in which case this reload is stale.
        return { hasError: true, reloadHref: window.location.href };
      }
    } catch {
      // Private mode / disabled storage — fall through to non-error state
      // so the inner ErrorBoundary can render its real error UI.
    }
    return null;
  }

  render(): ReactNode {
    if (this.state.hasError) {
      return (
        <div className="p-8 text-center">
          <p>Aggiornamento del sito in corso&hellip;</p>
        </div>
      );
    }
    return (this as React.Component<Props, State>).props.children;
  }
}
