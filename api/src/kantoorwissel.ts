// Een bestaand woningproject overzetten naar een ander makelaarskantoor (alleen platformbeheer).
//
// Alles blijft behouden: aanlevering, teksten, foto's, gegevens, besluiten, redactie, concepten, publicaties en
// de website (zelfde korte naam en websitemap). Het kantoor bepaalt daarna:
//   - wie het project ziet en bewerkt (RLS);
//   - de contactgegevens en het logo bij een volgende conceptgeneratie (de kantoorregistratie is leidend;
//     de brochure is controlebron, zie vergelijkMakelaar);
// De vormgeving (huisstijlkleuren) van de goedgekeurde site wordt bij het overzetten vastgezet, zodat de
// merkkleur van het nieuwe kantoor de goedgekeurde site niet ongemerkt verandert. Bewust loslaten kan
// (vormgeving: 'kantoor').
import { existsSync, readFileSync } from 'node:fs';
import type pg from 'pg';
import { audit } from './db.ts';
import { legVast } from './besluiten.ts';
import { kantoorHuisstijl } from './controle.ts';
import { vergelijkMakelaar } from './beoordeling.ts';
import { opslagPad } from './opslag.ts';

type Rij = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Huisstijl van de goedgekeurde site: uit het manifest van het nieuwste geaccepteerde concept (null = profielkleuren). */
async function goedgekeurdeHuisstijl(c: pg.PoolClient, projectId: string, slug: string, k: Rij, profiel: string | null) {
  const g = (await c.query("SELECT versie, map FROM concept WHERE project_id = $1 AND status = 'geaccepteerd' ORDER BY versie DESC LIMIT 1", [projectId])).rows[0];
  const pad = g && opslagPad(`${g.map}/woning/${slug}/manifest.json`);
  if (pad && existsSync(pad)) {
    const m = JSON.parse(readFileSync(pad, 'utf8'));
    return { huisstijl: m.stijlprofiel?.huisstijl ?? null, bron: `goedgekeurd concept v${g.versie}` };
  }
  return { huisstijl: await kantoorHuisstijl(k, profiel), bron: `kantoor ${k.merknaam} op het moment van overzetten` };
}

/** Contactgegevens en logo van het kantoor naast die uit de brochure (controlebron). */
export async function kantoorControle(c: pg.PoolClient, projectId: string) {
  const p = (await c.query('SELECT kantoor_id FROM project WHERE id = $1', [projectId])).rows[0];
  if (!p) return null;
  const k = (await c.query('SELECT id, merknaam, slug, telefoon, email, website, adresregels, logo_id, merkkleur FROM kantoor WHERE id = $1', [p.kantoor_id])).rows[0];
  const imp = (await c.query("SELECT rapport FROM verwerking WHERE project_id = $1 AND soort = 'brochure-import' AND status = 'klaar' ORDER BY volgnummer DESC LIMIT 1", [projectId])).rows[0];
  const mk = imp?.rapport?.gegevens?.makelaar;
  const velden = vergelijkMakelaar(mk?.waarde, { merknaam: k.merknaam, telefoon: k.telefoon, email: k.email, website: k.website, adresregels: k.adresregels ?? [] });
  const brochureLogo = (await c.query("SELECT id FROM bestand WHERE project_id = $1 AND soort = 'logo' AND herkomst = 'brochure' AND NOT vervallen LIMIT 1", [projectId])).rows[0];
  const afwijkend = velden.filter((v) => v.status === 'verschil' || v.status === 'kantoor_leeg').map((v) => v.veld);
  return {
    kantoor: { id: k.id, naam: k.merknaam, slug: k.slug, logo: !!k.logo_id, logo_id: k.logo_id, merkkleur: k.merkkleur },
    brochure: { gevonden: !!mk, pagina: mk?.bron ?? null, logo: !!brochureLogo, logo_id: brochureLogo?.id ?? null },
    velden,
    // Op de website: het logo van het kantoor; zonder kantoorlogo dat uit de brochure.
    logo_op_website: k.logo_id ? 'kantoor' : brochureLogo ? 'brochure' : 'geen',
    oordeel: !mk ? 'Geen contactgegevens in de brochure gevonden; de kantoorregistratie wordt gebruikt.'
      : afwijkend.length ? `Kantoorregistratie wijkt af van de brochure bij: ${afwijkend.join(', ')}. De kantoorregistratie is leidend; controleer of dit klopt.`
        : 'Kantoorregistratie komt overeen met de brochure.',
  };
}

