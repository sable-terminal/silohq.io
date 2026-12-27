// Public sample databases as estates (ENG-801): real-shaped data Silo has never been tuned on, with an answer key it
// never sees. Each table becomes a system of its own, served as a REST API that declares nothing but each record's key;
// the database's own foreign keys are kept apart, for scoring, as the joins a person would draw. Nothing is planted: the
// traps are the database's own, above all its whole-number keys, every one of which overlaps every other's.
//
// The databases are fetched once, by hand, into tests/tryData.local/public-databases/ (not committed), each in a folder
// of its own:
//
//   curl -sfL -o tests/tryData.local/public-databases/chinook/chinook.sqlite https://raw.githubusercontent.com/lerocha/chinook-database/master/ChinookDatabase/DataSources/Chinook_Sqlite.sqlite   (MIT)
//   curl -sfL -o tests/tryData.local/public-databases/northwind/northwind.db https://raw.githubusercontent.com/jpwhite3/northwind-SQLite3/main/dist/northwind.db   (MIT)
//   curl -sfL -o tests/tryData.local/public-databases/sakila/sakila.db https://raw.githubusercontent.com/bradleygrant/sakila-sqlite3/main/sakila_master.db   (BSD 3-Clause)
//
// Not independent of the model: these databases are well known, so a model may have read their schemas; Silo's AI's
// readings on them are reported apart. Values are served as the database holds them; pictures are left out, as are
// tables with no records. A table of more than MAX_ROWS records is served its first MAX_ROWS (every record it names is
// still there). A table whose key is several columns is served with a key of its own made from them (`<table>_key`),
// as an API names such a record.

import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import type { Deployment, DeploymentSystem, Place } from './deploymentCompany.benchmark.ts';
import { placeKey } from './deploymentCompany.benchmark.ts';
import type { Table } from './renderings.benchmark.ts';

type Row = Table['rows'][number];

/** The most records served from one table. */
export const MAX_ROWS = 20_000;

export const PUBLIC_DATABASES: Record<string, { file: string; company: string }> = {
  chinook: { file: 'chinook/chinook.sqlite', company: 'Chinook (public sample database)' },
  northwind: { file: 'northwind/northwind.db', company: 'Northwind (public sample database)' },
  sakila: { file: 'sakila/sakila.db', company: 'Sakila (public sample database)' },
};

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const PUBLIC_DIR = path.join(HERE, '..', 'tryData.local', 'public-databases');

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const snake = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');

