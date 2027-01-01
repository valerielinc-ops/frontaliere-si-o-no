/** The files a candidate sent by e-mail, as the server shows them (functions/src/assistedApplicationReceivedFiles.js). */

export type MissedFileReason = 'program' | 'empty' | 'storage_failed' | 'message_too_large' | 'too_many';

export interface ReceivedFile {
  id: string;
  name: string;
  size: number;
  detectedType: string;
  receivedAt: number | null;
  looksLikeCv: boolean;
  /** More than an application can carry: kept, and not offered for a document. */
  tooLarge: boolean;
  url: string | null;
}

export interface MissedFile {
  id: string;
  name: string;
  size: number;
  reason: MissedFileReason;
  at: number | null;
}

/** On the review page: what still waits for the candidate to say what it is for (`receivedFiles` of the payload). */
export interface ReviewReceivedFiles {
  files: ReceivedFile[];
  missed: MissedFile[];
  /** The documents a file can be given to, the missing ones first. */
  documents: Array<{ id: string; label: string; missing: boolean }>;
  canUse: boolean;
}

/** In the owner's panel: every file with what became of it (`automation.receivedFiles`). */
export interface OwnerReceivedFiles {
  files: Array<ReceivedFile & { status: 'waiting' | 'cv' | 'previous_cv' | 'document' | 'removed'; documentLabel?: string }>;
  missed: Array<MissedFile & { dismissed: boolean }>;
}
