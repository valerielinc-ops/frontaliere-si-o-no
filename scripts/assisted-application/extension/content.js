/**
 * Compila candidatura — runs in the portal tab the extension opened for an
 * order (background.js injects filler.js, then this file). On every settled
 * page: refuse the optional cookies, start the application from the posting,
 * fill what the kit answers, press the portal's own "next", and stop on the
 * last page with the send button highlighted. Valerie's click sends it; the
 * portal's confirmation is reported to the owner queue, which marks the
 * order as sent. Nothing is ever typed that the kit does not hold.
 */
(function () {
  'use strict';
  if (window.__compilaCandidatura) return;
  window.__compilaCandidatura = true;
  const F = globalThis.CompilaCandidatura;
  if (!F) return;
  const isTop = window === window.top;
  // Steps a whole application may take, and one page's attempts at moving on.
  const MAX_ADVANCES = 40;
  const state = { kit: null, busy: false, stopped: false, done: false, sawForm: false, sawFinal: false, submittedRetryAt: 0, reportAttempt: 0, advances: 0, lastAdvance: '', lastAdvanceAt: 0, started: '',
    // Portal account (registration, sign-in, link or code): see accountTick().
    account: null, accountAt: 0, accountRetryAt: 0, accountError: '', accountStep: '', accountHost: '',
    verifyCheckAt: 0, verifyStartedAt: 0, usedMessage: '', codeSentAt: 0, signInClaimed: false, told: new Set(),
    // Files of the candidate a field did not take: shown until the send, also on the next pages.
    filesLeft: [] };
  const attempts = new WeakMap();
  const uploaded = new Set();
  const files = {};
  let timer = null;

  const send = (message) => chrome.runtime.sendMessage(message).catch(() => null);
  let ticker = null;
  const report = (status, detail = '') => send({ type: 'status', status, detail: String(detail).slice(0, 300),
    ...(status === 'submitted' ? { requestId: `${Date.now()}-${++state.reportAttempt}` } : {}) });

  /** The Files of a document: the CV or the letter, a requested document's files (extra_N), or all of them (extra_all). */
  async function getFiles(which) {
    const extras = state.kit?.documents?.extra || [];
    const slots = which === 'extra_all' ? extras : extras.filter((item) => item.slot === which);
    if (!String(which).startsWith('extra_')) return [await getFile(which)].filter(Boolean);
    const out = [];
    for (const item of slots) {
      for (let index = 0; index < (item.files || []).length; index += 1) {
        const file = await getFile(`${item.slot}#${index}`);
        if (file) out.push(file);
      }
    }
    return out;
  }

  async function getFile(which) {
    if (files[which]) return files[which];
    const response = await send({ type: 'fetch-document', which });
    if (!response?.ok) return null;
    const bytes = Uint8Array.from(atob(response.base64), (char) => char.charCodeAt(0));
    files[which] = new File([bytes], response.fileName, { type: response.contentType || 'application/pdf' });
    return files[which];
  }

  async function noteFilesLeft(labels = []) {
    const fresh = labels.filter((label) => !state.filesLeft.includes(label));
    if (!fresh.length) return;
    state.filesLeft.push(...fresh);
    await send({ type: 'mark', filesLeft: state.filesLeft });
  }

  // ---- The status box (top frame only, in its own shadow root) --------------
  const box = isTop ? createBox() : null;
  function createBox() {
    const host = document.createElement('div');
    host.setAttribute('data-compila-candidatura', '');
    host.style.cssText = 'position:fixed;right:16px;bottom:16px;z-index:2147483647;';
    const shadow = host.attachShadow({ mode: 'closed' });
    shadow.innerHTML = `
      <style>
        .card{font:13px/1.45 -apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;background:#0f172a;color:#e2e8f0;border-radius:12px;padding:12px 14px;width:300px;box-shadow:0 8px 30px rgba(0,0,0,.35)}
        .title{font-weight:800;color:#fff}.job{color:#94a3b8;font-size:12px;margin-top:2px}
        .status{margin-top:8px}.status.ok{color:#86efac}.status.warn{color:#fdba74}
        ul{margin:6px 0 0;padding-left:16px}li{margin:2px 0}
        button{margin-top:8px;font:inherit;background:#334155;color:#fff;border:0;border-radius:8px;padding:5px 10px;cursor:pointer}
      </style>
      <div class="card" role="status" aria-live="polite">
        <div class="title">Compila candidatura</div>
        <div class="job"></div>
        <div class="status">Preparo la compilazione…</div>
        <ul hidden></ul>
        <button type="button" class="stop">Ferma</button>
      </div>`;
    shadow.querySelector('.stop').addEventListener('click', () => {
      state.stopped = true;
      show('Compilazione fermata: continua tu sul portale.', 'warn');
    });
    (document.body || document.documentElement).appendChild(host);
    return shadow;
  }
  function show(text, tone = '', items = []) {
    if (!box) return;
    const status = box.querySelector('.status');
    status.textContent = text;
    status.className = `status ${tone}`;
    const list = box.querySelector('ul');
    list.hidden = !items.length;
    list.replaceChildren(...items.map((item) => {
      const li = document.createElement('li');
      li.textContent = item;
      return li;
    }));
  }
  function highlight(element) {
    element.style.outline = '4px solid #f97316';
    element.style.outlineOffset = '3px';
    element.scrollIntoView({ block: 'center' });
  }

  /**
   * Valerie's press on the send button, reported at once (before the portal
   * answers): the queue records the round as possibly sent, so no second kit
   * leaves while the outcome is unknown. Only listened to, never stopped or
   * replayed: the click is hers.
   */
  function watchSend(button) {
    if (button.dataset.compilaWatched) return;
    button.dataset.compilaWatched = '1';
    let told = false;
    const tell = () => {
      if (told) return;
      told = true;
      report('clicked');
    };
    button.addEventListener('pointerdown', tell, { capture: true });
    button.addEventListener('keydown', (event) => { if (event.key === 'Enter' || event.key === ' ') tell(); }, { capture: true });
    button.closest('form')?.addEventListener('submit', tell, { capture: true });
  }


  // ---- Portal accounts --------------------------------------------------------
  // A portal that wants an account first (SuccessFactors: Hirslanden, Coop)
  // hides a CAPTCHA behind it. Valerie solves the CAPTCHA and presses «Crea
  // account»; everything else is the extension's: the e-mail is the order's
  // alias, the password is generated and kept by the queue (never shown), and
  // the e-mail the portal sends to the alias (link or one-time code) is fetched
  // from the queue and opened or typed here. Nothing is pressed that sends the
  // application, and no CAPTCHA is touched.
  const ACCOUNT_ERRORS = {
    account_exists_unknown_password: 'Esiste già un account su questo portale per l’alias, ma la password non è nota: usa «Password dimenticata» sul portale (la mail arriva sull’alias) e poi riprova.',
    not_taken_over: 'L’ordine non è più in presa in carico: ricarica la coda.',
    no_alias: 'L’ordine non ha un indirizzo candidature: controlla l’ordine in coda.',
    queue_tab_unavailable: 'Riapri la coda ordini (scheda admin) e riprova: serve per account e password.',
    queue_answer_timeout: 'La coda non risponde: tieni aperta la scheda admin e riprova.',
    ambiguous_account: 'Ci sono due account per questo portale nell’ordine: servono controlli in coda.',
    run_key_missing: 'Chiave di cifratura non disponibile: riprova più tardi.',
  };
  const VERIFY_WAIT_MS = 6 * 60 * 1000;
  const VERIFY_POLL_MS = 8000;

  const request = (action) => send({ type: 'queue-request', action, host: location.hostname });
  const tellOnce = (key, status, detail) => {
    if (state.told.has(key)) return;
    state.told.add(key);
    report(status, detail);
  };

  /** The order's account on this portal (created pending on first use, the same one after). */
  async function accountCredentials() {
    if (state.account && Date.now() - state.accountAt < 10 * 60 * 1000) return state.account;
    if (Date.now() < state.accountRetryAt) return null;
    const response = await request('automationPortalAccount');
    if (!response?.ok || !response.data?.password) {
      state.accountRetryAt = Date.now() + 30_000;
      state.accountError = response?.error || 'errore';
      return null;
    }
    state.account = response.data;
    state.accountAt = Date.now();
    state.accountError = '';
    return state.account;
  }

  async function markStep(step, host) {
    state.accountStep = step;
    state.accountHost = host;
    await send({ type: 'mark', accountStep: step, accountHost: host });
  }

  /** Reports the press of the account form's button (Valerie's click, after the CAPTCHA). */
  function watchAccountSubmit(button) {
    if (button.dataset.compilaWatched) return;
    button.dataset.compilaWatched = '1';
    const tell = () => { void markStep('created', location.hostname); };
    button.addEventListener('pointerdown', tell, { capture: true });
    button.addEventListener('keydown', (event) => { if (event.key === 'Enter' || event.key === ' ') tell(); }, { capture: true });
    button.closest('form')?.addEventListener('submit', tell, { capture: true });
  }

  /** What the alias received for this account, at most every few seconds and for a bounded time. */
  async function accountMail() {
    if (!state.verifyStartedAt) state.verifyStartedAt = Date.now();
    if (Date.now() - state.verifyCheckAt < VERIFY_POLL_MS) return { wait: true };
    state.verifyCheckAt = Date.now();
    const response = await request('automationAccountVerification');
    if (!response?.ok) return { wait: true, error: response?.error || '' };
    return { ...response.data };
  }

  /** Registration and sign-in pages: type the account, leave the CAPTCHA and the button to Valerie. */
  async function accountFormTick(ap) {
    const credentials = await accountCredentials();
    if (!credentials) {
      show(ACCOUNT_ERRORS[state.accountError] || `Account del portale non disponibile (${state.accountError || 'errore'}): crealo tu con l’alias dell’ordine.`, 'warn');
      tellOnce(`account-${state.accountError}`, 'needs', 'account del portale');
      return;
    }
    F.fillAccountPage(ap, credentials);
    // The rest of the page (names, consents) as for any form.
    const result = await F.fillPage(document, state.kit, { getFile, getFiles, attempts, uploaded });
    const canSignIn = (page) => page?.kind === 'sign_in' && !page.captcha && page.submit === ap.submit
      && page.submit?.isConnected && page.email?.value === credentials.email
      && page.passwords.length > 0 && page.passwords.every((field) => field.value === credentials.password);
    if (credentials.verifiedAt && !state.signInClaimed && canSignIn(F.accountPage(document))) {
      const claim = await send({ type: 'claim-account-sign-in' });
      // The claim is committed before pressing. A reload, another frame, or
      // a lost reply cannot cause another automatic attempt.
      state.signInClaimed = claim?.ok === true;
      if (claim?.granted === true && canSignIn(F.accountPage(document))) {
        show('Account già verificato: accedo con l’alias dell’ordine…');
        F.press(ap.submit);
        return;
      }
    }
    if (ap.submit) {
      highlight(ap.submit);
      if (ap.kind === 'create') watchAccountSubmit(ap.submit);
    }
    const button = ap.submit ? `«${F.textOf(ap.submit)}»` : 'il pulsante del modulo';
    const lines = result.missing.map((item) => item.label);
    if (ap.kind === 'create') {
      show(`Account del portale: email dell’alias e password inseriti. ${ap.captcha ? 'Risolvi il CAPTCHA e p' : 'P'}remi ${button}. L’email di verifica la gestisco io.`, 'ok', lines);
    } else {
      show(`Accesso al portale: email dell’alias e password inseriti. Premi ${button}.`, 'ok', lines);
    }
  }

  /** The page that asks for the one-time code the portal mailed to the alias. */
  async function accountCodeTick(ap) {
    const mail = await accountMail();
    if (mail.known === false || mail.verified) {
      show('Il portale chiede un codice di verifica: leggilo dall’email arrivata sull’alias dell’ordine e scrivilo qui.', 'warn');
      return;
    }
    if (mail.code && mail.messageId !== state.usedMessage) {
      F.fillAccountPage(ap, {}, mail.code);
      if (ap.code.value === mail.code) {
        state.usedMessage = mail.messageId;
        state.codeSentAt = Date.now();
        await markStep('code_typed', location.hostname);
        show('Codice di verifica inserito dall’email dell’alias: confermo…');
        if (ap.submit) F.press(ap.submit);
        return;
      }
    }
    if (Date.now() - state.verifyStartedAt > VERIFY_WAIT_MS) {
      show('L’email con il codice non è arrivata sull’alias entro 6 minuti: controlla la casella dell’ordine o richiedi un nuovo codice.', 'warn');
      tellOnce('code-timeout', 'needs', 'codice di verifica non arrivato');
      return;
    }
    show(state.usedMessage ? 'Codice inserito: attendo la conferma del portale (se è rifiutato ne userò uno nuovo appena arriva)…' : 'Attendo l’email con il codice sull’alias dell’ordine…');
  }

  /**
   * «Check your e-mail»: open the link the alias received, on this portal's own site.
   * @returns {Promise<boolean>} whether the account path handled the page (false: the robot's own path, JOIN)
   */
  async function accountLinkTick(onVerifyPage) {
    const mail = await accountMail();
    // No account of this order waiting on this host, and none worked by this tab: the robot's own path (JOIN) via the queue.
    if (mail.known === false || (mail.verified && !state.accountStep)) return false;
    if (mail.verified) {
      show('Email verificata ✓: continua nella scheda del portale appena aperta.', 'ok');
      return true;
    }
    if (mail.url && mail.messageId !== state.usedMessage) {
      state.usedMessage = mail.messageId;
      show('Email di verifica arrivata sull’alias: apro il link…');
      const opened = await send({ type: 'open-verification', orderId: state.kit.orderId, url: mail.url, accountHost: location.hostname });
      if (!opened?.ok) {
        show(`Non riesco ad aprire il link di verifica (${opened?.error || 'errore'}): aprilo dall’email arrivata sull’alias.`, 'warn');
        tellOnce('link-open-failed', 'needs', 'link di verifica');
      }
      return true;
    }
    if (Date.now() - state.verifyStartedAt > VERIFY_WAIT_MS) {
      show('L’email di verifica non è arrivata sull’alias entro 6 minuti: controlla la casella dell’ordine.', 'warn');
      tellOnce('link-timeout', 'needs', 'email di verifica non arrivata');
      return onVerifyPage;
    }
    show('Il portale chiede di verificare l’email dell’alias: apro il link appena arriva…');
    return true;
  }

  /**
   * After the link was opened or the code typed, the first page that is no
   * account step any more shows the portal accepted it: the account is verified.
   */
  async function accountVerifiedTick() {
    if (!['link_opened', 'code_typed'].includes(state.accountStep) || !state.accountHost) return;
    const response = await send({ type: 'queue-request', action: 'automationPortalAccountVerified', host: state.accountHost });
    if (response?.ok) await markStep('done', state.accountHost);
  }

  // ---- The loop ---------------------------------------------------------------
  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(tick, 700);
  }

  async function tick() {
    if (state.busy || state.stopped || state.done || !state.kit) return;
    state.busy = true;
    try {
      const page = F.pageState(document, { sawForm: state.sawForm, channelType: state.kit?.channelType });
      if (page.kind === 'confirmed') {
        // The portal's own success receipt is authoritative. Keep it tied to
        // an application tab so ordinary job-page copy cannot close an order;
        // the final button may have been missed by an earlier extension build.
        if (!state.sawForm && !state.sawFinal) return;
        if (Date.now() < state.submittedRetryAt) return;
        const acknowledged = await report('submitted');
        if (!acknowledged?.ok) {
          state.submittedRetryAt = Date.now() + 10_000;
          show('Il portale conferma l’invio, ma la coda non ha ancora aggiornato l’ordine. Riprovo automaticamente.', 'warn');
          return;
        }
        state.done = true;
        clearInterval(ticker);
        show(`Candidatura inviata ✓ — la coda è aggiornata.${state.filesLeft.length ? ' Questi file non sono entrati nel modulo:' : ''}`, 'ok', state.filesLeft);
        return;
      }
      if (page.kind === 'refused') {
        show('Il portale dice che non ha inviato la candidatura: riprova dal pulsante evidenziato.', 'warn');
        await report('refused');
      }
      if (page.suppressFill) {
        show('Schermata ambigua: non compilo un modulo estraneo. Verifica il portale e aggiorna la coda se l’invio è già avvenuto.', 'warn');
        return;
      }
      const cookies = F.cookieRefusal(document);
      if (cookies && !state.sawForm) F.press(cookies);
      const ap = F.accountPage(document);
      // The page the verification link led to (or the one after the typed code): not an account step any more.
      if (!ap?.code && ap?.kind !== 'create' && page.kind !== 'verify') await accountVerifiedTick();
      if (ap?.code) { await accountCodeTick(ap); return; }
      if (ap) { await accountFormTick(ap); return; }
      // «Crea account» was pressed in this tab: the portal's mail is awaited even when its page is not worded as a verification.
      if (!ap && state.accountStep === 'created' && page.kind === 'unknown' && await accountLinkTick(false)) return;
      if (page.kind === 'verify') {
        // A pending account of this order waits for its mail: the link is opened here.
        if (await accountLinkTick(true)) return;
        // The verification e-mail reaches the order's alias: the queue
        // fetches its link and the extension opens it here. Asked once per page.
        if (state.verifyAsked === location.href) return;
        state.verifyAsked = location.href;
        show('Il portale chiede di verificare l’email dell’alias: apro il link appena arriva…');
        await report('verify-email');
        return;
      }
      if (page.kind === 'posting') {
        if (state.started === location.href) return;
        state.started = location.href;
        show('Apro il modulo di candidatura…');
        // Before the click: a new tab it opens (Coop → SuccessFactors) keeps the order's kit.
        await send({ type: 'mark', startedAt: Date.now(), startUrl: page.start.href || '' });
        F.press(page.start);
        return;
      }
      const result = await F.fillPage(document, state.kit, { getFile, getFiles, attempts, uploaded });
      await noteFilesLeft(result.filesLeft);
      if (result.entries && !state.sawForm) {
        state.sawForm = true;
        await send({ type: 'mark', sawForm: true });
      }
      const after = F.pageState(document, { sawForm: state.sawForm, channelType: state.kit?.channelType });
      if (after.kind === 'final') {
        state.sawFinal = true;
        await send({ type: 'mark', sawFinal: true });
        if (result.missing.length) {
          show('Mancano risposte prima dell’invio:', 'warn', result.missing.map((item) => item.label));
          await report('needs', result.missing.map((item) => item.label).join(' · '));
          return;
        }
        highlight(after.final);
        watchSend(after.final);
        show(`Tutto compilato. ${state.filesLeft.length ? 'Il modulo non ha preso tutti i file: se puoi, allega tu quelli qui sotto. Poi p' : 'P'}remi «${F.textOf(after.final)}» (evidenziato) per inviare.`,
          state.filesLeft.length ? 'warn' : 'ok', state.filesLeft);
        await report('ready');
        return;
      }
      if (result.missing.length) {
        show('Completa questi campi obbligatori:', 'warn', result.missing.map((item) => item.label));
        await report('needs', result.missing.map((item) => item.label).join(' · '));
        return;
      }
      if (after.kind !== 'step') {
        if (result.entries) {
          show(`Non riconosco questa schermata. Controlla i campi compilati (${result.filled.length}) e continua tu.`, 'warn');
        }
        return;
      }
      if (after.nextDisabled) return; // an upload or a choice still settling: the next mutation retries
      // One press per page: the next one waits for the page to change.
      const signature = F.pageSignature(document, state.kit?.channelType);
      if (signature === state.lastAdvance && Date.now() - state.lastAdvanceAt < 8000) return;
      if (state.advances >= MAX_ADVANCES) {
        show('Troppi passaggi: mi fermo, continua tu.', 'warn');
        await report('stuck');
        return;
      }
      state.advances += 1;
      state.lastAdvance = signature;
      state.lastAdvanceAt = Date.now();
      show(`Passaggio ${state.advances}: compilato, vado avanti…`);
      F.press(after.next);
    } catch (error) {
      show(`Errore: ${String(error?.message || error).slice(0, 120)}`, 'warn');
    } finally {
      state.busy = false;
    }
  }

  (async () => {
    const response = await send({ type: 'get-kit' });
    const entry = response?.entry;
    if (!entry?.kit || entry.state === 'submitted') {
      box?.host.remove();
      return;
    }
    state.kit = entry.kit;
    state.sawForm = Boolean(entry.sawForm);
    state.sawFinal = Boolean(entry.sawFinal);
    state.filesLeft = Array.isArray(entry.filesLeft) ? entry.filesLeft : [];
    state.accountStep = entry.accountStep || '';
    state.accountHost = entry.accountHost || '';
    if (box) box.querySelector('.job').textContent = [entry.kit.job?.title, entry.kit.job?.company].filter(Boolean).join(' — ');
    new MutationObserver(schedule).observe(document.documentElement, {
      childList: true, subtree: true, attributes: true, attributeFilter: ['disabled', 'aria-checked', 'aria-disabled', 'data-empty'],
    });
    ticker = setInterval(schedule, 2500);
    schedule();
  })();
})();
