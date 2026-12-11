// Migratie 019 (project overzetten) en terugdraaien: alleen de functie en de vastgezette vormgeving verdwijnen.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { migreer, pool } from '../api/src/db.ts';
import { ROOT } from '../api/src/config.ts';

const TERUG = readFileSync(join(ROOT, 'db', 'terugdraaien', '019_project_overzetten.sql'), 'utf8');
const kolom = async () => (await pool.query("SELECT 1 FROM information_schema.columns WHERE table_name = 'project' AND column_name = 'vormgeving'")).rowCount === 1;
const functie = async () => (await pool.query("SELECT to_regprocedure('app.zet_project_over(uuid,uuid)') IS NOT NULL AS b")).rows[0].b as boolean;
before(async () => { await migreer(); });

test('terugdraaien en opnieuw migreren: alleen vormgeving en de overzetfunctie', async () => {
  const x = await pool.connect();
  try { await x.query('BEGIN'); await x.query(TERUG); await x.query('COMMIT'); } catch (e) { await x.query('ROLLBACK'); throw e; } finally { x.release(); }
  assert.equal(await kolom(), false); assert.equal(await functie(), false);
  assert.deepEqual(await migreer(), ['019_project_overzetten.sql']);
  assert.equal(await kolom(), true); assert.equal(await functie(), true);
});

test('overzetten via de functie alleen voor platformbeheer', async () => {
  const x = await pool.connect();
  try {
    await x.query('BEGIN'); await x.query('SET LOCAL ROLE studio_app');
    await x.query("SELECT set_config('app.gebruiker', '00000000-0000-0000-0000-000000000000', true)");
    await assert.rejects(x.query("SELECT app.zet_project_over('00000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-000000000002')"), /voorbehouden aan platformbeheer/);
  } finally { await x.query('ROLLBACK'); x.release(); }
});
