import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { directRules, matchBlock } from './helpers/firestoreRulesBlock';
import { MAX_UPLOAD_BYTES, uploadContentType } from '../services/uploadedFile';
import { ASSISTED_APPLICATION_CONSENT_VERSIONS, hasAssistedApplicationConsent } from '../functions/src/assistedApplicationConstants.js';

const repoRoot = resolve(fileURLToPath(new URL('..', import.meta.url)));
const uploadSource = readFileSync(resolve(repoRoot, 'components/community/AssistedApplicationUpload.tsx'), 'utf8');
const storageSource = readFileSync(resolve(repoRoot, 'services/uploadedFile.ts'), 'utf8');
const firestoreRules = readFileSync(resolve(repoRoot, 'firestore.rules'), 'utf8');
const storageRules = readFileSync(resolve(repoRoot, 'storage.rules'), 'utf8');

describe('assisted application post-payment upload', () => {
  it('keeps the browser flow consent-first and never requests a download URL', () => {
    expect(uploadSource).toContain("useState(false)");
    expect(uploadSource).toContain('!isAssistedApplicationOrderActive(order)');
    expect(uploadSource).toContain("consentVersion: ASSISTED_APPLICATION_CONSENT_VERSION");
    expect(uploadSource).toContain("trackAssistedApplicationEvent('consent_confirmed'");
    expect(uploadSource).toContain("trackAssistedApplicationEvent('cv_upload_started'");
    expect(uploadSource).toContain("submissionStatus: 'ready_for_manual_submission'");
    expect(uploadSource).toContain('submittedAt:');
    expect(uploadSource).toContain('sendToStorage(');
    expect(uploadSource).toContain('assisted-application-uploads/${orderId}/');
    expect(storageSource).toContain('uploadBytes(');
    for (const source of [uploadSource, storageSource]) expect(source).not.toContain('getDownloadURL');
    expect(uploadSource).toContain('MAX_PAYMENT_POLL_INTERVAL_MS');
    expect(uploadSource).toContain('Math.min(pollDelayMs * 2, MAX_PAYMENT_POLL_INTERVAL_MS)');
    expect(uploadSource).not.toContain('MAX_PAYMENT_POLLS');
    expect(uploadSource).toContain('consentPersisted');
    expect(uploadSource).toContain('disabled={consentSaving || uploading || submitBusy}');
    expect(uploadSource).toContain('cvUploadedAt: firestoreModule.serverTimestamp()');
    expect(uploadSource).toContain('await updateOrder({');
    expect(uploadSource).toContain('<details');
    expect(uploadSource).toContain('const cvPickerDisabled = !consentPersisted || (Boolean(cvStorageKey) && !needsAnotherCv)');
  });

  it('does not attribute legacy orders with no stored copy arm to the control arm', () => {
    expect(uploadSource).toContain('const copyVariant = normalizeAssistedApplicationCopyVariant(order?.copyVariant);');
    expect(uploadSource).toContain('...(copyVariant ? { copy_variant: copyVariant } : {}),');
  });

  it('allows only the server to create/pay an order and freezes payment identity for clients', () => {
    const block = directRules(matchBlock(firestoreRules, 'match /assisted_applications/{orderId}'));

    expect(block).toContain('allow get:');
    expect(block).toContain('allow list: if false;');
    expect(block).toContain('allow create: if false;');
    expect(block).toContain('isAssistedApplicationOrderActive(resource.data)');
    expect(block).toContain('request.resource.data.paymentStatus == resource.data.paymentStatus');
    expect(block).toContain("'consentVersion', 'consentedAt'");
    expect(block).toContain("'submittedAt'");
    expect(block).toContain("'cvUploadedAt'");
    expect(block).toContain('request.resource.data.cvUploadedAt is timestamp');
    expect(block).toContain('request.resource.data.cvStorageKey == resource.data.cvStorageKey');
    expect(block).toContain("request.resource.data.consentVersion in ['assisted-application-v1', 'assisted-application-v2', 'assisted-application-v3']");
    expect(block).toContain('allow delete: if false;');
  });

  it('gates Storage creation on the owner, paid state and timestamped mandate, with reads denied', () => {
    const block = directRules(matchBlock(storageRules, 'match /assisted-application-uploads/{orderId}/{file}'));

    expect(block).toContain('request.auth != null');
    expect(block).toContain('assistedApplicationOrderActive(orderId)');
    expect(block).toContain(".data.consentVersion in ['assisted-application-v1', 'assisted-application-v2', 'assisted-application-v3']");
    expect(block).toContain('.data.consentedAt is timestamp');
    expect(block).toContain('allow read: if false;');
    expect(block).toContain('allow update, delete: if false;');
    expect(block).toContain('keepableFile()');
  });

  // Owner rule of 2027-01-01: a file a person gives us is always taken, in any format.
  it('takes any file up to the limit of the page, and nothing a browser could open as a web page', () => {
    const rule = /function keepableFile\(\) \{([\s\S]*?)\n {4}\}/.exec(storageRules)![1];
    expect(rule).toContain('request.resource.size > 0');
    expect(rule).toContain(`request.resource.size <= ${MAX_UPLOAD_BYTES / (1024 * 1024)} * 1024 * 1024`);
    const types = new RegExp(/contentType\.matches\('([^']+)'\)/.exec(rule)![1]);
    // Whatever the person chose, the page sends it under a type the rules take.
    const chosen: Array<[string, string]> = [
      ['cv.pdf', 'application/pdf'], ['cv.docx', ''], ['CV.DOC', 'application/msword'], ['cv.odt', ''], ['cv.rtf', 'text/rtf'], ['cv.txt', 'text/plain'],
      ['cv.pages', 'application/vnd.apple.pages'], ['foglio.xlsx', ''], ['IMG_1.HEIC', ''], ['foto.webp', 'image/webp'], ['foto.jpg', 'image/jpeg'],
      ['scan.tiff', 'image/tiff'], ['senza estensione', ''], ['firmato.p7m', 'application/pkcs7-mime'], ['pagina.html', 'text/html'], ['logo.svg', 'image/svg+xml'],
    ];
    for (const [name, type] of chosen) expect(uploadContentType(new File(['x'], name, { type })), name).toMatch(types);
    expect(uploadContentType(new File(['x'], 'pagina.html', { type: 'text/html' }))).toBe('application/octet-stream');
    expect(uploadContentType(new File(['x'], 'logo.svg', { type: 'image/svg+xml' }))).toBe('application/octet-stream');
    for (const type of ['text/html', 'image/svg+xml', 'application/xhtml+xml', 'text/javascript']) expect(type).not.toMatch(types);
    // Every folder a CV is uploaded to has the one rule.
    for (const path of ['cv-uploads/{jobId}', 'assisted-application-uploads/{orderId}']) {
      expect(directRules(matchBlock(storageRules, `match /${path}/{file}`)), path).toContain('keepableFile()');
    }
    expect(storageRules.match(/keepableFile\(\)/g)).toHaveLength(5);
    expect(storageRules).not.toContain('5 * 1024 * 1024');
  });

  it('takes a second CV only while the automation waits for one', () => {
    const block = directRules(matchBlock(firestoreRules, 'match /assisted_applications/{orderId}'));
    expect(block.match(/resource\.data\.cvStorageKey == null \|\| resource\.data\.get\('automationNeedsCv', false\) == true/g)).toHaveLength(2);
    // The flag is the server's: the candidate cannot give themselves a second CV by writing it. One way to write, and
    // the fields it may change are these alone.
    expect(block.match(/allow [^;:]*/g)!.map((rule) => rule.trim())).toEqual(['allow get', 'allow list', 'allow create', 'allow update', 'allow delete']);
    for (const closed of ['list', 'create', 'delete']) expect(block).toMatch(new RegExp(`allow ${closed}: if false;`));
    const changed = /request\.resource\.data\.diff\(resource\.data\)\.affectedKeys\(\)\.hasOnly\(\[([^\]]*)\]\)/.exec(block)![1];
    expect(changed.match(/'(\w+)'/g)!.map((field) => field.slice(1, -1)).sort()).toEqual([
      'applicantEmail', 'applicantName', 'applicantPhone', 'candidateFacts', 'candidateLinks', 'consentVersion', 'consentedAt', 'coverLetterStorageKey',
      'cvFileName', 'cvStorageKey', 'cvUploadedAt', 'submissionStatus', 'submittedAt', 'updatedAt',
    ]);
    // Rules add up: no other one reaches an order (the one wildcard of the file stops at a collection of its own).
    expect(firestoreRules.match(/match \/assisted_applications\/\{\w+\} \{/g)).toHaveLength(1);
    expect(firestoreRules.match(/match \/\S*=\*\*\}\S*/g)).toEqual(['match /{path=**}/alerts/{alertId}']);
  });

  // Review of #10633: an order consented under v1 must not be asked again (the rules forbid rewriting the version).
  it('honours every mandate version the rules accept, and only those', () => {
    const versions = `[${ASSISTED_APPLICATION_CONSENT_VERSIONS.map((version) => `'${version}'`).join(', ')}]`;
    expect(firestoreRules).toContain(`request.resource.data.consentVersion in ${versions}`);
    expect(storageRules).toContain(`.data.consentVersion in ${versions}`);
    expect(hasAssistedApplicationConsent({ consentVersion: 'assisted-application-v1', consentedAt: { seconds: 1 } })).toBe(true);
    expect(hasAssistedApplicationConsent({ consentVersion: 'assisted-application-v2', consentedAt: { seconds: 1 } })).toBe(true);
    // v3 (owner decision 2026-11-11): the express request to start at once and the acknowledgement of Terms 6.5.
    expect(hasAssistedApplicationConsent({ consentVersion: 'assisted-application-v3', consentedAt: { seconds: 1 } })).toBe(true);
    expect(hasAssistedApplicationConsent({ consentVersion: 'assisted-application-v2', consentedAt: null })).toBe(false);
    expect(hasAssistedApplicationConsent({ consentVersion: 'assisted-application-v0', consentedAt: { seconds: 1 } })).toBe(false);
  });
});
