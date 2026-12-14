// Project overzetten naar een ander makelaarskantoor: alles blijft behouden (bestanden, gegevens, besluiten,
// redactie, concepten, publicaties), de toegang gaat mee, de goedgekeurde vormgeving blijft vast, en een nieuw
// concept krijgt de contactgegevens en het logo van het nieuwe kantoor. Bouwt echt (Markt 27, ±3 minuten).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { bouwApp } from '../api/src/server.ts';
import { migreer, pool } from '../api/src/db.ts';
import { wekVerwerker } from '../api/src/aanlevering.ts';
import { opslagPad } from '../api/src/opslag.ts';
import { sharp } from '../api/src/generator.ts';
import { login, maakGebruiker, maakKantoorDirect } from './hulp.ts';

const BROCHURE = join(homedir(), 'Backups', 'ai-storytelling-nulmeting-2026-11-05', 'brochures', 'markt-27-wolvega-brochure.pdf');
const app = bouwApp();
let A = '', B = '', P = '';
const c: Record<string, string> = {};
before(async () => {
  await migreer();
  // A: het (test)kantoor zonder huisstijlkleur; B: het werkelijke kantoor, met eigen kleur, contactgegevens en logo.
  A = await maakKantoorDirect('Testkantoor', 'testkantoor');
  B = await maakKantoorDirect('Linde Makelaars', 'linde-makelaars');
  await pool.query("UPDATE kantoor SET telefoon = '0600000000', email = 'test@test.invalid' WHERE id = $1", [A]);
  await pool.query("UPDATE kantoor SET merkkleur = '#04158A', detailkleur = '#F02B89', telefoon = '0561 612345', email = 'info@linde.invalid', website = 'https://linde.invalid', adresregels = ARRAY['Markt 1', '8471 AA Wolvega'] WHERE id = $1", [B]);
  await maakGebruiker('beheer@studio.test', { platform: true });
  await maakGebruiker('a@studio.test', { kantoren: [[A, 'kantoorbeheerder']] });
  await maakGebruiker('b@studio.test', { kantoren: [[B, 'kantoorbeheerder']] });
  for (const e of ['beheer', 'a', 'b']) c[e] = await login(app, `${e}@studio.test`);
});
after(() => app.close());
const req = (wie: string, method: 'GET' | 'POST' | 'PUT', url: string, payload?: object) => app.inject({ method, url, headers: { cookie: c[wie] }, payload });
const sha = (p: string) => createHash('sha256').update(readFileSync(p)).digest('hex');
const tel = async () => (await pool.query(`SELECT (SELECT count(*) FROM bestand WHERE project_id = $1) b, (SELECT count(*) FROM gegeven WHERE project_id = $1) g,
  (SELECT count(*) FROM besluit WHERE project_id = $1) bs, (SELECT count(*) FROM concept WHERE project_id = $1) k, (SELECT count(*) FROM redactie WHERE project_id = $1) r,
  (SELECT count(*) FROM publicatie WHERE project_id = $1) pu, (SELECT count(*) FROM verwerking WHERE project_id = $1) v`, [P])).rows[0];
const stijl = (html: string) => html.match(/<style>[\s\S]*?<\/style>/)![0];

