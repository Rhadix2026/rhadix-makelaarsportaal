// Publicatie: publicatieversie uit een geaccepteerd concept (zelfde invoer, alleen publicatie-instellingen anders),
// vergelijking met de goedgekeurde preview, publiceren/terugzetten (atomaire wissel in de websitemap), openbaar
// maken, en de rechten. Bouwt echt met de generator (Markt 27, ±3 minuten).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, readlinkSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { bouwApp } from '../api/src/server.ts';
import { migreer, pool } from '../api/src/db.ts';
import { wekVerwerker } from '../api/src/aanlevering.ts';
import { config } from '../api/src/config.ts';
import { opslagPad } from '../api/src/opslag.ts';
import { alleBestanden, normaliseerHtml, omschrijvingUitTekst, vergelijkSites } from '../api/src/sitevergelijking.ts';
import { login, maakGebruiker, maakKantoorDirect } from './hulp.ts';

// ── Zonder generator ─────────────────────────────────────────────────────
test('omschrijving: letterlijke zinnen uit de brochure, hooguit ±160 tekens', () => {
  const t = 'Verscholen achter eeuwenoude eiken ligt een **uitzonderlijk** mooi erf. Een plek waar rust en ruimte samenkomen. Hier ervaart u de vrijheid van het buitengebied, omringd door natuur en met vergezichten.';
  assert.equal(omschrijvingUitTekst(t), 'Verscholen achter eeuwenoude eiken ligt een uitzonderlijk mooi erf. Een plek waar rust en ruimte samenkomen.');
  const lang = omschrijvingUitTekst(`${'woord '.repeat(60)}einde.`)!;
  assert.ok(lang.length <= 160 && lang.endsWith('…'));
  assert.equal(omschrijvingUitTekst('  '), null);
});

test('vergelijking: alleen adres, indexering en omschrijving mogen verschillen', () => {
  const maak = (html: string, robots: string, beeld = 'a') => {
    const d = mkdtempSync(join(tmpdir(), 'site-')); mkdirSync(join(d, 'img'));
    writeFileSync(join(d, 'index.html'), html); writeFileSync(join(d, 'robots.txt'), robots); writeFileSync(join(d, 'img', 'x.webp'), beeld); return d;
  };
  const kop = (adres: string, extra: string) => `<head><meta name="robots" content="noindex, nofollow">${extra}<link rel="canonical" href="${adres}"><meta property="og:url" content="${adres}"></head><body><p>Tekst</p></body>`;
  const a = maak(kop('https://concept-x.invalid/', ''), 'Disallow: /');
  const b = maak(kop('https://woning.nl/', '<meta name="description" content="Omschrijving">').replace('<meta name="robots" content="noindex, nofollow">', ''), 'Allow: /');
  const v = vergelijkSites(a, b, 'https://concept-x.invalid/', 'https://woning.nl/');
  assert.equal(v.gelijk, true, JSON.stringify(v.verschillen));
  assert.ok(v.verwacht.includes('robots.txt'));
  // Een tekstwijziging of een ander beeld is een verschil.
  const c = maak(kop('https://woning.nl/', '').replace('Tekst', 'Andere tekst'), 'Allow: /', 'b');
  const w = vergelijkSites(a, c, 'https://concept-x.invalid/', 'https://woning.nl/');
  assert.equal(w.gelijk, false);
  assert.deepEqual(w.verschillen.map((x) => x.pad).sort(), ['img/x.webp', 'index.html']);
  assert.equal(normaliseerHtml('<a href="https://woning.nl/x">', 'https://woning.nl/'), '<a href="https://§/x">');
});

// ── Met de generator (praktijkvoorbeeld Markt 27) ──────────────────────────
const BROCHURE = join(homedir(), 'Backups', 'ai-storytelling-nulmeting-2026-11-05', 'brochures', 'markt-27-wolvega-brochure.pdf');
const app = bouwApp();
let A = '', B = '', P = '';
const c: Record<string, string> = {};
before(async () => {
  await migreer();
  A = await maakKantoorDirect('Linde Makelaars', 'linde-makelaars');
  B = await maakKantoorDirect('Kantoor B', 'kantoor-b');
  await pool.query("UPDATE kantoor SET merkkleur = '#04158A', detailkleur = '#F02B89', telefoon = '0561 000000', email = 'info@linde.invalid' WHERE id = $1", [A]);
  await maakGebruiker('beheer@studio.test', { platform: true });
  await maakGebruiker('a@studio.test', { kantoren: [[A, 'makelaar']] });
  await maakGebruiker('b@studio.test', { kantoren: [[B, 'makelaar']] });
  await maakGebruiker('kb@studio.test', { kantoren: [[A, 'kantoorbeheerder']] });
  for (const e of ['beheer', 'a', 'b', 'kb']) c[e] = await login(app, `${e}@studio.test`);
});
after(() => app.close());
const req = (wie: string, method: 'GET' | 'POST' | 'PUT', url: string, payload?: object) => app.inject({ method, url, headers: { cookie: c[wie] }, payload });
const overzicht = async () => (await req('beheer', 'GET', `/api/projecten/${P}/publicatie`)).json();
const sha = (p: string) => createHash('sha256').update(readFileSync(p)).digest('hex');