/** A column's type as an API would describe it, from its declared type and, for SQLite's loose "numeric", its values. */
function typeOf(declared: string, values: readonly unknown[]): Table['columns'][number][1] {
  const t = declared.toUpperCase();
  // A moment (DATETIME, TIMESTAMP) as a date and time; a DATE as a date, as an API describing the database would.
  if (/TIME/.test(t)) return 'date-time';
  if (/DATE/.test(t)) return 'date';
  const present = values.filter((v) => v !== null && v !== undefined);
  if (/INT/.test(t)) return 'integer';
  if (/NUMERIC|DECIMAL|REAL|FLOAT|DOUBLE/.test(t)) return present.every((v) => typeof v === 'number' && Number.isInteger(v)) && present.length > 0 && !/DECIMAL|REAL|FLOAT|DOUBLE/.test(t) && !/\(\d+,\s*[1-9]/.test(t) ? 'integer' : 'number';
  return 'string';
}

/** A value as JSON carries it: text, a number, or nothing; a whole number written as text in a whole-number column, as a number. */
function valueOf(v: unknown): Row[string] {
  if (v === null || v === undefined) return null;
  if (typeof v === 'bigint') return Number(v);
  if (typeof v === 'number' || typeof v === 'string' || typeof v === 'boolean') return v;
  return null;
}

/**
 * The estate a public sample database makes (see the file's head): each table with records a system, its foreign keys
 * the joins a person would draw, and the kind of key each field holds for telling two fields holding one key from a
 * wrong link. `name`: chinook, northwind or sakila.
 */
export function publicDatabase(name: string): Deployment {
  const known = PUBLIC_DATABASES[name];
  if (known === undefined) throw new Error(`no public database ${name}: one of ${Object.keys(PUBLIC_DATABASES).join(', ')}`);
  const file = path.join(PUBLIC_DIR, known.file);
  if (!existsSync(file)) throw new Error(`no ${file}: fetch it as the head of publicDatabase.benchmark.ts says`);
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const names = (db.prepare("select name from sqlite_master where type = 'table' and name not like 'sqlite_%' order by name").all() as { name: string }[]).map((r) => r.name);
    const info = new Map(names.map((t) => [t, {
      columns: db.prepare(`pragma table_info("${t}")`).all() as { name: string; type: string; pk: number }[],
      fks: db.prepare(`pragma foreign_key_list("${t}")`).all() as { table: string; from: string; to: string }[],
      count: Number((db.prepare(`select count(*) as n from "${t}"`).get() as { n: number }).n),
    }]));
    const kept = names.filter((t) => info.get(t)!.count > 0);
    const systems: DeploymentSystem[] = [];
    const joins: Deployment['joins'] = [];
    const familyOf = new Map<string, string>();
    const keyOf = new Map<string, string>();
    const place = (t: string, column: string): Place => [slug(t), snake(t), column.toLowerCase()];
    for (const t of kept) {
      const { columns, count } = info.get(t)!;
      const pk = columns.filter((c) => c.pk > 0).sort((a, b) => a.pk - b.pk).map((c) => c.name);
      const served = columns.filter((c) => !/BLOB/i.test(c.type) || /TEXT/i.test(c.type));
      const order = pk.length > 0 ? pk.map((c) => `"${c}"`).join(', ') : 'rowid';
      const raw = db.prepare(`select ${served.map((c) => `"${c.name}"`).join(', ')} from "${t}" order by ${order} limit ${MAX_ROWS}`).all() as Record<string, unknown>[];
      const composite = pk.length !== 1;
      const key = composite ? `${snake(t)}_key` : pk[0]!;
      keyOf.set(t, key);
      const rows: Row[] = raw.map((r, i) => {
        const row: Row = composite ? { [key]: pk.length === 0 ? String(i + 1) : pk.map((c) => String(r[c])).join('-') } : {};
        for (const c of served) row[c.name] = valueOf(r[c.name]);
        return row;
      });
      const table: Table = {
        system: slug(t), table: snake(t), key,
        columns: [...(composite ? [[key, 'string'] as Table['columns'][number]] : []), ...served.map((c): Table['columns'][number] => [c.name, typeOf(c.type, rows.map((r) => r[c.name]))])],
        rows,
      };
      systems.push({ key: slug(t), name: `${t}${count > MAX_ROWS ? ` (first ${MAX_ROWS.toLocaleString('en-GB')} of ${count.toLocaleString('en-GB')})` : ''}`, tables: [table] });
    }
    for (const t of kept) {
      for (const fk of info.get(t)!.fks) {
        if (!kept.includes(fk.table)) continue;
        const target = info.get(fk.table)!.columns.find((c) => c.name.toLowerCase() === fk.to.toLowerCase())?.name ?? fk.to;
        const from = place(t, fk.from);
        const to = place(fk.table, target);
        // Named for what it refers to where the field is called as the key it holds (CustomerId for Customer's); else for a role.
        joins.push({ from, to, named: fk.from.toLowerCase() === target.toLowerCase() ? 'for what it refers to' : 'for a role', dangling: 0 });
        familyOf.set(placeKey(from), placeKey(to));
      }
      const { columns } = info.get(t)!;
      const pk = columns.filter((c) => c.pk > 0);
      if (pk.length === 1) familyOf.set(placeKey(place(t, pk[0]!.name)), placeKey(place(t, pk[0]!.name)));
    }
    // A field naming a key that itself names another's (a line's order, whose key is the order's) holds that other's key.
    for (const [field, family] of familyOf) {
      let f = family;
      for (let i = 0; i < 5 && familyOf.get(f) !== undefined && familyOf.get(f) !== f; i += 1) f = familyOf.get(f)!;
      familyOf.set(field, f);
    }
    return { company: known.company, systems, joins, traps: [], familyOf };
  } finally {
    db.close();
  }
}
