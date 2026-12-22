import { isMissingSocialPublishReservationEntryError } from '../lib/social-publish-reservations.mjs';
import { videoCaption } from './manifest.mjs';
import { VideoApiError } from './http.mjs';
import { dryCanArchive, dryFingerprint } from './ledger.mjs';

export async function recoverDryVideo({ adapter, progress, sha256, fingerprint }) {
  if (!/^[a-f0-9]{64}$/u.test(sha256 ?? '') || !/^[a-f0-9]{64}$/u.test(fingerprint ?? '')) {
    throw new Error('Identità del recupero dry non valida');
  }
  const key = { sha256, fingerprint };
  if (await progress.archived(key)) return { outcome: 'dry-already-archived' };
  const state = await progress.read();
  if ((!state || state.sha256 !== sha256) && await progress.archived(key)) return { outcome: 'dry-already-archived' };
  if (!dryCanArchive(state, sha256) || dryFingerprint(state) !== fingerprint) {
    throw new Error('Checkpoint dry cambiato o non archiviabile');
  }
  const result = await adapter.inspectDryRecovery(state);
  if (result.proof) {
    await progress.update({ proof: result.proof }, state);
    return { outcome: 'dry-reconciled' };
  }
  if (result.archivable !== true) throw new Error('Media dry non archiviabile');
  await progress.archive(key);
  return { outcome: 'dry-archived' };
}

/**
 * Una mutazione con esito incerto resta in Firestore. I passaggi successivi
 * possono leggere la stessa entità nativa, o ripristinare il ledger da una
 * ricevuta durevole. Solo un checkpoint pre-pubblicazione consente di
 * riprendere il media e tentare la prima creazione del post.
 */
export async function publishVideo({
  platform, mode, adapter, progress, previousDry, reservations, readLedger, appendLedger,
  select, download, now, aiLabelMode, requireDryProof = false,
}) {
  if (!['dry', 'live'].includes(mode)) return { outcome: 'off' };
  let state = await progress.read();
  const ledger = mode === 'live' ? await readLedger() : [];
  const nowIso = now.toISOString();

  async function checkpoint(fields, expected) {
    await progress.update(fields, expected ? { ...expected, sha256: state.sha256 } : undefined);
    state = { ...state, ...fields };
  }

  async function complete(proof) {
    await progress.update({ proof }, mode === 'dry' ? { sha256: state.sha256 } : undefined);
    if (mode === 'dry') return { outcome: 'dry', evidence: proof.evidence, mediaId: state.mediaId };
    await reservations.mark(state, proof.publishedAt);
    const row = {
      sha256: state.sha256,
      kind: state.kind,
      day: state.day,
      mediaId: state.mediaId ?? null,
      nativePostId: proof.nativePostId,
      publishedAt: proof.publishedAt,
      evidence: proof.evidence,
    };
    await appendLedger(ledger, row);
    return { outcome: 'live', evidence: row.evidence, nativePostId: row.nativePostId };
  }

  // Un rifiuto certo non lascia nulla da riconciliare: si libera la prenotazione e, se è il contenuto a non
  // andare, lo SHA non si riprova. La decisione si salva per prima: un guasto a metà riparte da qui.
  async function settle() {
    try {
      await reservations.release(state);
    } catch (error) {
      if (!isMissingSocialPublishReservationEntryError(error)) throw error;
    }
    if (state.refused === 'content' && progress.reject) await progress.reject(state.sha256);
    else await progress.remove();
  }

  // La run resta rossa con l'errore del rifiuto: un guasto della chiusura si ripara al giro dopo.
  async function settleRefusal(error) {
    if (mode !== 'live' || !error?.refused) return;
    try {
      await checkpoint({ refused: error.refused });
      await settle();
    } catch {
      console.warn(`${platform}: rifiuto non ancora chiuso, si riprende al prossimo giro`);
    }
  }

  if (mode === 'live' && state?.refused) {
    await settle();
    state = null;
  }

  if (state?.proof && mode === 'live') {
    const persisted = ledger.find((row) => row.sha256 === state.sha256);
    if (!persisted) return complete(state.proof);
    if (persisted.nativePostId !== state.proof.nativePostId) throw new Error('Ricevuta e ledger hanno ID nativi diversi');
    await progress.remove();
    state = null;
  }

  if (state) {
    if (mode === 'dry' && state.proof) {
      return { outcome: 'dry-already-done', evidence: state.proof.evidence, mediaId: state.mediaId };
    }
    if (mode === 'live' && state.mode === 'live' && !state.nativePostId && adapter.resumePending) {
      return complete(await adapter.resumePending({ ...state, checkpoint, download }));
    }
    // Una ricevuta nativa, un invio già avviato o un record legacy
    // consentono soltanto la riconciliazione in lettura.
    if (mode !== 'live' || state.stage !== 'media-preparation' || state.nativePostId) {
      return complete(await adapter.reconcile(state));
    }

    // La fase salvata attesta che il POST pubblico non è ancora partito.
    // Riprendi l'ID esistente senza selezione, prenotazione o nuova sessione.
    if (state.mode !== 'live' || !state.mediaId || !adapter.resumeMediaPreparation) {
      throw new Error('Checkpoint pre-pubblicazione video non riprendibile');
    }
    let resumed;
    try {
      resumed = await adapter.resumeMediaPreparation({ ...state, checkpoint, download, now });
    } catch (error) {
      await settleRefusal(error);
      throw error;
    }
    return complete(resumed);
  }

  const seen = new Set([...(await progress.excluded?.() ?? []), ...ledger.map((row) => row.sha256)]);
  if (mode === 'live') {
    const dry = await previousDry.read();
    if ((requireDryProof || dry) && !dry?.proof) throw new Error('Bozza video in attesa di riconciliazione');
    if (dry) seen.add(dry.sha256);
  }
  const manifest = await select(seen);
  if (!manifest || seen.has(manifest.video.sha256)) return { outcome: 'no-fresh-video' };
  const caption = adapter.caption ? adapter.caption(manifest, aiLabelMode) : videoCaption(platform, manifest, aiLabelMode);
  const bytes = await download(manifest.video);
  const candidate = { mode, sha256: manifest.video.sha256, day: manifest.slotDay, kind: manifest.kind, startedAt: nowIso };

  if (mode === 'live') {
    const reservation = await reservations.claim(candidate);
    if (!reservation.allowed) {
      if (['already-reserved', 'pending-publish-reconciliation'].includes(reservation.reason)) {
        throw new Error('Prenotazione video in attesa di riconciliazione');
      }
      return { outcome: reservation.reason };
    }
  }

  // Conserva l'intento prima della prima chiamata nativa, anche quando il
  // servizio non restituisce un ID dopo aver accettato la richiesta.
  await progress.begin(candidate);
  state = candidate;
  let proof;
  try {
    proof = await adapter.create({
      mode, bytes, caption, now, checkpoint, video: manifest.video,
    });
  } catch (error) {
    if (mode === 'live' && error?.refused) {
      await settleRefusal(error);
    } else if (error instanceof VideoApiError && !error.ambiguous && !state.mediaId) {
      if (mode === 'live') await reservations.release(state);
      await progress.remove();
    }
    throw error;
  }
  return complete(proof);
}