/** Kantoren waarnaar overgezet kan worden (actief, niet het huidige). */
export async function kandidaatKantoren(c: pg.PoolClient, projectId: string) {
  return (await c.query(`SELECT k.id, k.merknaam, k.slug, k.telefoon, k.email, k.logo_id IS NOT NULL AS logo FROM kantoor k
    WHERE k.status = 'actief' AND k.id <> (SELECT kantoor_id FROM project WHERE id = $1) ORDER BY k.merknaam`, [projectId])).rows;
}

export async function zetOver(c: pg.PoolClient, gebruiker: string, projectId: string, b: { kantoor_id?: unknown; bevestigd?: unknown; motivering?: unknown; vormgeving?: unknown }) {
  if (typeof b.kantoor_id !== 'string' || !UUID.test(b.kantoor_id)) return { fout: 'Kies het kantoor waarnaar het project overgaat' };
  const motivering = typeof b.motivering === 'string' ? b.motivering.trim() : '';
  if (motivering.length < 3) return { fout: 'Geef een korte reden voor het overzetten' };
  if (b.bevestigd !== true) return { fout: 'Bevestig het overzetten', status: 409 };
  const vormgeving = b.vormgeving ?? 'behouden';
  if (vormgeving !== 'behouden' && vormgeving !== 'kantoor') return { fout: "Vormgeving: 'behouden' of 'kantoor'" };
  const p = (await c.query('SELECT id, slug, profiel, kantoor_id, vormgeving FROM project WHERE id = $1', [projectId])).rows[0];
  if (!p) return { fout: 'Woningproject niet gevonden', status: 404 };
  if (p.kantoor_id === b.kantoor_id) return { fout: 'Het project hoort al bij dit kantoor', status: 409 };
  const naar = (await c.query("SELECT id, merknaam, slug FROM kantoor WHERE id = $1 AND status = 'actief'", [b.kantoor_id])).rows[0];
  if (!naar) return { fout: 'Onbekend of inactief kantoor', status: 404 };
  if ((await c.query("SELECT 1 FROM verwerking WHERE project_id = $1 AND status IN ('wachtrij', 'bezig')", [projectId])).rowCount)
    return { fout: 'Er loopt nog een verwerking voor dit project; wacht tot die klaar is', status: 409 };
  const van = (await c.query('SELECT * FROM kantoor WHERE id = $1', [p.kantoor_id])).rows[0];

  // Vormgeving vastzetten (tenzij al vastgezet, of bewust het nieuwe kantoor volgen).
  let vg = p.vormgeving;
  if (vormgeving === 'kantoor') vg = null;
  else if (!vg?.vast) {
    const h = await goedgekeurdeHuisstijl(c, projectId, p.slug, van, p.profiel);
    vg = { vast: true, huisstijl: h.huisstijl, bron: h.bron, op: new Date().toISOString(), door: gebruiker };
  }
  await c.query('UPDATE project SET vormgeving = $2 WHERE id = $1', [projectId, vg ? JSON.stringify(vg) : null]);
  await c.query('SELECT app.zet_project_over($1, $2)', [projectId, naar.id]);
  await legVast(c, { project: projectId, door: gebruiker, onderwerp: 'kantoor', handeling: 'overgezet',
    waarde: { van: { id: van.id, naam: van.merknaam }, naar: { id: naar.id, naam: naar.merknaam }, vormgeving: vg ? `vastgezet (${vg.bron})` : 'volgt het kantoor' }, motivering });
  await audit(c, { gebruiker, actie: 'project_overgezet', tabel: 'project', id: projectId, oud: { kantoor: van.id }, nieuw: { kantoor: naar.id, vormgeving: vg } });
  return { project: { id: projectId, kantoor_id: naar.id, kantoor: naar.merknaam, vormgeving: vg }, controle: await kantoorControle(c, projectId) };
}

/**
 * Vormgeving vastzetten (huisstijl van het nieuwste geaccepteerde concept) of weer laten volgen door het kantoor.
 * Nodig als het kantoor zelf een nieuwe huisstijl krijgt terwijl een goedgekeurde site ongewijzigd moet blijven.
 */
