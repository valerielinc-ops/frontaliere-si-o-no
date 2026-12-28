import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useState } from 'react';

import { LinkedInReturnEmailHint } from '@/components/community/LinkedInReturnEmailHint';
import { useLinkedInReturnRecovery } from '@/hooks/useLinkedInReturnRecovery';
import deCore from '@/services/locales/de-core';
import enCore from '@/services/locales/en-core';
import frCore from '@/services/locales/fr-core';
import itCore from '@/services/locales/it-core';

type RecoveryProps = {
 linkedInBusy: boolean;
 emailBusy: boolean;
 authLoading?: boolean;
 hasAccess: boolean;
 clearLinkedInBusy: () => void;
};

function RecoveryHarness(props: RecoveryProps) {
 const returnedWithoutAccess = useLinkedInReturnRecovery(props);
 return (
  <>
   <LinkedInReturnEmailHint visible={returnedWithoutAccess} />
   <span data-testid="email-request">{props.emailBusy ? 'busy' : 'idle'}</span>
  </>
 );
}

function InteractiveRecoveryHarness() {
 const [linkedInBusy, setLinkedInBusy] = useState(false);
 const [hasAccess, setHasAccess] = useState(false);
 const clearLinkedInBusy = () => setLinkedInBusy(false);
 const returnedWithoutAccess = useLinkedInReturnRecovery({
  linkedInBusy,
  emailBusy: false,
  hasAccess,
  clearLinkedInBusy,
 });

 return (
  <>
   <button disabled={linkedInBusy} onClick={() => setLinkedInBusy(true)}>Continue with LinkedIn</button>
   <button onClick={() => setHasAccess(true)}>Complete OAuth callback</button>
   <LinkedInReturnEmailHint visible={returnedWithoutAccess} />
  </>
 );
}

function dispatchPageShow(persisted: boolean) {
 const event = new Event('pageshow');
 Object.defineProperty(event, 'persisted', { value: persisted });
 window.dispatchEvent(event as PageTransitionEvent);
}

function setVisibilityState(value: DocumentVisibilityState) {
 Object.defineProperty(document, 'visibilityState', { configurable: true, value });
}

const surfaceFiles = [
 { file: 'components/community/JobBoard.tsx', hintCount: 2 },
 { file: 'components/community/JobOrphanView.tsx', hintCount: 1 },
 { file: 'components/community/JobExpiredView.tsx', hintCount: 1 },
 { file: 'components/community/JobBridgeView.tsx', hintCount: 1 },
] as const;

let previousVisibilityDescriptor: PropertyDescriptor | undefined;

beforeEach(() => {
 previousVisibilityDescriptor = Object.getOwnPropertyDescriptor(document, 'visibilityState');
});

afterEach(() => {
 cleanup();
 vi.useRealTimers();
 if (previousVisibilityDescriptor) {
  Object.defineProperty(document, 'visibilityState', previousVisibilityDescriptor);
 } else {
  Reflect.deleteProperty(document, 'visibilityState');
 }
});

describe('job gate LinkedIn return recovery', () => {
 it('releases a stale LinkedIn lock immediately after a persisted pageshow', () => {
  render(<InteractiveRecoveryHarness />);
  const linkedInButton = screen.getByRole('button', { name: 'Continue with LinkedIn' });
  fireEvent.click(linkedInButton);
  expect(linkedInButton).toBeDisabled();

  act(() => dispatchPageShow(false));
  expect(linkedInButton).toBeDisabled();
  expect(screen.queryByRole('status')).not.toBeInTheDocument();

  act(() => dispatchPageShow(true));
  expect(linkedInButton).toBeEnabled();
  expect(screen.getByRole('status')).toHaveTextContent('Non sei riuscito a entrare? Scrivi la tua email');
 });

 it('waits one second after visibility returns before unlocking the button', () => {
  vi.useFakeTimers();
  setVisibilityState('hidden');
  const clearLinkedInBusy = vi.fn();
  render(<RecoveryHarness linkedInBusy emailBusy={false} hasAccess={false} clearLinkedInBusy={clearLinkedInBusy} />);

  act(() => document.dispatchEvent(new Event('visibilitychange')));
  setVisibilityState('visible');
  act(() => document.dispatchEvent(new Event('visibilitychange')));

  act(() => { vi.advanceTimersByTime(999); });
  expect(clearLinkedInBusy).not.toHaveBeenCalled();
  expect(screen.queryByRole('status')).not.toBeInTheDocument();

  act(() => { vi.advanceTimersByTime(1); });
  expect(clearLinkedInBusy).toHaveBeenCalledTimes(1);
  expect(screen.getByRole('status')).toHaveTextContent('Non sei riuscito a entrare? Scrivi la tua email');
 });

 it('leaves an email request alone and resumes recovery when that request settles', () => {
  const clearLinkedInBusy = vi.fn();
  const view = render(<RecoveryHarness linkedInBusy emailBusy hasAccess={false} clearLinkedInBusy={clearLinkedInBusy} />);

  act(() => dispatchPageShow(true));
  expect(clearLinkedInBusy).not.toHaveBeenCalled();
  expect(screen.getByTestId('email-request')).toHaveTextContent('busy');
  expect(screen.queryByRole('status')).not.toBeInTheDocument();

  view.rerender(<RecoveryHarness linkedInBusy emailBusy={false} hasAccess={false} clearLinkedInBusy={clearLinkedInBusy} />);
  expect(clearLinkedInBusy).toHaveBeenCalledTimes(1);
  expect(screen.getByTestId('email-request')).toHaveTextContent('idle');
  expect(screen.getByRole('status')).toBeInTheDocument();
 });

 it('waits for an active OAuth callback and keeps a successful callback locked out of recovery', () => {
  const clearLinkedInBusy = vi.fn();
  const view = render(<RecoveryHarness linkedInBusy emailBusy={false} authLoading hasAccess={false} clearLinkedInBusy={clearLinkedInBusy} />);

  act(() => dispatchPageShow(true));
  expect(clearLinkedInBusy).not.toHaveBeenCalled();
  expect(screen.queryByRole('status')).not.toBeInTheDocument();

  view.rerender(<RecoveryHarness linkedInBusy emailBusy={false} authLoading={false} hasAccess clearLinkedInBusy={clearLinkedInBusy} />);
  expect(clearLinkedInBusy).not.toHaveBeenCalled();
  expect(screen.queryByRole('status')).not.toBeInTheDocument();
 });

 it('uses the ratified helper text in all four locales', () => {
  const key = 'jobBoard.linkedinReturnEmailHint';
  expect(itCore[key]).toBe('Non sei riuscito a entrare? Scrivi la tua email');
  expect(enCore[key]).toBe('Couldn’t sign in? Enter your email');
  expect(deCore[key]).toBe('Hat die Anmeldung nicht geklappt? Gib deine E-Mail-Adresse ein');
  expect(frCore[key]).toBe('Vous n’avez pas réussi à vous connecter ? Saisissez votre adresse e-mail');
 });

 it.each(surfaceFiles)('$file uses the shared return flow and email hint', ({ file, hintCount }) => {
  const source = readFileSync(join(process.cwd(), file), 'utf8');
  expect(source.match(/useLinkedInReturnRecovery\(/g)).toHaveLength(1);
  expect(source.match(/<LinkedInReturnEmailHint visible=\{linkedinReturnFailed\} \/>/g)).toHaveLength(hintCount);
 });
});