test('Markt 27: overzetten naar het juiste kantoor, alles behouden, contact en logo van het nieuwe kantoor', { skip: !existsSync(BROCHURE) && 'brochure niet lokaal', timeout: 900_000 }, async () => {
  P = (await req('beheer', 'POST', '/api/projecten', { kantoor_id: A, naam: 'Markt 27' })).json().id;
  await app.inject({ method: 'POST', url: `/api/projecten/${P}/bestanden?soort=brochure`, headers: { cookie: c.beheer, 'content-type': 'application/pdf' }, payload: readFileSync(BROCHURE) });
  await req('beheer', 'POST', `/api/projecten/${P}/verwerkingen`, { soort: 'brochure-import' });
  await wekVerwerker();
  // Een handmatige redactiewijziging die behouden moet blijven.
  const red = (await req('beheer', 'GET', `/api/projecten/${P}/redactie`)).json();
  const h = red.hoofdstukken.find((x: { soort: string }) => x.soort === 'hoofdstuk');
  assert.equal((await req('beheer', 'PUT', `/api/projecten/${P}/redactie/tekst/${h.id}`, { titel: 'Handmatige titel' })).statusCode, 200);
  assert.equal((await req('beheer', 'POST', `/api/projecten/${P}/snelle-beoordeling`, { overnemen: true })).statusCode, 200);
  assert.equal((await req('beheer', 'POST', `/api/projecten/${P}/concepten`)).statusCode, 202);
  await wekVerwerker();
  const k1 = (await req('beheer', 'GET', `/api/projecten/${P}/concepten`)).json().concepten[0];
  assert.equal((await req('a', 'PUT', `/api/concepten/${k1.id}/beoordeling`, { besluit: 'geaccepteerd', motivering: 'akkoord' })).statusCode, 200);
  assert.equal((await req('beheer', 'POST', `/api/projecten/${P}/publicaties`, {})).statusCode, 202);
  await wekVerwerker();
  const slug = (await pool.query('SELECT slug FROM project WHERE id = $1', [P])).rows[0].slug;
  const k1map = (await pool.query('SELECT map FROM concept WHERE id = $1', [k1.id])).rows[0].map;
  const html1 = readFileSync(opslagPad(`${k1map}/site/index.html`), 'utf8');
  assert.match(html1, /0600000000|06 00000000|tel:\+31600000000/);
  const voor = await tel(), manifest1 = sha(opslagPad(`${k1map}/woning/${slug}/manifest.json`));

  // Logo van het nieuwe kantoor (PNG).
  const png = await (sharp as unknown as (o: object) => { png: () => { toBuffer: () => Promise<Buffer> } })({ create: { width: 400, height: 120, channels: 4, background: { r: 4, g: 21, b: 138, alpha: 1 } } }).png().toBuffer();
  assert.equal((await app.inject({ method: 'POST', url: `/api/kantoren/${B}/logo`, headers: { cookie: c.beheer, 'content-type': 'image/png' }, payload: png })).statusCode, 200);

  // Controle vooraf: de kantoorregistratie wijkt af van de brochure (testkantoor).
  const vooraf = (await req('beheer', 'GET', `/api/projecten/${P}/kantoor`)).json();
  assert.ok(vooraf.kandidaten.some((k: { id: string }) => k.id === B));
  assert.ok(vooraf.controle.velden.some((v: { status: string }) => v.status === 'verschil'));
  assert.deepEqual((await req('a', 'GET', `/api/projecten/${P}/kantoor`)).json().kandidaten, [], 'alleen platformbeheer ziet de kandidaten');

  // Alleen platformbeheer, met reden en bevestiging.
  assert.equal((await req('a', 'PUT', `/api/projecten/${P}/kantoor`, { kantoor_id: B, bevestigd: true, motivering: 'x y z' })).statusCode, 403);
  assert.equal((await req('beheer', 'PUT', `/api/projecten/${P}/kantoor`, { kantoor_id: B, motivering: 'onder testkantoor aangemaakt' })).statusCode, 409);
  assert.equal((await req('beheer', 'PUT', `/api/projecten/${P}/kantoor`, { kantoor_id: B, bevestigd: true })).statusCode, 400);
  const r = await req('beheer', 'PUT', `/api/projecten/${P}/kantoor`, { kantoor_id: B, bevestigd: true, motivering: 'onder testkantoor aangemaakt' });
  assert.equal(r.statusCode, 200, r.body);
  assert.equal(r.json().project.vormgeving.vast, true);
  assert.equal(r.json().project.vormgeving.huisstijl, null, 'goedgekeurd concept had de profielkleuren');
  assert.equal(r.json().controle.logo_op_website, 'kantoor');

  // Alles behouden; alle rijen bij het nieuwe kantoor; toegang gaat mee.
  assert.deepEqual(await tel(), { ...voor, bs: String(Number(voor.bs) + 1) }, 'alleen het besluit "overgezet" erbij');
  for (const t of ['aanlevering', 'besluit', 'bestand', 'concept', 'gegeven', 'publicatie', 'redactie', 'verwerking', 'website'])
    assert.equal((await pool.query(`SELECT count(*)::int AS n FROM ${t} WHERE project_id = $1 AND kantoor_id <> $2`, [P, B])).rows[0].n, 0, `${t} volgt het kantoor`);
  assert.equal(sha(opslagPad(`${k1map}/woning/${slug}/manifest.json`)), manifest1, 'goedgekeurd concept ongewijzigd');
  assert.equal((await pool.query('SELECT slug FROM project WHERE id = $1', [P])).rows[0].slug, slug, 'korte naam (en websitemap) blijven');
  assert.equal((await req('a', 'GET', `/api/projecten/${P}`)).statusCode, 404, 'het oude kantoor ziet het project niet meer');
  assert.equal((await req('b', 'GET', `/api/projecten/${P}`)).statusCode, 200, 'het nieuwe kantoor wel');
  assert.equal((await req('b', 'GET', `/api/projecten/${P}/publicatie`)).json().versies.length, 1);
  const log = (await pool.query("SELECT waarde FROM besluit WHERE project_id = $1 AND onderwerp = 'kantoor'", [P])).rows[0].waarde;
  assert.equal(log.van.naam, 'Testkantoor'); assert.equal(log.naar.naam, 'Linde Makelaars');
  assert.equal((await req('beheer', 'PUT', `/api/projecten/${P}/kantoor`, { kantoor_id: B, bevestigd: true, motivering: 'nogmaals' })).statusCode, 409);

  // Opnieuw genereren: contactgegevens en logo van het nieuwe kantoor; vormgeving en redactie ongewijzigd.
  assert.equal((await req('beheer', 'POST', `/api/projecten/${P}/snelle-beoordeling`, { overnemen: true })).statusCode, 200);
  assert.equal((await req('beheer', 'POST', `/api/projecten/${P}/concepten`)).statusCode, 202);
  await wekVerwerker();
  const k2 = (await req('beheer', 'GET', `/api/projecten/${P}/concepten`)).json().concepten[0];
  assert.equal(k2.versie, 2);
  const k2map = (await pool.query('SELECT map FROM concept WHERE id = $1', [k2.id])).rows[0].map;
  const woning = JSON.parse(readFileSync(opslagPad(`${k2map}/aanlevering/woning.json`), 'utf8'));
  assert.equal(woning.makelaar.naam, 'Linde Makelaars'); assert.equal(woning.makelaar.telefoon, '0561 612345');
  assert.equal(woning.makelaar.email, 'info@linde.invalid'); assert.equal(woning.makelaar.logo, 'logo.png');
  assert.equal(woning.huisstijl, undefined, 'geen huisstijl van het nieuwe kantoor: vormgeving vast');
  const html2 = readFileSync(opslagPad(`${k2map}/site/index.html`), 'utf8');
  assert.match(html2, /tel:\+31561612345/); assert.match(html2, /info@linde\.invalid/); assert.doesNotMatch(html2, /test@test\.invalid|\+31600000000/);
  assert.ok(readdirSync(opslagPad(`${k2map}/site/img`)).some((f) => f.startsWith('makelaar-logo')), 'logo van het kantoor op de site');
  assert.equal(stijl(html2), stijl(html1), 'vormgeving (CSS) identiek aan het goedgekeurde concept');
  assert.match(html2, /Handmatige titel/, 'redactiewijziging behouden');

  // Vormgeving los vastzetten/vrijgeven (zonder overzetten), alleen platformbeheer, met reden.
  assert.equal((await req('b', 'PUT', `/api/projecten/${P}/vormgeving`, { vast: false, motivering: 'test' })).statusCode, 403);
  assert.equal((await req('beheer', 'PUT', `/api/projecten/${P}/vormgeving`, { vast: true, motivering: 'test' })).statusCode, 409, 'staat al vast');
  assert.equal((await req('beheer', 'PUT', `/api/projecten/${P}/vormgeving`, { vast: false, motivering: 'huisstijl kantoor' })).statusCode, 200);
  assert.equal((await pool.query('SELECT vormgeving FROM project WHERE id = $1', [P])).rows[0].vormgeving, null);
  const vg = await req('beheer', 'PUT', `/api/projecten/${P}/vormgeving`, { vast: true, motivering: 'goedgekeurde vormgeving' });
  assert.equal(vg.statusCode, 200); assert.match(vg.json().vormgeving.bron, /goedgekeurd concept v1/);
  assert.deepEqual((await pool.query("SELECT handeling FROM besluit WHERE project_id = $1 AND onderwerp = 'vormgeving' ORDER BY op, id", [P])).rows.map((r) => r.handeling), ['volgt het kantoor', 'vastgezet']);

  // Opbouw (MP-001): 'verhalend' naast de vastgezette huisstijl; blijft staan bij vrijgeven; terug naar 'standaard'.
  assert.equal((await req('beheer', 'PUT', `/api/projecten/${P}/vormgeving`, { opbouw: 'anders', motivering: 'x' })).statusCode, 400);
  assert.equal((await req('beheer', 'PUT', `/api/projecten/${P}/vormgeving`, { opbouw: 'verhalend', motivering: 'feedback makelaar' })).statusCode, 200);
  const na = (await pool.query('SELECT vormgeving FROM project WHERE id = $1', [P])).rows[0].vormgeving;
  assert.equal(na.opbouw, 'verhalend'); assert.equal(na.vast, true, 'huisstijl blijft vast');
  assert.equal((await req('beheer', 'PUT', `/api/projecten/${P}/vormgeving`, { vast: false, motivering: 'huisstijl kantoor' })).statusCode, 200);
  assert.deepEqual((await pool.query('SELECT vormgeving FROM project WHERE id = $1', [P])).rows[0].vormgeving, { opbouw: 'verhalend' }, 'opbouw blijft staan');
  assert.equal((await req('beheer', 'PUT', `/api/projecten/${P}/vormgeving`, { opbouw: 'standaard', motivering: 'terug' })).statusCode, 200);
  assert.equal((await pool.query('SELECT vormgeving FROM project WHERE id = $1', [P])).rows[0].vormgeving, null);

  // Openingstekst (intro) alleen bij de hero, via de redactie.
  assert.equal((await req('beheer', 'PUT', `/api/projecten/${P}/redactie/tekst/hero`, { intro: 'Een korte openingstekst uit de brochure.' })).statusCode, 200);
  const hoofdstuk = (await pool.query("SELECT sleutel FROM redactie WHERE project_id = $1 AND soort = 'tekst' AND sleutel <> 'hero' LIMIT 1", [P])).rows[0]?.sleutel ?? 'onbekend';
  assert.equal((await req('beheer', 'PUT', `/api/projecten/${P}/redactie/tekst/${hoofdstuk}`, { intro: 'x' })).statusCode >= 400, true, 'intro niet bij een gewoon hoofdstuk');
});

