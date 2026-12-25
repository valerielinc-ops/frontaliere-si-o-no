import { parentPort } from 'node:worker_threads';

/** The thread side of `serviceThread.ts`: answer every request with `handle`. */
export function serveRequests(handle) {
  if (!parentPort) throw new Error('serveRequests must run in a worker thread');
  parentPort.on('message', async ({ id, request }) => {
    try {
      parentPort.postMessage({ id, result: await handle(request) });
    } catch (error) {
      parentPort.postMessage({ id, error: error instanceof Error ? error.message : String(error) });
    }
  });
}
