// @vitest-environment jsdom
import { StrictMode } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { config, track } = vi.hoisted(() => ({ config: vi.fn(), track: vi.fn() }));
vi.mock('@/services/firebase', () => ({ fetchAndActivate: async () => true, getPublicConfigValue: config }));
vi.mock('@/services/assistedApplicationExperiment', () => ({ trackAssistedApplicationExitQuestion: track }));
vi.mock('@/services/i18n', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

import { AssistedApplicationExitQuestion } from '@/components/community/AssistedApplicationExitQuestion';

const title = 'jobBoard.assisted.exitQuestion.title';

beforeEach(() => {
  window.localStorage.clear();
  config.mockReset().mockResolvedValue('on');
  track.mockClear();
});
afterEach(cleanup);

describe('AssistedApplicationExitQuestion', () => {
  it.each(['off', null])('shows nothing for Remote Config value %s', async (value) => {
    config.mockResolvedValue(value);
    await act(async () => { render(<AssistedApplicationExitQuestion />); });
    expect(config).toHaveBeenCalledWith('ASSISTED_APPLICATION_EXIT_QUESTION');
    expect(screen.queryByText(title)).toBeNull();
    expect(track).not.toHaveBeenCalled();
  });

  it('shows nothing when config fails or storage is blocked', async () => {
    config.mockRejectedValueOnce(new Error('unavailable'));
    const first = render(<AssistedApplicationExitQuestion />);
    await act(async () => {});
    expect(screen.queryByText(title)).toBeNull();
    first.unmount();
    const storage = vi.spyOn(window, 'localStorage', 'get').mockImplementation(() => {
      throw new DOMException('Storage unavailable', 'SecurityError');
    });
    await act(async () => { render(<AssistedApplicationExitQuestion />); });
    storage.mockRestore();
    expect(screen.queryByText(title)).toBeNull();
    expect(track).not.toHaveBeenCalled();
  });

  it('records one impression before any answer and blocks every subsequent mount', async () => {
    const first = render(<StrictMode><AssistedApplicationExitQuestion /></StrictMode>);
    await screen.findByRole('region', { name: title });
    expect(track).toHaveBeenCalledExactlyOnceWith();
    first.unmount();

    await act(async () => { render(<AssistedApplicationExitQuestion />); });
    expect(screen.queryByText(title)).toBeNull();
    expect(track).toHaveBeenCalledTimes(1);
  });

  it('allows only one impression when two surfaces close together', async () => {
    render(<><AssistedApplicationExitQuestion /><AssistedApplicationExitQuestion /></>);
    await screen.findByRole('region', { name: title });
    expect(screen.getAllByRole('region', { name: title })).toHaveLength(1);
    expect(track).toHaveBeenCalledExactlyOnceWith();
  });

  it('leaves the next exit eligible if the first host leaves while config loads', async () => {
    let resolveConfig!: (value: string) => void;
    config.mockImplementationOnce(() => new Promise<string>((resolve) => { resolveConfig = resolve; }));
    const first = render(<AssistedApplicationExitQuestion />);
    await act(async () => {});
    first.unmount();
    await act(async () => { resolveConfig('on'); });
    expect(track).not.toHaveBeenCalled();

    render(<AssistedApplicationExitQuestion />);
    await screen.findByRole('region', { name: title });
    expect(track).toHaveBeenCalledExactlyOnceWith();
  });

  it.each(['price', 'trust', 'self', 'unclear', 'skip'])('sends %s and closes without a form', async (reason) => {
    render(<AssistedApplicationExitQuestion />);
    const question = await screen.findByRole('region', { name: title });
    expect(question.querySelector('input, textarea, form')).toBeNull();
    expect(screen.getAllByRole('button')).toHaveLength(5);

    fireEvent.click(screen.getByRole('button', { name: `jobBoard.assisted.exitQuestion.${reason}` }));
    expect(track.mock.calls).toEqual([[], [reason]]);
    expect(screen.queryByText(title)).toBeNull();
  });
});
