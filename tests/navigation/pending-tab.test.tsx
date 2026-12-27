import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { PendingTab } from '@/components/navigation/PendingTab';
import type { ActiveTab } from '@/services/router';

const bar = (activeTab: ActiveTab) => (
  <PendingTab activeTab={activeTab}>{(shownTab, press) => (
    <>
      <output>{shownTab}</output>
      <button type="button" onClick={() => press('vita')}>vita</button>
    </>
  )}</PendingTab>
);

afterEach(cleanup);

describe('PendingTab', () => {
  it('shows the tapped section, then follows the real one', () => {
    const { rerender } = render(bar('calculator'));
    expect(screen.getByRole('status')).toHaveTextContent('calculator');

    fireEvent.click(screen.getByRole('button', { name: 'vita' }));
    expect(screen.getByRole('status')).toHaveTextContent('vita');

    // The app went somewhere else (back button, a link): the real section wins.
    rerender(bar('fisco'));
    expect(screen.getByRole('status')).toHaveTextContent('fisco');
    rerender(bar('calculator'));
    expect(screen.getByRole('status')).toHaveTextContent('calculator');
  });
});
