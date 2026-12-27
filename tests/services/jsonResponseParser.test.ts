import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { JSON_PARSE_WORKER_SOURCE, parseJsonResponse } from '@/services/jsonResponseParser';

/** Runs the real worker source against a fake `self`, delivering its messages one task later. */
class SourceWorker {
 static instances: SourceWorker[] = [];
 onmessage: ((event: { data: any }) => void) | null = null;
 onerror: ((event: unknown) => void) | null = null;
 onmessageerror: (() => void) | null = null;
 messages: any[] = [];
 terminate = vi.fn();
 constructor(public readonly url: string) {
  SourceWorker.instances.push(this);
 }
 postMessage(buffer: ArrayBuffer): void {
  const self = {
   onmessage: null as null | ((event: { data: ArrayBuffer }) => void),
   postMessage: (data: any) => { this.messages.push(data); queueMicrotask(() => this.onmessage?.({ data })); },
  };
  new Function('self', JSON_PARSE_WORKER_SOURCE)(self);
  queueMicrotask(() => self.onmessage?.({ data: buffer }));
 }
}

const bigRows = (count: number) => Array.from({ length: count }, (_, i) => ({ i, filler: 'x'.repeat(600) }));
const big = JSON.stringify({ payload: 'x'.repeat(300_000) });

describe('parseJsonResponse', () => {
 const createObjectURL = vi.fn(() => 'blob:worker');
 const revokeObjectURL = vi.fn();

 beforeEach(() => {
  SourceWorker.instances = [];
  createObjectURL.mockClear();
  revokeObjectURL.mockClear();
  Object.assign(URL, { createObjectURL, revokeObjectURL });
 });
 afterEach(() => {
  vi.unstubAllGlobals();
  Reflect.deleteProperty(URL, 'createObjectURL');
  Reflect.deleteProperty(URL, 'revokeObjectURL');
 });

 it('keeps small responses on the local path', async () => {
  vi.stubGlobal('Worker', undefined);

  await expect(parseJsonResponse(new Response('{"ok":true}'))).resolves.toEqual({ ok: true });
 });

 it('falls back to local parsing when the worker cannot start', async () => {
  class BlockedWorker {
   constructor() {
    throw new Error('worker blocked');
   }
  }
  vi.stubGlobal('Worker', BlockedWorker);

  await expect(parseJsonResponse(new Response(big))).resolves.toEqual({ payload: 'x'.repeat(300_000) });
  expect(revokeObjectURL).toHaveBeenCalledWith('blob:worker');
 });

 it('falls back to local parsing when the worker fails after starting', async () => {
  class FailingWorker extends SourceWorker {
   override postMessage(): void { queueMicrotask(() => this.onerror?.({ message: 'blocked by CSP' })); }
  }
  vi.stubGlobal('Worker', FailingWorker);

  await expect(parseJsonResponse(new Response(big))).resolves.toEqual({ payload: 'x'.repeat(300_000) });
  expect(SourceWorker.instances[0].terminate).toHaveBeenCalledTimes(1);
  expect(revokeObjectURL).toHaveBeenCalledWith('blob:worker');
 });

 it('starts the worker from a blob, never from a script of another origin', async () => {
  vi.stubGlobal('Worker', SourceWorker);

  await parseJsonResponse(new Response(big));

  expect(SourceWorker.instances.map((worker) => worker.url)).toEqual(['blob:worker']);
  expect(SourceWorker.instances[0].terminate).toHaveBeenCalledTimes(1);
  expect(revokeObjectURL).toHaveBeenCalledWith('blob:worker');
  expect(readFileSync(resolve(__dirname, '../../services/jsonResponseParser.ts'), 'utf8')).not.toContain("new URL('./");
 });

 it.each([501, 500])('rebuilds an array of %d rows from batches, in order', async (count) => {
  vi.stubGlobal('Worker', SourceWorker);
  const rows = bigRows(count);

  await expect(parseJsonResponse(new Response(JSON.stringify(rows)))).resolves.toEqual(rows);
  const batches = SourceWorker.instances[0].messages.filter((message) => message.rows);
  expect(batches.length).toBeGreaterThan(1);
  expect(Math.max(...batches.map((message) => message.rows.length))).toBe(250);
 });

 it('does not resolve a truncated catalogue when a batch cannot be deserialised', async () => {
  class LossyWorker extends SourceWorker {
   override postMessage(buffer: ArrayBuffer): void {
    const deliver = this.onmessage!;
    let batches = 0;
    // The second batch never arrives: the browser reports it as messageerror.
    this.onmessage = (event) => (event.data.rows && ++batches === 2 ? this.onmessageerror?.() : deliver(event));
    super.postMessage(buffer);
   }
  }
  vi.stubGlobal('Worker', LossyWorker);
  const rows = bigRows(600);

  await expect(parseJsonResponse(new Response(JSON.stringify(rows)))).resolves.toEqual(rows);
 });

 it('returns an empty array that is large only for its whitespace', async () => {
  vi.stubGlobal('Worker', SourceWorker);

  await expect(parseJsonResponse(new Response(`[${' '.repeat(300_000)}]`))).resolves.toEqual([]);
 });

 it('rejects a response that is not JSON', async () => {
  vi.stubGlobal('Worker', SourceWorker);

  await expect(parseJsonResponse(new Response('x'.repeat(300_000)))).rejects.toThrow(SyntaxError);
  expect(SourceWorker.instances[0].messages).toEqual([expect.objectContaining({ ok: false })]);
 });
});
