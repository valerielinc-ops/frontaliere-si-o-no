import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import translations from '../services/locales/it-core';
import type { ReviewDocument } from '../services/assistedApplicationReviewService';

const text = (key: string, params: Record<string, string | number> = {}) => Object.entries(params)
  .reduce((value, [name, replacement]) => value.replaceAll(`{${name}}`, String(replacement)), translations[key] || key);
vi.mock('@/services/i18n', () => ({ useTranslation: () => ({ t: text }) }));

import { AssistedApplicationDocuments } from '../components/community/AssistedApplicationDocuments';

afterEach(cleanup);

describe('requested document verification status', () => {
  it('shows an unknown readable file neutrally instead of a mismatch warning', () => {
    const document: ReviewDocument = {
      id: 'degree', label: 'degree certificates', kind: 'diploma', keywords: [], required: true, quote: '',
      instructions: '', delivery: 'upload', exemptions: [], preparedAt: null, exemption: null,
      files: [{
        id: 'degree.pdf', name: 'degree.pdf', size: 128, detectedType: 'pdf', uploadedAt: 1,
        clientCheck: { verdict: 'unknown', matched: '', version: 5 },
      }],
    };

    render(<AssistedApplicationDocuments
      documents={[document]}
      limits={{ maxBytes: 1024, maxFiles: 5 }}
      disabled={false}
      onUpload={vi.fn(async () => true)}
      onRemove={vi.fn(async () => true)}
    />);

    const status = screen.getByRole('status');
    expect(status).toHaveTextContent(text('jobBoard.assisted.review.documents.check.unknown', { label: document.label }));
    expect(status).toHaveClass('text-subtle');
    expect(status).not.toHaveClass('text-warning');
  });

  it('keeps local-only postal scans in the page and never uploads or checks them', async () => {
    const user = userEvent.setup();
    const document: ReviewDocument = {
      id: 'health', label: 'Health questionnaire', kind: 'other', keywords: [], required: true, quote: '',
      instructions: '', delivery: 'offline', localOnly: true, exemptions: [], preparedAt: null, exemption: null, files: [],
    };
    const onUpload = vi.fn(async () => true);
    const onLocalFilesChange = vi.fn();
    render(<AssistedApplicationDocuments
      documents={[document]}
      limits={{ maxBytes: 1024, maxFiles: 5 }}
      disabled={false}
      onUpload={onUpload}
      onRemove={vi.fn(async () => true)}
      onSetPrepared={vi.fn(async () => true)}
      onSetExemption={vi.fn(async () => true)}
      postalSubmission
      onLocalFilesChange={onLocalFilesChange}
    />);

    const scan = new File(['private health information'], 'health.pdf', { type: 'application/pdf' });
    await user.upload(screen.getByLabelText(translations['jobBoard.assisted.review.documents.selectLocal']), scan);

    expect(onUpload).not.toHaveBeenCalled();
    expect(onLocalFilesChange).toHaveBeenCalledWith(document, [scan]);
    expect(screen.getByText(translations['jobBoard.assisted.review.documents.localOnlyNote'])).toBeInTheDocument();
  });

  it('uploads paper scans without running the content checker', async () => {
    const user = userEvent.setup();
    const document: ReviewDocument = {
      id: 'study', label: 'Study certificates', kind: 'other', keywords: [], required: true, quote: '',
      instructions: '', delivery: 'offline', exemptions: [], preparedAt: null, exemption: null, files: [],
    };
    const onUpload = vi.fn(async () => true);
    render(<AssistedApplicationDocuments
      documents={[document]}
      limits={{ maxBytes: 1024, maxFiles: 5 }}
      disabled={false}
      onUpload={onUpload}
      onRemove={vi.fn(async () => true)}
      onSetPrepared={vi.fn(async () => true)}
      onSetExemption={vi.fn(async () => true)}
      postalSubmission
    />);

    const scan = new File(['scan bytes'], 'certificates.pdf', { type: 'application/pdf' });
    await user.upload(screen.getByLabelText(translations['jobBoard.assisted.review.documents.upload']), scan);

    expect(onUpload).toHaveBeenCalledWith(document, scan, expect.objectContaining({ verdict: 'unreadable', matched: '' }));
  });
});

