import crypto from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const MAX_COVER_BYTES = 16 * 1024 * 1024;
const BATCH_CHUNK_SIZE = 150;

function blogCoverRelativePath(root, imageUrl) {
  const relative = `public/${String(imageUrl).replace(/^\/+/, '')}`;
  const expectedRoot = path.resolve(root, 'public/images/blog');
  const absolute = path.resolve(root, relative);
  if (!absolute.startsWith(`${expectedRoot}${path.sep}`)) return null;
  return { relative, absolute };
}

export function readPublishedBlogCoverBytes(root, imageUrl, { rejectInvalidPath = false } = {}) {
  const resolved = blogCoverRelativePath(root, imageUrl);
  if (!resolved) {
    if (rejectInvalidPath) throw new Error(`Refusing non-blog cover path: ${imageUrl}`);
    return null;
  }
  const { relative, absolute } = resolved;
  if (fs.existsSync(absolute)) return fs.readFileSync(absolute);
  try {
    // Treeless partial clones may have the commit but not its tree objects
    // materialised yet. Resolve the path to a blob object first so Git can
    // lazily fetch the missing tree before reading the blob itself.
    const objectId = execFileSync('git', ['rev-parse', '--verify', `HEAD:${relative}`], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
    if (!/^[0-9a-f]{40}$/.test(objectId)) return null;
    return execFileSync('git', ['cat-file', 'blob', objectId], {
      cwd: root,
      maxBuffer: MAX_COVER_BYTES,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch {
    return null;
  }
}

function hashCoverBuffer(buf) {
  return {
    bytes: buf.length,
    sha256: crypto.createHash('sha256').update(buf).digest('hex'),
  };
}

/**
 * Return `{ bytes, sha256 }` metadata for a batch of blog cover URLs, falling
 * back to chunked `git cat-file --batch` when `public/images/blog/` is omitted
 * from the working tree.
 */
export function readPublishedBlogCoverMetaBatch(root, imageUrls) {
  const results = new Map();
  const missing = [];
  const seenUrls = new Set();
  for (const imageUrl of imageUrls || []) {
    if (!imageUrl || seenUrls.has(imageUrl)) continue;
    seenUrls.add(imageUrl);
    const resolved = blogCoverRelativePath(root, imageUrl);
    if (!resolved) continue;
    if (fs.existsSync(resolved.absolute)) {
      results.set(imageUrl, hashCoverBuffer(fs.readFileSync(resolved.absolute)));
    } else {
      missing.push({ imageUrl, relative: resolved.relative });
    }
  }
  if (missing.length === 0) return results;

  for (let start = 0; start < missing.length; start += BATCH_CHUNK_SIZE) {
    const chunk = missing.slice(start, start + BATCH_CHUNK_SIZE);
    const input = `${chunk.map((item) => `HEAD:${item.relative}`).join('\n')}\n`;
    const res = spawnSync('git', ['cat-file', '--batch'], {
      cwd: root,
      input,
      maxBuffer: 128 * 1024 * 1024,
    });
    if (res.status !== 0 || !Buffer.isBuffer(res.stdout)) {
      for (const item of chunk) {
        const bytes = readPublishedBlogCoverBytes(root, item.imageUrl);
        if (bytes) results.set(item.imageUrl, hashCoverBuffer(bytes));
      }
      continue;
    }
    const buf = res.stdout;
    let offset = 0;
    for (const item of chunk) {
      const nl = buf.indexOf(0x0a, offset);
      if (nl < 0) break;
      const header = buf.subarray(offset, nl).toString('utf8');
      offset = nl + 1;
      if (header.endsWith(' missing')) continue;
      const parts = header.split(' ');
      const size = Number(parts[2]);
      if (parts[1] === 'blob' && Number.isInteger(size) && size >= 0 && offset + size <= buf.length) {
        results.set(item.imageUrl, hashCoverBuffer(buf.subarray(offset, offset + size)));
        offset += size;
        if (buf[offset] === 0x0a) offset += 1;
      } else {
        const fallback = readPublishedBlogCoverBytes(root, item.imageUrl);
        if (fallback) results.set(item.imageUrl, hashCoverBuffer(fallback));
      }
    }
  }
  return results;
}
