// The files a candidate sent by e-mail, on the review page and in the owner's panel
// (components/community/AssistedApplicationReceivedFiles.tsx). Files and names are invented.
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import type { MissedFileReason, ReviewReceivedFiles } from '@/services/assistedApplicationReceivedFiles';

vi.mock('@/services/i18n', async () => {
  const { default: words } = await import('../services/locales/it-core');
  return {
    useTranslation: () => ({
      t: (key: string, vars: Record<string, string> = {}) => Object.entries(vars)
        .reduce((text, [name, value]) => text.replaceAll(`{${name}}`, value), (words as Record<string, string>)[key] || key),
    }),
  };
});

const { AssistedApplicationReceivedFiles } = await import('@/components/community/AssistedApplicationReceivedFiles');
const { AssistedApplicationReceivedFilesPanel } = await import('@/components/pages/AssistedApplicationReceivedFilesPanel');

const file = (id: string, name: string, extra = {}) => ({
  id, name, size: 2048, detectedType: 'pdf', receivedAt: 1_798_800_000_000, looksLikeCv: false, tooLarge: false, url: `https://signed.example/${id}`, ...extra,
});
const received = (extra: Partial<ReviewReceivedFiles> = {}): ReviewReceivedFiles => ({
  files: [file('a', 'scan.pdf')], missed: [], canUse: true,
  documents: [{ id: 'diploma', label: 'Diploma', missing: true }, { id: 'permesso', label: 'Permesso', missing: true }], ...extra,
});
const show = (value: ReviewReceivedFiles) => {
  const onUse = vi.fn(async () => true);
  const onRemove = vi.fn(async () => true);
  render(<AssistedApplicationReceivedFiles received={value} disabled={false} onUse={onUse} onRemove={onRemove} />);
  return { onUse, onRemove };
};

describe('on the review page', () => {
  it('asks which document a file is, and uses it only once the candidate chose', () => {
    const { onUse, onRemove } = show(received());
    expect(screen.getByRole('link', { name: 'Apri scan.pdf' })).toHaveAttribute('href', 'https://signed.example/a');
    const use = screen.getByRole('button', { name: 'Usa scan.pdf' });
    expect(use).toBeDisabled();
    fireEvent.change(screen.getByLabelText('A che documento corrisponde scan.pdf?'), { target: { value: 'permesso' } });
    fireEvent.click(use);
    expect(onUse).toHaveBeenCalledWith('a', 'permesso');
    fireEvent.click(screen.getByRole('button', { name: 'scan.pdf: non serve, elimina' }));
    expect(onRemove).toHaveBeenCalledWith('a');
  });

  it('proposes the only document missing, but never for a CV', () => {
    show(received({
      files: [file('a', 'scan.pdf'), file('b', 'CV.pdf', { looksLikeCv: true })],
      documents: [{ id: 'diploma', label: 'Diploma', missing: true }, { id: 'permesso', label: 'Permesso', missing: false }],
    }));
    expect(screen.getByLabelText('A che documento corrisponde scan.pdf?')).toHaveValue('diploma');
    expect(screen.getByLabelText('A che documento corrisponde CV.pdf?')).toHaveValue('');
    expect(screen.getByText(/non lo sostituisce/)).toBeInTheDocument();
    expect(screen.getAllByRole('option', { name: 'Permesso (già dato)' })).toHaveLength(2);
  });

  it('with nothing to ask it says so, and while the application is not theirs to check it only lists', () => {
    show(received({ documents: [] }));
    expect(screen.getByText(/non devi fare nulla/)).toBeInTheDocument();
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(screen.getByRole('button', { name: 'scan.pdf: non serve, elimina' })).toBeInTheDocument();
  });

  it('shows nothing to press where nothing can be done', () => {
    show(received({ canUse: false, documents: [] }));
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByText(/quando la candidatura sarà pronta/)).toBeInTheDocument();
  });

  it('says that a file too large is kept, and does not offer to use it', () => {
    show(received({ files: [file('a', 'scan.pdf', { tooLarge: true })] }));
    expect(screen.getByText(/conservato, ma supera i 20 MB/)).toBeInTheDocument();
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(screen.getByRole('button', { name: 'scan.pdf: non serve, elimina' })).toBeInTheDocument();
  });

  it('names every file that did not arrive, and why', async () => {
    const reasons: MissedFileReason[] = ['program', 'empty', 'storage_failed', 'message_too_large', 'too_many'];
    const { onRemove } = show(received({ files: [], missed: reasons.map((reason) => ({ id: reason, name: 'x.pdf', size: 1, reason, at: null })) }));
    const note = screen.getByRole('status');
    expect(note).toHaveTextContent('caricali da questa pagina');
    expect(note.textContent).not.toMatch(/jobBoard|\{/);
    expect(screen.getByRole('region', { name: 'Questi file mandati per email non sono arrivati' })).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole('button', { name: 'Ho capito' })[0]);
    expect(onRemove).toHaveBeenCalledWith('program');
  });

  it('has every text in the four languages', async () => {
    const keysOf = async (locale: string) => Object.keys((await import(`../services/locales/${locale}-core.ts`)).default)
      .filter((key) => key.startsWith('jobBoard.assisted.review.received.')).sort();
    const italian = await keysOf('it');
    expect(italian).toHaveLength(23);
    for (const locale of ['en', 'de', 'fr']) expect(await keysOf(locale)).toEqual(italian);
  });
});

describe('in the owner\'s panel', () => {
  it('says what became of each file', () => {
    render(<AssistedApplicationReceivedFilesPanel received={{
      files: [
        { ...file('a', 'scan.pdf'), status: 'waiting' }, { ...file('b', 'Diploma.pdf', { url: null }), status: 'document', documentLabel: 'Diploma' },
        { ...file('c', 'CV nuovo.pdf', { looksLikeCv: true }), status: 'waiting' }, { ...file('d', 'foto.jpg', { url: null }), status: 'removed' },
        { ...file('e', 'CV.pdf'), status: 'previous_cv' }, { ...file('f', 'libro.pdf', { tooLarge: true }), status: 'waiting' },
      ],
      missed: [{ id: 'm', name: '', size: 0, reason: 'message_too_large', at: null, dismissed: true }],
    }} />);
    const panel = screen.getByRole('region', { name: 'File arrivati per email' });
    expect(panel).toHaveTextContent('usato per «Diploma»');
    expect(panel).toHaveTextContent('non ha sostituito quello dell’ordine');
    expect(panel).toHaveTextContent('il candidato ha detto che non serve');
    expect(panel).toHaveTextContent('CV di prima: non si leggeva');
    expect(panel).toHaveTextContent('Troppo grande per partire');
    expect(panel).toHaveTextContent('Non arrivato: allegati');
    expect(screen.getAllByRole('link')).toHaveLength(4);
  });
});
