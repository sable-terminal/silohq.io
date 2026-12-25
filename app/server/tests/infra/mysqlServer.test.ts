// The Data Silo proxy's MySQL protocol with prepared statements on the server (ENG-716), against a stand-in handler, with
// two real drivers: mysql2's execute, and MySQL's own JDBC driver set to prepare on the server (useServerPrepStmts=true).
// What a tool binds reaches the handler as values in their types, beside the statement as written; the answer comes back
// in binary rows that each driver reads in its column's type. JDBC needs a JDK (JAVA_HOME, or ~/.cache/silo-test/jdk-21)
// and the driver's jar (~/.cache/silo-test/mysql-connector-j-8.4.0.jar, from Maven Central); skipped without them.

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import mysql from 'mysql2/promise';
import { startMysqlServer, type MysqlReply, type MysqlServer } from '../../src/infra/mysqlServer.infra.ts';
import type { BoundValue } from '../../src/utils/sqlScript.util.ts';
import { certificateForThisMachine } from '../../src/workers/warehouse-access/toolsProxy.worker.ts';

const CACHE = path.join(homedir(), '.cache', 'silo-test');
const JAR = path.join(CACHE, 'mysql-connector-j-8.4.0.jar');
const JDK = process.env['JAVA_HOME'] ?? path.join(CACHE, 'jdk-21', 'Contents', 'Home');
const JAVAC = path.join(JDK, 'bin', 'javac');
const JAVA = path.join(JDK, 'bin', 'java');
const javaUp = existsSync(JAVAC) && existsSync(JAR);

let server: MysqlServer;
const executed: { sql: string; values: readonly BoundValue[] }[] = [];

/** The answer to every prepared statement: one row with a value of each kind, and a null. */
const ROWS: MysqlReply = {
  kind: 'rows',
  columns: [
    { name: 'n', type: 'LONGLONG' }, { name: 'd', type: 'DOUBLE' }, { name: 'day', type: 'DATE' }, { name: 'at', type: 'DATETIME' },
    { name: 'txt', type: 'VAR_STRING' }, { name: 'amount', type: 'NEWDECIMAL' }, { name: 'none', type: 'VAR_STRING' },
  ],
  rows: [['42', '1.5', '2026-12-25', '2026-12-25 10:11:12', 'héllo ?', '12.34', null]],
};

before(async () => {
  server = await startMysqlServer<{ who: string }>({
    host: '127.0.0.1', port: 0, tls: await certificateForThisMachine(), serverVersion: '8.0.33-Silo Data Silo',
    variables: { autocommit: '1', max_allowed_packet: '1048576', sql_mode: '', time_zone: 'SYSTEM', system_time_zone: 'UTC' }, maxConnections: 10,
  }, {
    async signIn(input) {
      return input.username === 'tool' && input.password === 'secret' ? { ok: true, session: { who: input.username } } : { ok: false, message: 'no' };
    },
    async useDatabase() { return { kind: 'ok' }; },
    async statement(_s, sql) {
      return /^\s*select 1\b/i.test(sql) ? { kind: 'rows', columns: [{ name: '1', type: 'LONGLONG' }], rows: [['1']] }
        : { kind: 'error', code: 1105, state: 'HY000', message: `not here: ${sql.slice(0, 80)}` };
    },
    async execute(_s, sql, values) {
      executed.push({ sql, values });
      return /^\s*update/i.test(sql) ? { kind: 'ok', affectedRows: 3 } : ROWS;
    },
    closed() {},
    failed() {},
  });
});

after(async () => { await server?.close(); });

