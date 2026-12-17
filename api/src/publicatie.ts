// Publicatie van woningwebsites vanuit de studio (zie db/migraties/018_publicatie.sql).
//
// Werkwijze (eerst converteren, dan redigeren, dan publiceren):
//   1. Een GEACCEPTEERD concept is de goedgekeurde basis. Wijzigen gaat altijd via de redactie → nieuw concept
//      → beoordelen; de publicatie zelf wijzigt nooit inhoud.
//   2. Publicatieversie maken: de generator bouwt opnieuw uit de bevroren invoer van dat concept (woningmap met
//      manifest en beelden). Alleen het websiteadres, de indexering, de omschrijving voor zoekmachines en de
//      bevestigingsstatus van de feiten wijken af. De uitkomst wordt automatisch vergeleken met de goedgekeurde
//      preview; elk ander verschil maakt de versie niet publiceerbaar.
//   3. Publiceren = deze versie actief maken (de webserver toont <websites>/<slug>/actief). Terugzetten = een
//      eerdere versie weer actief maken. Beide wisselen in één atomaire stap en staan in het besluitenlog.
//   4. Openbaar maken: pas na uitdrukkelijk akkoord. Tot dan toont de webserver de site alleen afgeschermd
//      (wachtwoord, niet indexeren). De studio zet daarvoor het bestand <websites>/<slug>/openbaar.
import { randomBytes } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { extname, join, normalize, sep } from 'node:path';
import type pg from 'pg';
import { audit } from './db.ts';
import { legVast } from './besluiten.ts';
import { config } from './config.ts';
import { opslagPad } from './opslag.ts';
import { tijdelijkAdres } from './publiek.ts';
import { omschrijvingUitTekst } from './sitevergelijking.ts';

type Rij = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

/** Pad binnen de websitemap; nooit erbuiten. */
export function websitePad(rel: string) {
  const p = normalize(join(config.websites, rel));
  if (p !== config.websites && !p.startsWith(config.websites + sep)) throw new Error('pad buiten de websitemap');
  return p;
}
const siteMap = (slug: string) => websitePad(slug);
export const versieMap = (slug: string, versie: number) => `${slug}/versies/p${versie}`;

/** Het concept dat als basis dient: het opgegeven of anders het nieuwste geaccepteerde. */
async function basisConcept(c: pg.PoolClient, projectId: string, conceptId?: unknown) {
  if (conceptId != null && (typeof conceptId !== 'string' || !/^[0-9a-f-]{36}$/i.test(conceptId))) return null;
  return (await c.query(`SELECT id, versie, status, map, generator_commit FROM concept WHERE project_id = $1 ${conceptId ? 'AND id = $2' : "AND status = 'geaccepteerd'"}
    ORDER BY versie DESC LIMIT 1`, conceptId ? [projectId, conceptId] : [projectId])).rows[0] ?? null;
}

/** De bevroren woningmap van een concept (precies één woning per concept). */
function conceptWoning(map: string, slug: string) { return opslagPad(`${map}/woning/${slug}`); }

/** Wat er nog ontbreekt voordat een versie openbaar mag (zonder iets te bouwen). */
export async function voorwaarden(c: pg.PoolClient, projectId: string) {
  const p = (await c.query("SELECT domein, rechten, adres, plaats FROM project WHERE id = $1", [projectId])).rows[0];
  if (!p) return null;
  const onbevestigd = (await c.query(`SELECT label FROM gegeven WHERE project_id = $1 AND sleutel LIKE 'feit.%' AND status = 'overgenomen'
    ORDER BY label`, [projectId])).rows.map((r) => r.label as string);
  const redenen: string[] = [];
  if (!p.domein) redenen.push('Definitief websiteadres (domeinnaam) nog niet vastgelegd');
  if (!p.rechten?.bevestigd) redenen.push("Publicatierechten van foto's en teksten nog niet bevestigd");
  if (onbevestigd.length) redenen.push(`${onbevestigd.length} kenmerk(en) nog niet bevestigd door de makelaar: ${onbevestigd.join(', ')}`);
  if (!p.adres || !p.plaats) redenen.push('Adres of plaats ontbreekt');
  return { domein: p.domein as string | null, rechten: !!p.rechten?.bevestigd, onbevestigd, redenen };
}

