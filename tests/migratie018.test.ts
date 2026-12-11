// Migratie 018 (publicatie) en terugdraaien: alleen de publicatieregistratie verdwijnt; projecten, concepten,
// besluiten en bestanden blijven ongewijzigd.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { migreer, pool } from '../api/src/db.ts';
import { ROOT } from '../api/src/config.ts';

const TERUG = readFileSync(join(ROOT, 'db', 'terugdraaien', '018_publicatie.sql'), 'utf8');
async function terugdraaien() {
  const x = await pool.connect();
  try { await x.query('BEGIN'); await x.query(TERUG); await x.query('COMMIT'); } catch (e) { await x.query('ROLLBACK'); throw e; } finally { x.release(); }
}
const tabellen = async () => (await pool.query("SELECT to_regclass('public.publicatie') IS NOT NULL AND to_regclass('public.website') IS NOT NULL AS b")).rows[0].b as boolean;
const vinger = async () => (await pool.query(`SELECT md5(string_agg(t, '|' ORDER BY t)) AS v FROM (
  SELECT 'f' || id AS t FROM bestand UNION ALL SELECT 'b' || id FROM besluit
  UNION ALL SELECT 'p' || id || status FROM project UNION ALL SELECT 'c' || id || status FROM concept) x`)).rows[0].v as string;
before(async () => { await migreer(); });

test('terugdraaien en opnieuw migreren: alleen publicatie en website', async () => {
  const voor = await vinger();
  await terugdraaien();
  assert.equal(await tabellen(), false);
  assert.equal(await vinger(), voor);
  assert.deepEqual(await migreer(), ['018_publicatie.sql']);
  assert.equal(await tabellen(), true); assert.equal(await vinger(), voor);
});