describe('prepared statements on the server, through the proxy (ENG-716)', () => {
  test('mysql2\'s execute: the values reach the handler in their types, and the binary rows are read in each column\'s type', async () => {
    const conn = await mysql.createConnection({ host: '127.0.0.1', port: server.port, user: 'tool', password: 'secret', ssl: { rejectUnauthorized: false }, dateStrings: true });
    try {
      const sql = 'select ? as a, ? as b, ? as c, ? as d, ? as e from t where name = \'it?\' and x = ?';
      const [rows] = await conn.execute(sql, [42, 1.5, "it's", null, Buffer.from([1, 2]), 'last']);
      const got = executed.at(-1)!;
      assert.equal(got.sql, sql, 'the statement as the tool wrote it');
      assert.equal(got.values.length, 6, 'the ? inside quotes is not a placeholder');
      assert.equal(Number(got.values[0]), 42);
      assert.equal(got.values[1], 1.5);
      assert.equal(got.values[2], "it's");
      assert.equal(got.values[3], null);
      assert.deepEqual(got.values[4], Buffer.from([1, 2]));
      assert.equal(got.values[5], 'last');
      assert.deepEqual(rows, [{ n: 42, d: 1.5, day: '2026-12-25', at: '2026-12-25 10:11:12', txt: 'héllo ?', amount: '12.34', none: null }]);

      // Run again with other values: the same prepared statement, its types sent again.
      await conn.execute(sql, [7, 2.5, 'again', 'x', Buffer.from([3]), 'y']);
      assert.equal(executed.at(-1)!.values[2], 'again');
      const [done] = await conn.execute('update t set a = ? where b = ?', ['v', 1]);
      assert.equal((done as { affectedRows: number }).affectedRows, 3);
      await conn.unprepare(sql);
    } finally {
      await conn.end();
    }
  });

  test('JDBC set to prepare on the server: values bound and read back in their types', { skip: javaUp ? false : `needs javac and ${JAR}` }, async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'silo-jdbc-'));
    try {
      writeFileSync(path.join(dir, 'Prepare.java'), `
import java.sql.*;
public class Prepare {
  public static void main(String[] args) throws Exception {
    String url = "jdbc:mysql://127.0.0.1:" + args[0] + "/?sslMode=REQUIRED&useServerPrepStmts=true&cachePrepStmts=false&user=tool&password=secret&connectTimeout=5000";
    try (Connection c = DriverManager.getConnection(url)) {
      try (PreparedStatement p = c.prepareStatement("select ? as a, ? as b, ? as c")) {
        p.setInt(1, 7); p.setString(2, "o'k ?"); p.setNull(3, Types.VARCHAR);
        try (ResultSet r = p.executeQuery()) {
          r.next();
          System.out.println(r.getLong("n") + "|" + r.getDouble("d") + "|" + r.getDate("day") + "|" + r.getString("txt") + "|" + r.getBigDecimal("amount") + "|" + r.getString("none"));
        }
        p.setInt(1, 8); p.setString(2, "second"); p.setString(3, "c");
        try (ResultSet r = p.executeQuery()) { r.next(); System.out.println(r.getLong(1)); }
      }
    }
  }
}`);
      // Asynchronous: the proxy answers from this same process, so the test must not block it while Java runs.
      const run = promisify(execFile);
      await run(JAVAC, ['-cp', JAR, '-d', dir, path.join(dir, 'Prepare.java')]);
      const out = (await run(JAVA, ['-cp', `${JAR}${path.delimiter}${dir}`, 'Prepare', String(server.port)], { encoding: 'utf8', timeout: 60_000 })).stdout.trim().split('\n');
      assert.equal(out[0], '42|1.5|2026-12-25|héllo ?|12.34|null');
      assert.equal(out[1], '42');
      const twice = executed.slice(-2);
      assert.equal(twice[0]!.sql, 'select ? as a, ? as b, ? as c');
      assert.deepEqual([Number(twice[0]!.values[0]), twice[0]!.values[1], twice[0]!.values[2]], [7, "o'k ?", null]);
      assert.deepEqual([Number(twice[1]!.values[0]), twice[1]!.values[1], twice[1]!.values[2]], [8, 'second', 'c']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