/** Vraagt een publicatieversie aan (verwerking in de wachtrij). Alleen platformbeheer (route). */
export async function vraagPublicatieversie(c: pg.PoolClient, gebruiker: string, projectId: string, b: { concept_id?: unknown; omschrijving?: unknown }) {
  const lopend = (await c.query("SELECT id FROM verwerking WHERE project_id = $1 AND status IN ('wachtrij', 'bezig')", [projectId])).rows[0];
  if (lopend) return { fout: 'Er loopt al een verwerking voor dit project', status: 409 };
  const k = await basisConcept(c, projectId, b.concept_id);
  if (!k) return { fout: 'Geen geaccepteerd concept gevonden', status: 409 };
  if (k.status !== 'geaccepteerd') return { fout: `Concept v${k.versie} is niet geaccepteerd; alleen een geaccepteerd concept kan worden gepubliceerd`, status: 409 };
  let omschrijving: string | null = null;
  if (b.omschrijving != null && b.omschrijving !== '') {
    if (typeof b.omschrijving !== 'string') return { fout: 'Ongeldige omschrijving' };
    omschrijving = b.omschrijving.replace(/\s+/g, ' ').trim();
    if (omschrijving.length < 30 || omschrijving.length > 300) return { fout: 'De omschrijving voor zoekmachines telt 30 tot 300 tekens' };
  }
  const p = (await c.query('SELECT kantoor_id FROM project WHERE id = $1', [projectId])).rows[0];
  const nr = (await c.query('SELECT coalesce(max(volgnummer), 0) + 1 AS n FROM verwerking WHERE project_id = $1', [projectId])).rows[0].n;
  const v = (await c.query(`INSERT INTO verwerking (project_id, kantoor_id, soort, volgnummer, aangevraagd_door, opdracht)
    VALUES ($1, $2, 'publicatie', $3, $4, $5) RETURNING id, status, volgnummer`, [projectId, p.kantoor_id, nr, gebruiker, JSON.stringify({ concept_id: k.id, omschrijving })])).rows[0];
  await audit(c, { gebruiker, actie: 'verwerking_publicatie', tabel: 'verwerking', id: v.id, nieuw: { concept: k.versie } });
  return { verwerking: v };
}

