// Cloud Run credential detection, kept in a dependency-free module WITHOUT a
// shebang. firestore-admin.mjs is reachable from vite.config.ts
// (eventsSeoPagesPlugin -> private-event-snapshots -> firestore-admin), and
// Vite's config bundler prepends file-scope variables to every module it
// loads: a `#!` line that is no longer the first line is a syntax error and
// breaks every site build. tests/vite-config-closure-shebang.test.ts guards
// the whole config import closure.

export function isCloudRunJob(env = process.env) {
  return typeof env.CLOUD_RUN_JOB === 'string' && env.CLOUD_RUN_JOB.length > 0;
}

/** True when this process must authenticate through the metadata server. */
export function usesAmbientCloudCredentials(env = process.env) {
  if (!isCloudRunJob(env)) return false;
  if (typeof env.GOOGLE_APPLICATION_CREDENTIALS === 'string' && env.GOOGLE_APPLICATION_CREDENTIALS.length > 0) return false;
  if (typeof env.FIREBASE_SERVICE_ACCOUNT_JSON === 'string' && env.FIREBASE_SERVICE_ACCOUNT_JSON.length > 0) return false;
  return true;
}
