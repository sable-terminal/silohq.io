// Joins already written down (C.H.A.O.S stage 7, ENG-643): read from SQL text, structure only.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { joinsOf, tokens } from '../../src/utils/sqlJoins.util.ts';

const side = (c: { schema: string | null; table: string; column: string }) => `${c.schema === null ? '' : `${c.schema}.`}${c.table}.${c.column}`;
/** Each join as "a=b", its two sides in order, whichever way round it was written. */
const pairs = (sql: string) => joinsOf(sql).joins.map((j) => [side(j.left), side(j.right)].sort().join('=')).sort();

describe('joins written in SQL', () => {
  test('JOIN ... ON with aliases and schemas, several conditions, quoted names', () => {
    assert.deepEqual(pairs(`
      SELECT o.order_no, s.name, sum(l.qty) AS units
      FROM sales.orders AS o
      JOIN sales."order lines" l ON l.order_no = o.order_no AND l.site = o.site
      LEFT OUTER JOIN [purchasing].[suppliers] s ON s.supplier_id = o.supplier_id
      WHERE o.status = 'OPEN' AND l.qty > 3
      GROUP BY o.order_no, s.name`), [
      'purchasing.suppliers.supplier_id=sales.orders.supplier_id',
      'sales.order lines.order_no=sales.orders.order_no',
      'sales.order lines.site=sales.orders.site',
    ].sort());
  });

  test('comma joins in WHERE, USING, and a subquery in its own scope', () => {
    assert.deepEqual(pairs('select * from batches b, parts p where b.part_no = p.part_number and b.made_on > \'2026-01-01\''), ['batches.part_no=parts.part_number']);
    assert.deepEqual(pairs('SELECT * FROM receipts JOIN lines USING (line_id, site)'), ['lines.line_id=receipts.line_id', 'lines.site=receipts.site']);
    assert.deepEqual(pairs(`
      SELECT a.asset_id FROM assets a
      WHERE a.site_code IN (SELECT s.site_code FROM sites s JOIN regions r ON r.region_id = s.region_id)`), ['regions.region_id=sites.region_id']);
    // A correlated subquery resolves the outer alias.
    assert.deepEqual(pairs('select * from orders o where exists (select 1 from lines l where l.order_no = o.order_no)'), ['lines.order_no=orders.order_no']);
  });

  test('values are never read: literals, functions and expressions are no join', () => {
    assert.deepEqual(pairs('select * from a join b on upper(a.code) = b.code'), [], 'through a function');
    assert.deepEqual(pairs('select * from a join b on a.n + 1 = b.n'), [], 'through arithmetic');
    assert.deepEqual(pairs('select * from a where a.code = \'PN-0042\''), [], 'a literal');
    assert.ok(tokens('select \'PN-0042\', 42 from a').filter((t) => t.kind === 'literal').every((t) => t.text === ''), 'a literal\'s value is never kept');
    assert.deepEqual(pairs('-- a.x = b.y\nselect * from a /* join b on a.x = b.y */'), [], 'comments');
  });

  test('a statement that cannot be followed is said, not half-read', () => {
    assert.equal(joinsOf('select * from (select * from a join b on a.x = b.y').unread, true);
    assert.equal(joinsOf('select * from a join b on a.x = b.y').unread, false);
  });
});
