import type { Worker } from 'node:worker_threads';

/** The part of `Worker` a service thread uses. */
export type ServiceWorker = Pick<Worker, 'on' | 'postMessage' | 'ref' | 'unref' | 'terminate'>;

type Request<Result> = { resolve: (result: Result) => void; reject: (error: Error) => void };

/**
 * One worker thread that answers requests in the order they were sent.
 *
 * Protocol: the thread receives `{ id, request }` and posts back
 * `{ id, result }` or `{ id, error }`. An idle thread does not keep the process
 * alive; a thread that dies rejects the requests it had and every later one.
 */
export class ServiceThread<Req, Result> {
  private readonly requests = new Map<number, Request<Result>>();
  private nextId = 0;
  private failure?: Error;

  constructor(private readonly name: string, private readonly worker: ServiceWorker) {
    worker.on('message', ({ id, result, error }: { id: number; result: Result; error?: string }) => {
      const request = this.requests.get(id);
      if (!request) return;
      this.requests.delete(id);
      if (this.requests.size === 0) worker.unref();
      if (error !== undefined) request.reject(new Error(error));
      else request.resolve(result);
    });
    worker.on('error', (error: Error) => this.fail(error));
    worker.on('exit', (code: number) => this.fail(new Error(`${name} exited with code ${code}`)));
    worker.unref();
  }

  request(request: Req): Promise<Result> {
    if (this.failure) return Promise.reject(this.failure);
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      if (this.requests.size === 0) this.worker.ref();
      this.requests.set(id, { resolve, reject });
      this.worker.postMessage({ id, request });
    });
  }

  async close(): Promise<void> {
    this.fail(new Error(`${this.name} closed`));
    await this.worker.terminate();
  }

  private fail(error: Error): void {
    this.failure ??= error;
    for (const request of this.requests.values()) request.reject(this.failure);
    this.requests.clear();
  }
}