/** Voorbereiding in de studio: invoer voor het kindproces (bouwen, toetsen, vergelijken, plaatsen). */
export async function bereidPublicatieVoor(c: pg.PoolClient, v: Rij) {
  const k = await basisConcept(c, v.project_id, v.opdracht?.concept_id);
  if (!k || k.status !== 'geaccepteerd') throw new Error('het concept is niet (meer) geaccepteerd');
  const p = (await c.query('SELECT slug, domein, rechten FROM project WHERE id = $1', [v.project_id])).rows[0];
  const bron = conceptWoning(k.map, p.slug);
  if (!existsSync(join(bron, 'manifest.json'))) throw new Error(`de bevroren invoer van concept v${k.versie} ontbreekt`);
  const manifest = JSON.parse(readFileSync(join(bron, 'manifest.json'), 'utf8'));
  const versie = (await c.query('SELECT coalesce(max(versie), 0) + 1 AS n FROM publicatie WHERE project_id = $1', [v.project_id])).rows[0].n as number;

  // Feiten: dezelfde waarden als in het goedgekeurde concept; alleen de bevestigingsstatus volgt de studio.
  const db = new Map((await c.query("SELECT sleutel, waarde, status FROM gegeven WHERE project_id = $1 AND sleutel LIKE 'feit.%'", [v.project_id])).rows
    .map((r) => [r.sleutel.slice(5), r]));
  const gewijzigd: string[] = [];
  const verificatie: Record<string, string> = {};
  for (const f of manifest.feiten ?? []) {
    const r = db.get(f.sleutel);
    if (!r || r.status === 'afgewezen' || JSON.stringify(r.waarde) !== JSON.stringify(f.waarde)) { gewijzigd.push(f.label ?? f.sleutel); continue; }
    if (f.verificatie !== 'conflict') verificatie[f.sleutel] = r.status === 'goedgekeurd' ? 'bevestigd' : 'onbevestigd';
  }
  if (gewijzigd.length) throw new Error(`gegevens gewijzigd sinds concept v${k.versie} (${gewijzigd.join(', ')}); genereer en beoordeel eerst een nieuw concept`);
  const vw = await voorwaarden(c, v.project_id);
  const alleBevestigd = Object.values(verificatie).every((x) => x === 'bevestigd');
  const indexeren = !!p.domein && !!p.rechten?.bevestigd && alleBevestigd;
  const eersteTekst = manifest.verhaal?.hoofdstukken?.[0]?.alineas?.find((a: Rij) => typeof a.prose === 'string')?.prose ?? '';
  const omschrijving = v.opdracht?.omschrijving ?? omschrijvingUitTekst(eersteTekst);
  const adres = p.domein ? `https://${p.domein}/` : `https://${tijdelijkAdres(v.project_id)}/`;
  const map = `projecten/${v.project_id}/publicaties/p${versie}`;
  return {
    meta: { versie, map, concept: k, domein: p.domein as string | null, indexeren, omschrijving, slug: p.slug as string, redenen: vw!.redenen },
    invoer: { publicatie: {
      bron, woning: opslagPad(`${map}/woning/${p.slug}`), site: opslagPad(`${map}/site`), conceptSite: opslagPad(`${k.map}/site`),
      conceptAdres: manifest.site.canonical, generatorCommit: k.generator_commit, doel: websitePad(versieMap(p.slug, versie)),
      wijziging: { canonical: adres, index: indexeren, omschrijving, verificatie },
    } },
  };
}

/** Na het bouwen: de versie vastleggen (onveranderlijk). */
export async function registreerPublicatie(c: pg.PoolClient, v: Rij, meta: Rij, r: Rij, duur: number) {
  const gebruiker = v.aangevraagd_door as string;
  const blokkerend = r.kwaliteit?.blokkerend?.length ?? 0;
  const redenen: string[] = [...meta.redenen];
  if (!r.vergelijking.gelijk) redenen.push(`Wijkt af van de goedgekeurde preview (${r.vergelijking.verschillen.length} verschil(len)); niet publiceerbaar`);
  if (blokkerend) redenen.push(`${blokkerend} blokkerende melding(en) in de kwaliteitscontrole`);
  if (!meta.indexeren && !redenen.length) redenen.push('Niet te indexeren');
  const publiceerbaar = meta.indexeren && r.vergelijking.gelijk && !blokkerend;
  const token = randomBytes(32).toString('base64url');
  const pub = (await c.query(`INSERT INTO publicatie (project_id, kantoor_id, versie, concept_id, verwerking_id, domein, indexeren, publiceerbaar, redenen, map,
      omschrijving, build_vingerafdruk, site_vingerafdruk, generator_commit, vergelijking, kwaliteit, metingen, controle_token, aangemaakt_door)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19) RETURNING id, versie, publiceerbaar`,
    [v.project_id, v.kantoor_id, meta.versie, meta.concept.id, v.id, meta.domein, meta.indexeren, publiceerbaar, JSON.stringify(redenen), versieMap(meta.slug, meta.versie),
      meta.omschrijving, r.bouw.vingerafdruk, r.site_vingerafdruk, r.generator_commit, JSON.stringify(r.vergelijking), JSON.stringify(r.kwaliteit ?? null),
      JSON.stringify({ totaal_ms: duur, stappen: r.tijden_ms, omvang: r.omvang }), token, gebruiker])).rows[0];
  await c.query(`UPDATE verwerking SET status = 'klaar', klaar_op = now(), duur_ms = $2, stappen = $3, generator_commit = $4, rapport = $5 WHERE id = $1`,
    [v.id, duur, JSON.stringify(r.tijden_ms), r.generator_commit, JSON.stringify({ publicatie: pub.id, versie: pub.versie })]);
  // Alleen naar publicatiecontrole als de website nog niet openbaar is (een openbare site blijft 'live').
  await c.query("UPDATE project SET status = 'publicatiecontrole', gewijzigd_op = now() WHERE id = $1 AND status <> 'live'", [v.project_id]);
  await legVast(c, { project: v.project_id, door: gebruiker, onderwerp: `publicatie p${pub.versie}`, handeling: 'gemaakt',
    waarde: { concept: meta.concept.versie, domein: meta.domein, indexeren: meta.indexeren, publiceerbaar, gelijk_aan_preview: r.vergelijking.gelijk, redenen } });
  return pub;
}