// Owner rule of 2027-01-01: every chosen file is saved, or named with the reason and what to do.
describe('every chosen file is kept', () => {
  const D = 'jobBoard.assisted.review.documents.';
  const uploadLabel = () => screen.getByLabelText(translations[`${D}upload`]) as HTMLInputElement;
  const saved = (name: string, extra: Record<string, unknown> = {}) => ({
    id: name, name, size: 10, detectedType: 'pdf', uploadedAt: 1, url: null,
    clientCheck: { verdict: 'unreadable', matched: '', version: 99 }, ...extra,
  });
  const asked = (files: unknown[] = [], extra: Record<string, unknown> = {}) => ({
    id: 'degree', label: 'Attestati', kind: 'diploma', keywords: [], required: true, quote: '', instructions: '',
    delivery: 'upload', exemptions: [], preparedAt: null, exemption: null, files, ...extra,
  }) as unknown as ReviewDocument;

  /** The page around the component: a file accepted by `send` is listed, as after a reload. */
  function Page({ send, maxFiles = 15, maxBytes = 1024 * 1024, initial = [], postal = false }: {
    send: (file: File) => Promise<boolean>; maxFiles?: number; maxBytes?: number; initial?: unknown[]; postal?: boolean;
  }) {
    const [files, setFiles] = useState<unknown[]>(initial);
    return (
      <AssistedApplicationDocuments
        documents={[asked(files)]}
        limits={{ maxBytes, maxFiles }}
        disabled={false}
        postalSubmission={postal}
        onUpload={async (_document, file) => {
          const done = await send(file);
          if (done) setFiles((current) => [...current, saved(file.name)]);
          return done;
        }}
        onRemove={async (_document, id) => { setFiles((current) => current.filter((file: any) => file.id !== id)); return true; }}
        onSetPrepared={vi.fn(async () => true)}
        onSetExemption={vi.fn(async () => true)}
      />
    );
  }
  const pdf = (name: string) => new File(['%PDF-1.4 testo'], name, { type: 'application/pdf' });

  it('lets any format be chosen, and sends it as it is', async () => {
    const user = userEvent.setup();
    const send = vi.fn(async () => true);
    render(<Page send={send} />);
    expect(uploadLabel().accept).toBe('');
    const files = [
      new File(['....ftypheic....'], 'IMG_0001.HEIC', { type: 'image/heic' }),
      new File(['PK'], 'lettera.odt'), new File(['{\\rtf1}'], 'nota.rtf'), new File(['testo'], 'nota.txt'), new File(['PK'], 'tesi.pages'),
    ];
    await user.upload(uploadLabel(), files);
    await waitFor(() => expect(send).toHaveBeenCalledTimes(files.length));
    expect(send.mock.calls.map(([file]: any) => file)).toEqual(files);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('says first that the file is saved, then the advice', () => {
    render(<Page send={vi.fn()} initial={[saved('scansione.pdf')]} />);
    const words = screen.getByRole('status').textContent || '';
    expect(words.indexOf(translations[`${D}saved`])).toBe(0);
    expect(words).toContain(text(`${D}check.unreadable`, { label: 'Attestati' }));
    expect(screen.getByRole('status')).not.toHaveClass('text-warning');
  });

  it('goes on after a failed file, names it, and sends it again without choosing it', async () => {
    const user = userEvent.setup();
    let online = false;
    const send = vi.fn(async (file: File) => online || file.name !== 'due.pdf');
    render(<Page send={send} />);
    await user.upload(uploadLabel(), [pdf('uno.pdf'), pdf('due.pdf'), pdf('tre.pdf')]);
    const alert = await screen.findByRole('alert');
    await waitFor(() => expect(send).toHaveBeenCalledTimes(3));
    expect(alert).toHaveTextContent(text('upload.problem.failed', { name: 'due.pdf' }));
    expect(screen.getByText('uno.pdf')).toBeInTheDocument();
    expect(screen.getByText('tre.pdf')).toBeInTheDocument();

    online = true;
    const retry = within(alert).getByRole('button', { name: text('upload.retryFile', { name: 'due.pdf' }) });
    expect(retry).toHaveClass('min-h-[44px]');
    await user.click(retry);
    await screen.findByText('due.pdf');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('keeps one reason for each file: empty, a program, too large', async () => {
    const user = userEvent.setup();
    const send = vi.fn(async () => true);
    render(<Page send={send} maxBytes={64} />);
    await user.upload(uploadLabel(), [
      new File([], 'vuoto.pdf'), new File(['MZ\x90'], 'certificato.exe'), new File(['#!/bin/sh'], 'script'), new File(['x'.repeat(65)], 'enorme.zip'), pdf('buono.pdf'),
    ]);
    const alert = await screen.findByRole('alert');
    await waitFor(() => expect(send).toHaveBeenCalledOnce());
    expect(within(alert).getAllByRole('listitem')).toHaveLength(4);
    expect(alert).toHaveTextContent(text('upload.problem.empty', { name: 'vuoto.pdf' }));
    expect(alert).toHaveTextContent(text('upload.problem.program', { name: 'certificato.exe' }));
    expect(alert).toHaveTextContent(text('upload.problem.program', { name: 'script' }));
    expect(alert).toHaveTextContent('«enorme.zip» supera');
    expect(within(alert).queryByRole('button', { name: /Riprova/ })).toBeNull();
  });

  it('never cuts the files over the number in silence: they wait here for room', async () => {
    const user = userEvent.setup();
    const send = vi.fn(async () => true);
    render(<Page send={send} maxFiles={2} initial={[saved('primo.pdf')]} />);
    await user.upload(uploadLabel(), [pdf('secondo.pdf'), pdf('terzo.pdf')]);
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(text('upload.problem.noRoom', { name: 'terzo.pdf', max: 2 }));
    const retry = () => screen.getByRole('button', { name: text('upload.retryFile', { name: 'terzo.pdf' }) });
    await waitFor(() => expect(screen.getByText('secondo.pdf')).toBeInTheDocument());
    expect(retry()).toBeDisabled();
    await user.click(screen.getAllByRole('button', { name: translations[`${D}remove`] })[0]);
    await waitFor(() => expect(retry()).toBeEnabled());
    await user.click(retry());
    await screen.findByText('terzo.pdf');
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('says which saved file is printed apart, and which photo the portal would refuse', () => {
    const { rerender } = render(<Page key="postal" postal send={vi.fn()} initial={[saved('modulo.docx', { detectedType: 'docx' }), saved('pagina.pdf')]} />);
    const [apart, included] = screen.getAllByRole('status');
    expect(apart).toHaveTextContent(translations[`${D}savedOnly`]);
    expect(apart).toHaveTextContent(translations[`${D}postalSeparate`]);
    expect(included).toHaveTextContent(translations[`${D}postalUploadSaved`]);
    rerender(<Page key="photo" send={vi.fn()} initial={[saved('ritratto.heic', { detectedType: 'heic', portalReady: false })]} />);
    expect(screen.getByRole('status')).toHaveTextContent(translations[`${D}savedOnly`]);
    expect(screen.getByRole('status')).toHaveTextContent(translations[`${D}photoNotReady`]);
  });
});
