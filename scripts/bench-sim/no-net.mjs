// THROWAWAY BENCH. Preload of the build: nothing may be read live, so that two
// legs with the same data cannot differ for what a server answered. Every
// attempt fails, as with the server down, and is written in the build log.
import net from 'node:net';
const connect = net.Socket.prototype.connect;
const seen = new Set();
net.Socket.prototype.connect = function (...args) {
  const first = Array.isArray(args[0]) ? args[0][0] : args[0];
  const options = first && typeof first === 'object' ? first : { port: first, host: typeof args[1] === 'string' ? args[1] : 'localhost' };
  const host = options.host ?? 'localhost';
  if (options.path && !options.host || typeof first === 'string' || ['localhost', '127.0.0.1', '::1'].includes(host)) return connect.apply(this, args);
  const target = `${options.servername || host}:${options.port}`;
  if (!seen.has(target)) { seen.add(target); process.stderr.write(`[bench-net] refused ${target} (pid ${process.pid})\n`); }
  process.nextTick(() => this.destroy(Object.assign(new Error(`bench: no network (${target})`), { code: 'ECONNREFUSED' })));
  return this;
};
process.stderr.write(`[bench-net] on (pid ${process.pid})\n`);
