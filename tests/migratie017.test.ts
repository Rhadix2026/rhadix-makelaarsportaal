// Migratie 017 (brochure leidend) en terugdraaien: alleen de redactielaag en de koppelvoorstellen verdwijnen;
// bestanden, besluiten, projecten en concepten blijven ongewijzigd.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { migreer, pool } from '../api/src/db.ts';
import { ROOT } from '../api/src/config.ts';

const TERUG = readFileSync(join(ROOT, 'db', 'terugdraaien', '017_brochure_leidend.sql'), 'utf8');
async function terugdraaien() {
  const x = await pool.connect();
  try { await x.query('BEGIN'); await x.query(TERUG); await x.query('COMMIT'); } catch (e) { await x.query('ROLLBACK'); throw e; } finally { x.release(); }
}
const kolom = async () => (await pool.query("SELECT 1 FROM information_schema.columns WHERE table_name = 'bestand' AND column_name = 'koppeling'")).rowCount === 1;
const tabel = async () => (await pool.query("SELECT to_regclass('public.redactie') IS NOT NULL AS b")).rows[0].b as boolean;
const vinger = async () => (await pool.query(`SELECT md5(string_agg(t, '|' ORDER BY t)) AS v FROM (
  SELECT 'f' || id || coalesce(dubbel_van::text, '') || vervallen AS t FROM bestand UNION ALL SELECT 'b' || id FROM besluit
  UNION ALL SELECT 'p' || id || status FROM project UNION ALL SELECT 'c' || id || status FROM concept) x`)).rows[0].v as string;
before(async () => { await migreer(); });

test('terugdraaien en opnieuw migreren: alleen redactie en koppelvoorstellen', async () => {
  const voor = await vinger();
  await terugdraaien();
  assert.equal(await tabel(), false); assert.equal(await kolom(), false);
  assert.equal(await vinger(), voor);
  assert.deepEqual(await migreer(), ['017_brochure_leidend.sql']);
  assert.equal(await tabel(), true); assert.equal(await kolom(), true); assert.equal(await vinger(), voor);
});
