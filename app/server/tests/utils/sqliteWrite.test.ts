// A SQLite file written from its tables (D354): read back by Silo's own reader, and, where the
// machine has the sqlite3 tool, opened by SQLite itself and its integrity checked.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, test } from 'node:test';
import { openSqliteFile } from '../../src/utils/sqliteFile.util.ts';
import { writeSqlite } from '../../src/utils/sqliteWrite.util.ts';

const hasSqlite = (() => {
  try {
    execFileSync('sqlite3', ['-version'], { stdio: 'pipe' });
    return true;
  } catch {
    return false;
  }
})();

function sqlite(bytes: Buffer, sql: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'silo-sqlite-'));
  try {
    const file = path.join(dir, 'x.db');
    writeFileSync(file, bytes);
    return execFileSync('sqlite3', [file, sql], { encoding: 'utf8' }).trim();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const long = 'x'.repeat(9_000);
const db = writeSqlite([
  {
    name: 'refs', columns: ['id INTEGER PRIMARY KEY', 'name TEXT NOT NULL UNIQUE', 'note TEXT'],
    rows: [{ rowid: -1, values: [null, 'minus one', null] }, { rowid: 0, values: [null, 'zero', 'a'] }, { rowid: 4326, values: [null, 'WGS 84', 'b'] }],
    autoIndexes: [[1]],
  },
  {
    name: 'things', columns: ['fid INTEGER PRIMARY KEY', 'label TEXT', 'amount REAL', 'count INTEGER', 'blob BLOB'],
    rows: Array.from({ length: 5_000 }, (_, i) => ({
      rowid: i + 1,
      values: [null, i === 7 ? long : `thing ${i + 1}`, i + 0.5, i * 1_000_003, i % 100 === 0 ? Buffer.from([1, 2, 3, i % 256]) : null],
    })),
  },
], { applicationId: 0x47504b47, userVersion: 10_300 });

describe('a SQLite file written (D354)', () => {
  test('read back by Silo\'s own reader: every row, a negative rowid, a record carried on overflow pages', () => {
    const file = openSqliteFile(db);
    const refs = [...file.read(file.table('refs')!)];
    assert.deepEqual(refs.map((r) => [r['id'], r['name']]), [[-1, 'minus one'], [0, 'zero'], [4326, 'WGS 84']]);
    const things = [...file.read(file.table('things')!)];
    assert.equal(things.length, 5_000);
    assert.equal(things[7]!['label'], long);
    assert.deepEqual([things[4_999]!['fid'], things[4_999]!['count'], things[4_999]!['amount']], [5_000, 4_999 * 1_000_003, 4_999.5]);
  });

  test('opened by SQLite itself: its integrity checked, its indexes used, its header as given', { skip: !hasSqlite && 'needs the sqlite3 tool' }, () => {
    assert.equal(sqlite(db, 'PRAGMA integrity_check;'), 'ok');
    assert.equal(sqlite(db, 'SELECT count(*), sum(count), max(length(label)) FROM things;'), `5000|${(4_999 * 5_000 / 2) * 1_000_003}|9000`);
    assert.equal(sqlite(db, "SELECT id FROM refs WHERE name = 'WGS 84';"), '4326');
    assert.equal(sqlite(db, 'PRAGMA application_id; PRAGMA user_version;'), `${0x47504b47}\n10300`);
  });
});
