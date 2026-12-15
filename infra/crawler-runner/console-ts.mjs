// Diagnosi dei tempi di un crawler (opt-in, CRAWLER_RUNNER_LOG_TS=1): prefissa ogni riga di
// console.log/info/warn/error/debug con i secondi trascorsi dall'avvio del processo, `[+123.4s]`.
// Serve a vedere DOVE vanno i minuti di un membro (elenco, dettagli, attese, retry) senza toccare il
// codice del crawler: i log dei membri non hanno timestamp (C3, `coop`, 178 minuti senza una riga di tempo).
// Si carica con `node --import`, come fs-trace.mjs; spento di default.
const started = Date.now();
const stamp = () => `[+${((Date.now() - started) / 1000).toFixed(1)}s]`;
for (const method of ['log', 'info', 'warn', 'error', 'debug']) {
  const original = console[method].bind(console);
  console[method] = (...args) => {
    if (typeof args[0] === 'string') original(`${stamp()} ${args[0]}`, ...args.slice(1));
    else original(stamp(), ...args);
  };
}