export async function zetVormgeving(c: pg.PoolClient, gebruiker: string, projectId: string, b: { vast?: unknown; motivering?: unknown; opbouw?: unknown }) {
  // Opbouw van de website (generator: stijlprofiel.opbouw): 'verhalend' (landgoedsite) of 'standaard'. Los van het vastzetten.
  if ('opbouw' in b && !('vast' in b)) return zetOpbouw(c, gebruiker, projectId, b.opbouw, b.motivering);
  if (typeof b.vast !== 'boolean') return { fout: "Geef aan of de vormgeving vast moet staan (vast: true/false)" };
  const motivering = typeof b.motivering === 'string' ? b.motivering.trim() : '';
  if (motivering.length < 3) return { fout: 'Geef een korte reden' };
  const p = (await c.query('SELECT id, slug, profiel, kantoor_id, vormgeving FROM project WHERE id = $1', [projectId])).rows[0];
  if (!p) return { fout: 'Woningproject niet gevonden', status: 404 };
  if (!!p.vormgeving?.vast === b.vast) return { fout: b.vast ? 'De vormgeving staat al vast' : 'De vormgeving volgt het kantoor al', status: 409 };
  let vg = null;
  const opbouw = p.vormgeving?.opbouw;
  if (b.vast) {
    const k = (await c.query('SELECT * FROM kantoor WHERE id = $1', [p.kantoor_id])).rows[0];
    const h = await goedgekeurdeHuisstijl(c, projectId, p.slug, k, p.profiel);
    vg = { vast: true, huisstijl: h.huisstijl, bron: h.bron, op: new Date().toISOString(), door: gebruiker };
  }
  // Een gekozen opbouw blijft staan, ook als de huisstijl weer het kantoor volgt.
  const opgeslagen = opbouw ? { ...(vg ?? {}), opbouw } : vg;
  await c.query('UPDATE project SET vormgeving = $2 WHERE id = $1', [projectId, opgeslagen ? JSON.stringify(opgeslagen) : null]);
  await legVast(c, { project: projectId, door: gebruiker, onderwerp: 'vormgeving', handeling: vg ? 'vastgezet' : 'volgt het kantoor',
    waarde: vg ? { bron: vg.bron, huisstijl: vg.huisstijl ? 'eigen huisstijl' : 'kleuren van het presentatieprofiel' } : null, motivering });
  await audit(c, { gebruiker, actie: vg ? 'vormgeving_vastgezet' : 'vormgeving_volgt_kantoor', tabel: 'project', id: projectId, oud: p.vormgeving, nieuw: vg });
  return { vormgeving: vg };
}

/** Opbouw van de website: 'verhalend' (zoals een landgoedsite: volledige navigatie, bovenlabels, sfeerbeelden) of 'standaard'. */
async function zetOpbouw(c: pg.PoolClient, gebruiker: string, projectId: string, opbouw: unknown, mot: unknown) {
  if (opbouw !== 'verhalend' && opbouw !== 'standaard') return { fout: "Opbouw: 'verhalend' of 'standaard'" };
  const motivering = typeof mot === 'string' ? mot.trim() : '';
  if (motivering.length < 3) return { fout: 'Geef een korte reden' };
  const p = (await c.query('SELECT vormgeving FROM project WHERE id = $1', [projectId])).rows[0];
  if (!p) return { fout: 'Woningproject niet gevonden', status: 404 };
  const { opbouw: _oud, ...rest } = p.vormgeving ?? {}; void _oud;
  const vg = opbouw === 'standaard' ? (Object.keys(rest).length ? rest : null) : { ...rest, opbouw };
  await c.query('UPDATE project SET vormgeving = $2 WHERE id = $1', [projectId, vg ? JSON.stringify(vg) : null]);
  await legVast(c, { project: projectId, door: gebruiker, onderwerp: 'vormgeving', handeling: `opbouw ${opbouw}`, waarde: { opbouw }, motivering });
  await audit(c, { gebruiker, actie: 'vormgeving_opbouw', tabel: 'project', id: projectId, oud: p.vormgeving, nieuw: vg });
  return { vormgeving: vg };
}