test('vaste projectcompositie (ontwerp.json): gaat mee naar woning.json en telt mee in de vingerafdruk; zonder bestand niets', async () => {
  const { mkdirSync, writeFileSync, rmSync } = await import('node:fs');
  const { vasteCompositie, vingerafdruk } = await import('../api/src/controle.ts');
  const pad = opslagPad(`projecten/${P}/ontwerp.json`);
  assert.deepEqual(vasteCompositie(P), {});
  const c0 = await pool.connect();
  try {
    const voor = await vingerafdruk(c0, P);
    mkdirSync(join(pad, '..'), { recursive: true });
    writeFileSync(pad, JSON.stringify({ ontwerpsysteem: '0', merk: 'Huis *Test*', navigatie: { plaats: false }, compositie: [{ blok: 'hero', props: { media: 'x', titel: 'T' } }], anders: 'genegeerd' }));
    const v = vasteCompositie(P);
    assert.deepEqual(Object.keys(v).sort(), ['compositie', 'merk', 'navigatie', 'ontwerpsysteem']);
    assert.notEqual(await vingerafdruk(c0, P), voor, 'vingerafdruk verandert');
    rmSync(pad);
    assert.equal(await vingerafdruk(c0, P), voor, 'zonder bestand weer gelijk');
  } finally { c0.release(); }
});
