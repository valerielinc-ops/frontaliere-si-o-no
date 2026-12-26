/**
 * Read and parse a JSON response without making a large payload's JSON.parse
 * block the UI thread. Small payloads stay synchronous to avoid worker startup
 * overhead; browsers without workers keep the same correctness path.
 */

const OFF_THREAD_THRESHOLD_BYTES = 256 * 1024;

// Cloning a whole catalogue back in one message blocks the UI thread for about
// half a parse; batches of rows keep every handler short.
const ROWS_PER_MESSAGE = 250;

// The code travels in a blob: a Worker on the CDN asset URL is cross-origin
// (SecurityError), and a blob importing that module is refused by worker-src.
export const JSON_PARSE_WORKER_SOURCE = `
self.onmessage = function (event) {
  try {
    var value = JSON.parse(new TextDecoder().decode(event.data));
    if (!Array.isArray(value)) { self.postMessage({ ok: true, value: value }); return; }
    for (var i = 0; i < value.length; i += ${ROWS_PER_MESSAGE}) self.postMessage({ rows: value.slice(i, i + ${ROWS_PER_MESSAGE}) });
    self.postMessage({ ok: true, rowsDone: true });
  } catch (error) {
    self.postMessage({ ok: false, error: String((error && error.message) || error) });
  }
};`;

interface JsonParseWorkerResult {
  readonly rows?: readonly unknown[];
  readonly ok?: boolean;
  readonly rowsDone?: boolean;
  readonly value?: unknown;
  readonly error?: string;
}

function parseLocally(buffer: ArrayBuffer): unknown {
  return JSON.parse(new TextDecoder().decode(buffer));
}

function parseInWorker(buffer: ArrayBuffer): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let worker: Worker;
    let url = '';
    try {
      url = URL.createObjectURL(new Blob([JSON_PARSE_WORKER_SOURCE], { type: 'text/javascript' }));
      worker = new Worker(url);
    } catch (error: unknown) {
      if (url) URL.revokeObjectURL(url);
      reject(error);
      return;
    }

    const rows: unknown[] = [];
    const finish = (): void => {
      worker.terminate();
      URL.revokeObjectURL(url);
    };
    worker.onmessage = (event: MessageEvent<JsonParseWorkerResult>) => {
      const result = event.data;
      if (result?.rows) {
        for (const row of result.rows) rows.push(row);
        return;
      }
      finish();
      if (result?.ok) {
        resolve(result.rowsDone ? rows : result.value);
      } else {
        reject(new Error(result?.error || 'JSON worker parse failed'));
      }
    };
    worker.onerror = (event: ErrorEvent) => {
      finish();
      reject(event.error instanceof Error ? event.error : new Error(event.message || 'JSON worker failed'));
    };
    // A batch that cannot be deserialised is lost: rowsDone would then resolve
    // a truncated catalogue.
    worker.onmessageerror = () => {
      finish();
      reject(new Error('JSON worker message failed'));
    };

    // Keep the original buffer available for the local fallback if the worker
    // asset is blocked by a CSP or fails to load. The normal path still keeps
    // JSON.parse off the main thread; the duplicate exists only on failure.
    const transferable = buffer.slice(0);
    worker.postMessage(transferable, [transferable]);
  });
}

export async function parseJsonResponse(response: Response): Promise<unknown> {
  const buffer = await response.arrayBuffer();
  if (buffer.byteLength < OFF_THREAD_THRESHOLD_BYTES || typeof Worker === 'undefined') {
    return parseLocally(buffer);
  }

  try {
    return await parseInWorker(buffer);
  } catch {
    return parseLocally(buffer);
  }
}
