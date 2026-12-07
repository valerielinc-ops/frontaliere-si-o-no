/** Select the stable full-build URL or immutable fast-publish URL for a shell asset. */
export function selectStaticShellAssetFilename(
  stableFilename: string,
  versionedFilename: string,
  useVersionedFilename: boolean,
): string {
  return useVersionedFilename ? versionedFilename : stableFilename;
}