/** Wisselt de actieve versie in de websitemap in één atomaire stap (symlink vervangen). */
function zetActief(slug: string, versie: number | null) {
  const basis = siteMap(slug);
  mkdirSync(basis, { recursive: true });
  const link = join(basis, 'actief');
  if (versie == null) { if (existsSync(link) || isLink(link)) rmSync(link); return; }
  const doel = `versies/p${versie}`;
  if (!existsSync(join(basis, doel, 'index.html'))) throw new Error(`de bestanden van publicatieversie p${versie} ontbreken in de websitemap`);
  const tmp = join(basis, `.actief-${process.pid}-${Date.now()}`);
  symlinkSync(doel, tmp);
  renameSync(tmp, link);
}
const isLink = (p: string) => { try { return lstatSync(p).isSymbolicLink(); } catch { return false; } };

/** Welke versie toont de webserver nu (volgens de websitemap)? */
export function actiefOpSchijf(slug: string) {
  const link = join(siteMap(slug), 'actief');
  if (!isLink(link)) return null;
  const m = readlinkSync(link).match(/^versies\/p(\d+)$/);
  return m ? Number(m[1]) : null;
}
export const openbaarOpSchijf = (slug: string) => existsSync(join(siteMap(slug), 'openbaar'));

/**
 * Publiceren of terugzetten: deze versie wordt de actieve. Een openbare website toont alleen publiceerbare
 * versies voor het vastgelegde domein; zolang de site afgeschermd is, mag ook een proefversie (controle).
 */
export async function activeer(c: pg.PoolClient, gebruiker: string, projectId: string, b: { publicatie_id?: unknown; motivering?: unknown; bevestigd?: unknown }) {
  if (typeof b.publicatie_id !== 'string' || !/^[0-9a-f-]{36}$/i.test(b.publicatie_id)) return { fout: 'Kies een publicatieversie' };
  if (b.bevestigd !== true) return { fout: 'Bevestig het publiceren of terugzetten', status: 409 };
  const pub = (await c.query('SELECT id, versie, publiceerbaar, domein, map FROM publicatie WHERE id = $1 AND project_id = $2', [b.publicatie_id, projectId])).rows[0];
  if (!pub) return { fout: 'Publicatieversie niet gevonden', status: 404 };
  const p = (await c.query('SELECT slug, domein FROM project WHERE id = $1', [projectId])).rows[0];
  const w = (await c.query('SELECT w.*, a.versie AS actief_versie FROM website w LEFT JOIN publicatie a ON a.id = w.actief WHERE w.project_id = $1', [projectId])).rows[0];
  if (w?.actief === pub.id) return { fout: `Versie p${pub.versie} is al actief`, status: 409 };
  if (w?.openbaar && (!pub.publiceerbaar || pub.domein !== p.domein))
    return { fout: `De website is openbaar: alleen een publiceerbare versie voor ${p.domein ?? 'het vastgelegde domein'} kan worden getoond`, status: 409 };
  const motivering = typeof b.motivering === 'string' ? b.motivering.trim() : '';
  const handeling = w?.actief_versie && pub.versie < w.actief_versie ? 'teruggezet' : 'gepubliceerd';
  if (w) await c.query('UPDATE website SET actief = $2, actief_sinds = now(), gewijzigd_door = $3, gewijzigd_op = now() WHERE project_id = $1', [projectId, pub.id, gebruiker]);
  else await c.query('INSERT INTO website (project_id, kantoor_id, actief, actief_sinds, gewijzigd_door) SELECT $1, kantoor_id, $2, now(), $3 FROM project WHERE id = $1', [projectId, pub.id, gebruiker]);
  await legVast(c, { project: projectId, door: gebruiker, onderwerp: 'website', handeling: `p${pub.versie} ${handeling}`,
    waarde: { versie: pub.versie, vorige: w?.actief_versie ?? null, domein: pub.domein, openbaar: !!w?.openbaar }, motivering });
  await audit(c, { gebruiker, actie: `website_${handeling}`, tabel: 'website', id: projectId, oud: { versie: w?.actief_versie ?? null }, nieuw: { versie: pub.versie } });
  // VP 21: een herziening van een openbare website loopt via vrijgave, concept en publicatieversie, die de
  // projectstatus elk verder zetten (klaar_voor_productie, interne_review, publicatiecontrole). Na het activeren
  // (of terugzetten) van een publiceerbare versie op een openbare website is het project weer 'live'.
  if (w?.openbaar) await c.query("UPDATE project SET status = 'live', gewijzigd_op = now() WHERE id = $1", [projectId]);
  // Pas na de databasewijziging op schijf; mislukt dat, dan draait de transactie terug.
  zetActief(p.slug, pub.versie);
  return { website: await leesWebsite(c, projectId) };
}

