// Handmatige correctie van de fotocategorie: alleen wie het project mag produceren, bewaart het voorstel, en een nieuwe
// classificatie overschrijft de correctie niet. Synthetische foto; geen klantmateriaal.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { sharp } from '../api/src/generator.ts';
import { bouwApp } from '../api/src/server.ts';
import { migreer, pool } from '../api/src/db.ts';
import { login, maakGebruiker, maakKantoorDirect } from './hulp.ts';

const app = bouwApp();
const c: Record<string, string> = {};
let P = '', F = '';
before(async () => {
  await migreer();
  const A = await maakKantoorDirect('Fotokantoor', 'fotokantoor');
  await maakGebruiker('foto-beheer@studio.test', { platform: true });
  const B = await maakKantoorDirect('Ander kantoor', 'ander-fotokantoor');
  await maakGebruiker('foto-lezer@studio.test', { kantoren: [[B, 'makelaar']] });
  for (const e of ['foto-beheer', 'foto-lezer']) c[e] = await login(app, `${e}@studio.test`);
  P = (await app.inject({ method: 'POST', url: '/api/projecten', headers: { cookie: c['foto-beheer'] }, payload: { kantoor_id: A, naam: 'Fototest' } })).json().id;
  const jpg = await (sharp({ create: { width: 1600, height: 1000, channels: 3, background: '#6a8f5a' } } as never).jpeg().toBuffer() as Promise<Buffer>);
  const r = await app.inject({ method: 'POST', url: `/api/projecten/${P}/bestanden?soort=foto`, headers: { cookie: c['foto-beheer'], 'content-type': 'image/jpeg', 'x-bestandsnaam': 'erf.jpg' }, payload: jpg });
  F = r.json().bestand?.id;
  await pool.query(`UPDATE bestand SET classificatie = '{"categorie":"woonkamer","score":0.4,"controle":true,"model":"test"}' WHERE id = $1`, [F]);
});
after(() => app.close());

const zet = (wie: string, categorie: string) => app.inject({ method: 'PUT', url: `/api/bestanden/${F}/categorie`, headers: { cookie: c[wie] }, payload: { categorie } });

test('fotocategorie handmatig corrigeren', async () => {
  assert.ok(F, 'foto geüpload');
  assert.equal((await zet('foto-beheer', 'bestaat-niet')).statusCode, 400);
  assert.notEqual((await zet('foto-lezer', 'luchtfoto')).statusCode, 200, 'een ander kantoor mag niet corrigeren');
  assert.equal((await zet('foto-beheer', 'luchtfoto')).statusCode, 200);
  const k = (await pool.query('SELECT classificatie FROM bestand WHERE id = $1', [F])).rows[0].classificatie;
  assert.equal(k.categorie, 'luchtfoto'); assert.equal(k.controle, false); assert.equal(k.handmatig.was.categorie, 'woonkamer');
  // Een nieuwe classificatie (zelfde UPDATE als de verwerking) laat de correctie staan.
  await pool.query(`UPDATE bestand SET classificatie = $2 WHERE id = $1 AND NOT coalesce(classificatie ? 'handmatig', false)`, [F, JSON.stringify({ categorie: 'keuken' })]);
  assert.equal((await pool.query('SELECT classificatie FROM bestand WHERE id = $1', [F])).rows[0].classificatie.categorie, 'luchtfoto');
});
