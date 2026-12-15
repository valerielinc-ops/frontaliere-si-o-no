import { randomUUID } from 'node:crypto';
import { closeSync, constants, fsyncSync, lstatSync, openSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';

function requirePrivatePath(path) {
  const parent = dirname(path);
  const directory = lstatSync(parent);
  if (!isAbsolute(path) || realpathSync(parent) !== parent || !directory.isDirectory()
      || directory.uid !== process.getuid() || (directory.mode & 0o077) !== 0) {
    throw new Error('Crawler journal requires a private operator-owned directory');
  }
}

function physicalIdentity(path) {
  const value = lstatSync(path, { bigint: true });
  if (!value.isFile() || value.nlink !== 1n || value.uid !== BigInt(process.getuid())
      || (value.mode & 0o077n) !== 0n) throw new Error('Invalid physical crawler journal file');
  return { device: String(value.dev), inode: String(value.ino) };
}

function configure(db) {
  db.exec('PRAGMA busy_timeout = 5000; PRAGMA synchronous = FULL');
}

/** Explicit offline provisioning. Retain the returned identity separately from the database. */
export function provisionCrawlerSlotJournal(path) {
  requirePrivatePath(path);
  closeSync(openSync(path, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW, 0o600));
  const expected = physicalIdentity(path);
  const journalId = randomUUID();
  const db = new DatabaseSync(path);
  try {
    configure(db);
    db.exec(`
      BEGIN IMMEDIATE;
      CREATE TABLE crawler_slot_identity (id TEXT PRIMARY KEY);
      CREATE TABLE crawler_slot_execution (
        slot TEXT PRIMARY KEY,
        digest TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('pending', 'submitted'))
      )
    `);
    db.prepare('INSERT INTO crawler_slot_identity VALUES (?)').run(journalId);
    db.exec('COMMIT');
  } finally {
    db.close();
  }
  const dir = openSync(dirname(path), constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try {
    fsyncSync(dir);
  } finally {
    closeSync(dir);
  }
  return { ...expected, journalId };
}

/** Reopen only the exact independently pinned execution journal. */
export function openCrawlerSlotJournal(path, expected) {
  requirePrivatePath(path);
  const verifyPhysicalIdentity = () => {
    const actual = physicalIdentity(path);
    if (actual.device !== expected?.device || actual.inode !== expected?.inode) {
      throw new Error('Crawler journal was substituted');
    }
  };
  verifyPhysicalIdentity();
  const uri = pathToFileURL(path);
  uri.searchParams.set('mode', 'rw');
  const db = new DatabaseSync(uri.href, { open: false });
  try {
    db.open();
    verifyPhysicalIdentity();
    configure(db);
    const id = db.prepare('SELECT id FROM crawler_slot_identity').all();
    if (id.length !== 1 || id[0].id !== expected.journalId) {
      throw new Error('Crawler journal identity does not match provisioning');
    }
    const insert = db.prepare("INSERT OR IGNORE INTO crawler_slot_execution VALUES (?, ?, 'pending')");
    const read = db.prepare('SELECT digest, status FROM crawler_slot_execution WHERE slot = ?');
    const mark = db.prepare(`
      UPDATE crawler_slot_execution SET status = 'submitted' WHERE slot = ? AND digest = ? AND status = 'pending'
    `);
    return {
      async reserve(slot, digest) {
        verifyPhysicalIdentity();
        if (insert.run(slot, digest).changes === 1) return 'reserved';
        const row = read.get(slot);
        if (!row || row.digest !== digest) throw new Error('Crawler execution slot belongs to another delivery');
        return row.status;
      },
      async markSubmitted(slot, digest) {
        verifyPhysicalIdentity();
        if (mark.run(slot, digest).changes !== 1) throw new Error('Crawler execution intent did not advance');
      },
      close: () => db.close(),
    };
  } catch (error) {
    if (db.isOpen) db.close();
    throw error;
  }
}
