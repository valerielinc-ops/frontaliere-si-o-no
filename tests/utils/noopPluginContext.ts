import type { PluginContext } from 'rollup';

const unusedOperation = async (): Promise<never> => {
  throw new Error('The test plugin hook must not access the Rollup context.');
};

const unusedSyncOperation = (): never => {
  throw new Error('The test plugin hook must not access the Rollup context.');
};

/** A type-checked Rollup context for closeBundle hooks that do not use `this`. */
export function createNoopPluginContext(): PluginContext {
  const context = {
    addWatchFile() {},
    cache: {
      delete: () => false,
      get: <T>() => { throw new Error('The test plugin hook must not access the Rollup cache.'); },
      has: () => false,
      set() {},
    },
    debug() {},
    emitFile: () => 'unused-test-file-reference',
    error(message: Error | string): never {
      throw message instanceof Error ? message : new Error(message);
    },
    fs: {
      appendFile: unusedOperation,
      copyFile: unusedOperation,
      mkdir: unusedOperation,
      mkdtemp: unusedOperation,
      readdir: unusedOperation,
      readFile: unusedOperation,
      realpath: unusedOperation,
      rename: unusedOperation,
      rmdir: unusedOperation,
      stat: unusedOperation,
      lstat: unusedOperation,
      unlink: unusedOperation,
      writeFile: unusedOperation,
    },
    getFileName: () => 'unused-test-file',
    getModuleIds: function* () {},
    getModuleInfo: () => null,
    getWatchFiles: () => [],
    info() {},
    load: unusedOperation,
    meta: { rollupVersion: 'test', watchMode: false },
    parse: unusedSyncOperation,
    resolve: async () => null,
    setAssetSource() {},
    warn() {},
  } satisfies PluginContext;
  return context;
}