/**
 * Openbaar maken (na uitdrukkelijk akkoord) of weer afschermen. De webserver leest het bestand 'openbaar' in de
 * websitemap: zonder dat bestand vraagt hij een wachtwoord en staat indexering uit.
 */
export async function zetOpenbaar(c: pg.PoolClient, gebruiker: string, projectId: string, b: { openbaar?: unknown; motivering?: unknown; bevestigd?: unknown }) {
  if (typeof b.openbaar !== 'boolean') return { fout: 'Geef aan of de website openbaar of afgeschermd moet zijn' };
  if (b.bevestigd !== true) return { fout: 'Bevestig deze handeling', status: 409 };
  const motivering = typeof b.motivering === 'string' ? b.motivering.trim() : '';
  if (motivering.length < 3) return { fout: 'Leg vast op wiens akkoord dit gebeurt' };
  const p = (await c.query('SELECT slug, domein FROM project WHERE id = $1', [projectId])).rows[0];
  const w = (await c.query('SELECT w.*, a.versie, a.publiceerbaar, a.domein FROM website w LEFT JOIN publicatie a ON a.id = w.actief WHERE w.project_id = $1', [projectId])).rows[0];
  if (b.openbaar) {
    if (!w?.actief) return { fout: 'Er is nog geen actieve publicatieversie', status: 409 };
    if (!w.publiceerbaar || w.domein !== p.domein) return { fout: `Actieve versie p${w.versie} is niet publiceerbaar voor ${p.domein ?? 'het vastgelegde domein'}`, status: 409 };
  }
  if (!w) return { fout: 'Er is nog geen website', status: 409 };
  if (w.openbaar === b.openbaar) return { fout: b.openbaar ? 'De website is al openbaar' : 'De website is al afgeschermd', status: 409 };
  await c.query(`UPDATE website SET openbaar = $2, openbaar_sinds = CASE WHEN $2 THEN now() ELSE NULL END, gewijzigd_door = $3, gewijzigd_op = now() WHERE project_id = $1`,
    [projectId, b.openbaar, gebruiker]);
  await c.query('UPDATE project SET status = $2, gewijzigd_op = now() WHERE id = $1', [projectId, b.openbaar ? 'live' : 'offline']);
  await legVast(c, { project: projectId, door: gebruiker, onderwerp: 'website', handeling: b.openbaar ? 'openbaar gemaakt' : 'afgeschermd', waarde: { versie: w.versie, domein: p.domein }, motivering });
  await audit(c, { gebruiker, actie: b.openbaar ? 'website_openbaar' : 'website_afgeschermd', tabel: 'website', id: projectId });
  const marker = join(siteMap(p.slug), 'openbaar');
  if (b.openbaar) writeFileSync(marker, `${new Date().toISOString()} ${p.domein}\n`); else rmSync(marker, { force: true });
  return { website: await leesWebsite(c, projectId) };
}