test('Markt 27: publicatieversie gelijk aan de preview, publiceren, openbaar maken, terugzetten', { skip: !existsSync(BROCHURE) && 'brochure niet lokaal', timeout: 900_000 }, async () => {
  // VP 13: een SVG-logo van het kantoor (in de opslag 0600) moet leesbaar in de website terechtkomen.
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="60" viewBox="0 0 120 60"><rect width="120" height="60" fill="#0B233A"/></svg>';
  assert.equal((await app.inject({ method: 'POST', url: `/api/kantoren/${A}/logo`, headers: { cookie: c.beheer, 'content-type': 'image/svg+xml' }, payload: svg })).statusCode, 200);
  P = (await req('beheer', 'POST', '/api/projecten', { kantoor_id: A, naam: 'Markt 27' })).json().id;
  await app.inject({ method: 'POST', url: `/api/projecten/${P}/bestanden?soort=brochure`, headers: { cookie: c.beheer, 'content-type': 'application/pdf' }, payload: readFileSync(BROCHURE) });
  await req('beheer', 'POST', `/api/projecten/${P}/verwerkingen`, { soort: 'brochure-import' });
  await wekVerwerker();
  assert.equal((await req('beheer', 'POST', `/api/projecten/${P}/snelle-beoordeling`, { overnemen: true })).statusCode, 200);

  // Geen publicatie zonder geaccepteerd concept.
  assert.equal((await req('beheer', 'POST', `/api/projecten/${P}/publicaties`, {})).statusCode, 409);
  assert.equal((await req('beheer', 'POST', `/api/projecten/${P}/concepten`)).statusCode, 202);
  await wekVerwerker();
  const k1 = (await req('beheer', 'GET', `/api/projecten/${P}/concepten`)).json().concepten[0];
  assert.equal((await req('beheer', 'POST', `/api/projecten/${P}/publicaties`, { concept_id: k1.id })).statusCode, 409, 'concept nog niet geaccepteerd');
  assert.equal((await req('kb', 'PUT', `/api/concepten/${k1.id}/beoordeling`, { besluit: 'geaccepteerd', motivering: 'akkoord' })).statusCode, 200);
  const k = (await pool.query('SELECT map FROM concept WHERE id = $1', [k1.id])).rows[0];
  const slug = (await pool.query('SELECT slug FROM project WHERE id = $1', [P])).rows[0].slug;
  const conceptManifest = opslagPad(`${k.map}/woning/${slug}/manifest.json`);
  const voor = sha(conceptManifest);

  // Rechten: alleen platformbeheer maakt en publiceert; een ander kantoor ziet niets.
  assert.equal((await req('a', 'POST', `/api/projecten/${P}/publicaties`, {})).statusCode, 403);
  assert.equal((await req('kb', 'POST', `/api/projecten/${P}/publicaties`, {})).statusCode, 403);
  assert.equal((await req('b', 'GET', `/api/projecten/${P}/publicatie`)).statusCode, 404);
  assert.equal((await req('a', 'GET', `/api/projecten/${P}/publicatie`)).statusCode, 200, 'het eigen kantoor kijkt mee');
  assert.equal((await req('beheer', 'POST', `/api/projecten/${P}/publicaties`, { omschrijving: 'te kort' })).statusCode, 400);

  // p1: proefversie (geen domein, rechten niet bevestigd): gelijk aan de preview, niet publiceerbaar.
  assert.equal((await req('beheer', 'POST', `/api/projecten/${P}/publicaties`, {})).statusCode, 202);
  await wekVerwerker();
  let o = await overzicht();
  assert.equal(o.laatste_fout, null, JSON.stringify(o.laatste_fout));
  const p1 = o.versies[0];
  assert.equal(p1.versie, 1);
  assert.equal(p1.vergelijking.gelijk, true, JSON.stringify(p1.vergelijking.verschillen));
  assert.equal(p1.publiceerbaar, false); assert.equal(p1.indexeren, false);
  assert.ok(p1.redenen.some((r: string) => /websiteadres/.test(r)) && p1.redenen.some((r: string) => /Publicatierechten/.test(r)));
  assert.ok(p1.omschrijving && p1.omschrijving.length <= 160, 'omschrijving uit de brochuretekst');
  const html1 = readFileSync(join(config.websites, slug, 'versies', 'p1', 'index.html'), 'utf8');
  assert.match(html1, /<meta name="description" content="/); assert.match(html1, /noindex/);
  assert.equal(sha(conceptManifest), voor, 'het manifest van het concept blijft onaangeroerd');
  assert.equal(o.website.actief, null, 'een nieuwe versie is niet vanzelf actief');

  // Eindcontrole: afgeschermd zoals de preview (online altijd aan; hier tijdelijk aangezet).
  const vorig = config.voorbeeldAfgeschermd;
  config.voorbeeldAfgeschermd = true;
  try {
    const r = await req('beheer', 'GET', `/api/publicatie/${p1.controle_token}/`);
    assert.equal(r.statusCode, 200); assert.match(String(r.headers['set-cookie']), /Path=\/api\/publicatie\//);
    assert.match(String(r.headers['x-robots-tag']), /noindex/);
    assert.equal((await req('a', 'GET', `/api/publicatie/${p1.controle_token}/`)).statusCode, 200);
    assert.equal((await req('b', 'GET', `/api/publicatie/${p1.controle_token}/`)).statusCode, 404);
    assert.equal((await app.inject({ method: 'GET', url: `/api/publicatie/${p1.controle_token}/` })).statusCode, 404, 'zonder aanmelding');
    assert.equal((await req('beheer', 'GET', `/api/publicatie/${p1.controle_token}/../../../../etc/passwd`)).statusCode, 404);
  } finally { config.voorbeeldAfgeschermd = vorig; }

  // Publiceren van de proefversie mag zolang de site afgeschermd is; altijd met bevestiging.
  assert.equal((await req('beheer', 'PUT', `/api/projecten/${P}/website/actief`, { publicatie_id: p1.id })).statusCode, 409);
  assert.equal((await req('a', 'PUT', `/api/projecten/${P}/website/actief`, { publicatie_id: p1.id, bevestigd: true })).statusCode, 403);
  assert.equal((await req('beheer', 'PUT', `/api/projecten/${P}/website/actief`, { publicatie_id: p1.id, bevestigd: true })).statusCode, 200);
  const link = join(config.websites, slug, 'actief');
  assert.ok(lstatSync(link).isSymbolicLink()); assert.equal(readlinkSync(link), 'versies/p1');
  // Openbaar maken kan niet met een proefversie.
  assert.equal((await req('beheer', 'PUT', `/api/projecten/${P}/website/openbaar`, { openbaar: true, bevestigd: true, motivering: 'akkoord' })).statusCode, 409);

  // Domein, rechten en bevestigde kenmerken: p2 is publiceerbaar en te indexeren, met dezelfde inhoud.
  assert.equal((await req('beheer', 'PUT', `/api/projecten/${P}/beslissingen/websiteadres`, { domein: 'markt27wolvega.nl' })).statusCode, 200);
  assert.equal((await req('beheer', 'PUT', `/api/projecten/${P}/beslissingen/rechten`, { bevestigd: true, motivering: 'Toestemming Linde (test)' })).statusCode, 200);
  await pool.query("UPDATE gegeven SET status = 'goedgekeurd' WHERE project_id = $1 AND status = 'overgenomen'", [P]);
  assert.equal((await req('beheer', 'POST', `/api/projecten/${P}/publicaties`, {})).statusCode, 202);
  await wekVerwerker();
  o = await overzicht();
  assert.equal(o.laatste_fout?.fout ?? null, null);
  const p2 = o.versies[0];
  assert.equal(p2.versie, 2);
  assert.equal(p2.vergelijking.gelijk, true, JSON.stringify(p2.vergelijking.verschillen));
  assert.equal(p2.indexeren, true); assert.equal(p2.publiceerbaar, true, JSON.stringify(p2.redenen));
  const html2 = readFileSync(join(config.websites, slug, 'versies', 'p2', 'index.html'), 'utf8');
  assert.match(html2, /<link rel="canonical" href="https:\/\/markt27wolvega\.nl\/">/); assert.doesNotMatch(html2, /noindex/);
  assert.match(readFileSync(join(config.websites, slug, 'versies', 'p2', 'robots.txt'), 'utf8'), /Sitemap: https:\/\/markt27wolvega\.nl\/sitemap\.xml/);
  assert.equal((await req('beheer', 'PUT', `/api/projecten/${P}/website/actief`, { publicatie_id: p2.id, bevestigd: true })).statusCode, 200);
  assert.equal(readlinkSync(link), 'versies/p2');
  assert.equal((await req('beheer', 'PUT', `/api/projecten/${P}/website/openbaar`, { openbaar: true, bevestigd: true })).statusCode, 400, 'zonder motivering');
  assert.equal((await req('beheer', 'PUT', `/api/projecten/${P}/website/openbaar`, { openbaar: true, bevestigd: true, motivering: 'akkoord opdrachtgever (test)' })).statusCode, 200);
  assert.ok(existsSync(join(config.websites, slug, 'openbaar')));
  o = await overzicht();
  assert.equal(o.website.openbaar, true); assert.equal(o.website.status, 'live'); assert.deepEqual(o.website.schijf, { actief_versie: 2, openbaar: true });

  // Openbaar: een proefversie kan niet meer actief worden; terugzetten naar een publiceerbare versie wel.
  assert.equal((await req('beheer', 'PUT', `/api/projecten/${P}/website/actief`, { publicatie_id: p1.id, bevestigd: true })).statusCode, 409);
  assert.equal((await req('beheer', 'POST', `/api/projecten/${P}/publicaties`, { omschrijving: 'Ruim appartement aan de Markt in Wolvega, dichtbij winkels en voorzieningen.' })).statusCode, 202);
  await wekVerwerker();
  const p3 = (await overzicht()).versies[0];
  assert.equal(p3.publiceerbaar, true); assert.equal(p3.omschrijving, 'Ruim appartement aan de Markt in Wolvega, dichtbij winkels en voorzieningen.');
  // VP 21: tijdens een herziening van een openbare site mag de status verschuiven; na het activeren weer 'live'.
  await pool.query("UPDATE project SET status = 'publicatiecontrole' WHERE id = $1", [P]);
  assert.equal((await req('beheer', 'PUT', `/api/projecten/${P}/website/actief`, { publicatie_id: p3.id, bevestigd: true })).statusCode, 200);
  assert.equal((await pool.query('SELECT status FROM project WHERE id = $1', [P])).rows[0].status, 'live', 'na activeren op een openbare website: live');
  // VP 13: alles in de websitemap is leesbaar voor de webserver (andere gebruiker), ook het logo.
  for (const v of readdirSync(join(config.websites, slug, 'versies'))) {
    const onleesbaar = alleBestanden(join(config.websites, slug, 'versies', v)).filter((f) => (statSync(join(config.websites, slug, 'versies', v, f)).mode & 0o004) === 0);
    assert.deepEqual(onleesbaar, [], `versie ${v}: alles leesbaar`);
  }
  assert.ok(readdirSync(join(config.websites, slug, 'versies', 'p3', 'img')).some((f) => f.startsWith('makelaar-logo')), 'het logo staat in de website');
  assert.equal((await req('beheer', 'PUT', `/api/projecten/${P}/website/actief`, { publicatie_id: p2.id, bevestigd: true })).statusCode, 200);
  assert.equal(readlinkSync(link), 'versies/p2');
  const log = (await pool.query("SELECT handeling FROM besluit WHERE project_id = $1 AND onderwerp = 'website' ORDER BY op, id", [P])).rows.map((r) => r.handeling);
  assert.deepEqual(log, ['p1 gepubliceerd', 'p2 gepubliceerd', 'openbaar gemaakt', 'p3 gepubliceerd', 'p2 teruggezet']);

  // Versies zijn onveranderlijk (geen UPDATE/DELETE voor de app-rol).
  const x = await pool.connect();
  try {
    await x.query('BEGIN'); await x.query('SET LOCAL ROLE studio_app');
    await assert.rejects(x.query('UPDATE publicatie SET publiceerbaar = true WHERE id = $1', [p1.id]), /permission denied/);
  } finally { await x.query('ROLLBACK'); x.release(); }
  // Weer afschermen: het bestand 'openbaar' verdwijnt; de webserver vraagt dan weer een wachtwoord.
  assert.equal((await req('beheer', 'PUT', `/api/projecten/${P}/website/openbaar`, { openbaar: false, bevestigd: true, motivering: 'test' })).statusCode, 200);
  assert.ok(!existsSync(join(config.websites, slug, 'openbaar')));
});
