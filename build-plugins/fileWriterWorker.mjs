/**
 * Thread of a `WriteCollector` with `writerThread`: creates the directories and
 * writes the files of one batch after the other, in the order they were sent.
 *
 * Synchronous calls on purpose: the thread has nothing else to do, and one
 * writer in order is what makes the last write of a path the one that stays.
 */
import fs from 'node:fs';
import path from 'node:path';
import { serveRequests } from './shared/serviceThreadHost.mjs';

// Pages have a directory each; only the section directories come back.
const MAX_KNOWN_DIRS = 4096;
const knownDirs = new Set();

function ensureDir(dir) {
  if (knownDirs.has(dir)) return;
  fs.mkdirSync(dir, { recursive: true });
  if (knownDirs.size >= MAX_KNOWN_DIRS) knownDirs.clear();
  knownDirs.add(dir);
}

serveRequests((files) => {
  for (const { filePath, content } of files) {
    ensureDir(path.dirname(filePath));
    try {
      fs.writeFileSync(filePath, content, 'utf-8');
    } catch (error) {
      // Somebody removed a directory this thread had seen: make it again.
      if (error?.code !== 'ENOENT') throw error;
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      fs.writeFileSync(filePath, content, 'utf-8');
    }
  }
  return files.length;
});
