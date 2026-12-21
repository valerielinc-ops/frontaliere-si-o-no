import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import AssistedApplicationAutomationPanel from '../components/pages/AssistedApplicationAutomationPanel';

const mocks = vi.hoisted(() => ({ run: vi.fn(async () => ({ ok: true })) }));
vi.mock('@/services/assistedApplicationAdminService', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  runAutomationAdminAction: mocks.run,
}));
vi.mock('@/components/admin/ui/AdminConfirmDialog', () => ({
  useAdminConfirm: () => ({ requestConfirmation: async () => true }),
}));
afterEach(() => { cleanup(); mocks.run.mockClear(); });

describe('postal package prefill', () => {
  it('prefills editable instructions and preserves uploads while keeping sensitive new documents local', async () => {
    const paperOrder = {
      orderId: 'postal_panel_fixture', jobTitle: 'Ruolo di prova', companyName: 'Azienda di prova',
      paymentStatus: 'paid', submissionStatus: 'in_progress', hasCv: true,
      automation: {
        flow: { state: 'owner_review', round: 1, heldBy: ['postal_submission_missing'], history: [], feedback: [], answers: {} },
        draft: {
          round: 1, status: 'ready', channel: { type: 'employer_site' }, checksIt: [], requirements: [],
          matches: [], questions: [], factCheck: { ok: true, unsupported: [], advisories: [] },
          submissionMethod: { method: 'postal' },
          postalSubmissionProposal: {
            recipient: 'Ufficio di prova', address: 'Via delle Nuvole 7', deadline: 'Entro venerdì',
            envelopeMarking: 'Concorso di prova', instructions: '', photoRequested: true,
          },
          uploadedDocumentIds: ['record'],
          requiredDocuments: [
            { id: 'record', label: 'Casier judiciaire' },
            { id: 'health', label: 'Certificat de santé' },
            { id: 'doctor', label: 'Certificato medico' },
          ],
        },
      },
    };
    render(<AssistedApplicationAutomationPanel order={paperOrder as any} user={{ getIdToken: async () => 'token' }} onChanged={vi.fn()} />);
    expect(screen.getByLabelText('Non è un bando solo cartaceo')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Precompila checklist e invio dal bando/ }));
    const recipient = screen.getByLabelText('Destinatario') as HTMLInputElement;
    expect(recipient.value).toBe('Ufficio di prova');
    fireEvent.change(recipient, { target: { value: 'Ufficio concorsi' } });
    expect(recipient.value).toBe('Ufficio concorsi');
    expect((screen.getByLabelText('Istruzioni per preparare e spedire') as HTMLTextAreaElement).value).toContain('busta chiusa');
    fireEvent.click(screen.getByRole('button', { name: /Salva richieste nel portale/ }));
    await waitFor(() => expect(mocks.run).toHaveBeenCalledWith(
      expect.anything(), paperOrder.orderId, 'automationSetRequiredDocuments', {
        documents: [
          expect.objectContaining({ id: 'curriculum_vitae', delivery: 'service' }),
          expect.objectContaining({ id: 'record', delivery: 'upload', localOnly: false }),
          expect.objectContaining({ id: 'health', delivery: 'offline', localOnly: true }),
          expect.objectContaining({ id: 'doctor', delivery: 'offline', localOnly: true }),
          expect.objectContaining({ id: 'passport_photo', delivery: 'offline', localOnly: true }),
        ],
      },
    ));
  });
});
