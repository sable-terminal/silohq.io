// A SQLite file read from its bytes with no engine and no SQL (D310): rows of every kind of value,
// a rowid alias, overflow pages, interior pages, columns added later, UTF-16 text, and files that
// are not SQLite or are cut short refused. Fixtures are written by Node's own SQLite.

import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { columnsOf, openSqliteFile, SqliteFileError } from '../../src/utils/sqliteFile.util.ts';

async function made(statements: (db: import('node:sqlite').DatabaseSync) => void): Promise<Buffer> {
  const dir = await mkdtemp(path.join(tmpdir(), 'sqlite-test-'));
  try {
    const { DatabaseSync } = await import('node:sqlite');
    const file = path.join(dir, 'f.db');
    const db = new DatabaseSync(file);
    statements(db);
    db.close();
    return await readFile(file);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test('every kind of value, a rowid alias, quoted names and a column added later', async () => {
  const bytes = await made((db) => {
    db.exec(`create table "odd ""name""" (id integer primary key autoincrement not null, label text, weight real, big integer, data blob, flag integer);
      insert into "odd ""name""" (label, weight, big, data, flag) values ('pump', 7.5, 9007199254740993, x'00ff10', 1);
      insert into "odd ""name""" (label, weight, big, data, flag) values (null, -0.25, -3, null, 0);
      alter table "odd ""name""" add column extra text;
      insert into "odd ""name""" (label, extra) values ('valve', 'late');`);
  });
  const db = openSqliteFile(bytes);
  const table = db.table('odd "name"')!;
  assert.deepEqual(table.columns, ['id', 'label', 'weight', 'big', 'data', 'flag', 'extra']);
  const rows = [...db.read(table)];
  assert.deepEqual(rows[0], { id: 1, label: 'pump', weight: 7.5, big: 9007199254740993n, data: new Uint8Array([0, 255, 16]), flag: 1, extra: null });
  assert.deepEqual(rows[1], { id: 2, label: null, weight: -0.25, big: -3, data: null, flag: 0, extra: null });
  assert.deepEqual([rows[2]!.id, rows[2]!.label, rows[2]!.extra], [3, 'valve', 'late']);
});

test('thousands of rows across interior pages, and a value larger than a page through its overflow chain', async () => {
  const big = 'x'.repeat(20_000);
  const bytes = await made((db) => {
    db.exec('pragma page_size = 1024; create table t (n integer primary key, s text)');
    const insert = db.prepare('insert into t (s) values (?)');
    db.exec('begin');
    for (let i = 0; i < 5000; i++) insert.run(i === 2500 ? big : `row ${i}`);
    db.exec('commit');
  });
  const db = openSqliteFile(bytes);
  const rows = [...db.read(db.table('t')!)];
  assert.equal(rows.length, 5000);
  assert.deepEqual(rows.slice(0, 2), [{ n: 1, s: 'row 0' }, { n: 2, s: 'row 1' }]);
  assert.equal(rows[2500]!.s, big);
  assert.deepEqual(rows.at(-1), { n: 5000, s: 'row 4999' });
});

test('text in a UTF-16 database', async () => {
  const bytes = await made((db) => db.exec(`pragma encoding = 'UTF-16le'; create table t (s text); insert into t values ('Zürich – 東京');`));
  const db = openSqliteFile(bytes);
  assert.deepEqual([...db.read(db.table('t')!)], [{ s: 'Zürich – 東京' }]);
});

test('what is not SQLite, or is cut short, is refused', async () => {
  assert.throws(() => openSqliteFile(Buffer.from('not a database at all, just text that is long enough'.repeat(20))), SqliteFileError);
  const bytes = await made((db) => {
    db.exec('pragma page_size = 1024; create table t (n integer primary key, s text)');
    const insert = db.prepare('insert into t (s) values (?)');
    for (let i = 0; i < 2000; i++) insert.run(`row ${i}`);
  });
  const cut = bytes.subarray(0, 4096);
  assert.throws(() => [...openSqliteFile(cut).read(openSqliteFile(cut).table('t')!)], SqliteFileError);
});

test('column lists: constraints skipped, the rowid alias found in its forms', () => {
  assert.deepEqual(columnsOf('create table a (fid INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL, geom POINT, "name" TEXT, constraint c unique (name))'), { columns: ['fid', 'geom', 'name'], rowidColumn: 0 });
  assert.deepEqual(columnsOf('create table a (k integer, v text, primary key (k))'), { columns: ['k', 'v'], rowidColumn: 0 });
  assert.deepEqual(columnsOf('create table a (k integer primary key desc, v text)'), { columns: ['k', 'v'], rowidColumn: null });
  assert.deepEqual(columnsOf('create table a (k int primary key, v decimal(10, 2))'), { columns: ['k', 'v'], rowidColumn: null });
});
