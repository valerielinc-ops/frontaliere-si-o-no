import type { PluginContext, RollupError } from 'rollup';
import { BuildEnvironment, resolveConfig } from 'vite';

const unusedOperation = async (): Promise<never> => {
  throw new Error('The test plugin hook must not access the Rollup context.');
};

const unusedSyncOperation = (): never => {
  throw new Error('The test plugin hook must not access the Rollup context.');
};

/** A type-checked Rollup context for closeBundle hooks that do not use `this`. */
export async function createNoopPluginContext(): Promise<PluginContext> {
  const config = await resolveConfig({ configFile: false }, 'build');
  const context = {
    addWatchFile() {},
    cache: {
      delete: () => false,
      get: <T>() => { throw new Error('The test plugin hook must not access the Rollup cache.'); },
      has: () => false,
      set() {},
    },
    debug() {},
    environment: new BuildEnvironment('test', config),
    emitFile: () => 'unused-test-file-reference',
    error(value: RollupError | string): never {
      throw new Error(typeof value === 'string' ? value : String(value.message ?? value));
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