export async function leesWebsite(c: pg.PoolClient, projectId: string) {
  const p = (await c.query('SELECT slug, domein, status FROM project WHERE id = $1', [projectId])).rows[0];
  if (!p) return null;
  const w = (await c.query(`SELECT w.actief, w.actief_sinds, w.openbaar, w.openbaar_sinds, a.versie AS actief_versie, g.naam AS gewijzigd_door
    FROM website w LEFT JOIN publicatie a ON a.id = w.actief LEFT JOIN gebruiker g ON g.id = w.gewijzigd_door WHERE w.project_id = $1`, [projectId])).rows[0] ?? null;
  return { slug: p.slug, domein: p.domein, status: p.status, actief: w?.actief ?? null, actief_versie: w?.actief_versie ?? null, actief_sinds: w?.actief_sinds ?? null,
    openbaar: w?.openbaar ?? false, openbaar_sinds: w?.openbaar_sinds ?? null, gewijzigd_door: w?.gewijzigd_door ?? null,
    // Controle: komt de websitemap overeen met de registratie?
    schijf: { actief_versie: actiefOpSchijf(p.slug), openbaar: openbaarOpSchijf(p.slug) } };
}

export async function overzichtPublicatie(c: pg.PoolClient, projectId: string) {
  const website = await leesWebsite(c, projectId);
  if (!website) return null;
  const versies = (await c.query(`SELECT a.id, a.versie, k.versie AS concept_versie, a.domein, a.indexeren, a.publiceerbaar, a.redenen, a.omschrijving, a.vergelijking,
      jsonb_build_object('blokkerend', jsonb_array_length(coalesce(a.kwaliteit->'blokkerend', '[]')), 'waarschuwingen', jsonb_array_length(coalesce(a.kwaliteit->'waarschuwingen', '[]'))) AS kwaliteit_kort,
      a.metingen, a.generator_commit, a.site_vingerafdruk, a.controle_token, a.aangemaakt_op, g.naam AS aangemaakt_door
    FROM publicatie a JOIN concept k ON k.id = a.concept_id LEFT JOIN gebruiker g ON g.id = a.aangemaakt_door WHERE a.project_id = $1 ORDER BY a.versie DESC`, [projectId])).rows;
  const concepten = (await c.query("SELECT id, versie, status, beoordeeld_op FROM concept WHERE project_id = $1 AND status = 'geaccepteerd' ORDER BY versie DESC", [projectId])).rows;
  const lopend = (await c.query("SELECT id, status, voortgang FROM verwerking WHERE project_id = $1 AND soort = 'publicatie' AND status IN ('wachtrij', 'bezig')", [projectId])).rows[0] ?? null;
  const mislukt = (await c.query("SELECT fout, klaar_op FROM verwerking WHERE project_id = $1 AND soort = 'publicatie' ORDER BY volgnummer DESC LIMIT 1", [projectId])).rows[0];
  return { website, versies, geaccepteerde_concepten: concepten, voorwaarden: await voorwaarden(c, projectId), lopend,
    laatste_fout: mislukt?.fout ? mislukt : null };
}

/** Bestand uit een publicatieversie (eindcontrole in de studio, afgeschermd). */
export function publicatieBestand(map: string, rel: string) {
  const site = websitePad(map);
  const pad = normalize(join(site, rel || 'index.html'));
  if (pad !== site && !pad.startsWith(site + sep)) return null;
  const doel = existsSync(pad) && statSync(pad).isDirectory() ? join(pad, 'index.html') : pad;
  if (!existsSync(doel)) return null;
  const TYPE: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.jpg': 'image/jpeg',
    '.webp': 'image/webp', '.png': 'image/png', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8', '.xml': 'application/xml', '.json': 'application/json' };
  return { pad: doel, type: TYPE[extname(doel).toLowerCase()] ?? 'application/octet-stream' };
}
