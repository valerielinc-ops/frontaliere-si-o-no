#!/usr/bin/env node
/**
 * workday-store.mjs — punto d'ingresso storico dei membri `family:"workday"` (il registro e il launcher del Mac
 * lo nominano per percorso). Il fetcher e' ora comune a tutte le famiglie con un gradino lato VM:
 * vedi `page-store.mjs`. Qui resta il solo percorso e la ri-esportazione, cosi' un checkout root che ha gia'
 * il registro vecchio continua a funzionare.
 */
import { pathToFileURL } from 'node:url';
import { realpathSync } from 'node:fs';
import { runCli } from './page-store.mjs';

export * from './page-store.mjs';

if ((() => { try { return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href; } catch { return false; } })()) {
  runCli();
}
