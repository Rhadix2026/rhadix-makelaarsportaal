// Brochure leidend: eerst converteren, daarna redigeren en verrijken.
//
// Basis = de brochure: hoofdstukken, teksten en volgorde uit de import (teksten.md), foto's in brochurevolgorde
// bij hun hoofdstuk. Een brochurefoto wordt alleen door het origineel vervangen bij een zekere koppeling of een
// handmatig besluit (zie bepaalDubbelen). Losse foto's die niet in de brochure staan gaan niet mee naar de
// website; ze blijven in de studio beschikbaar en kunnen bewust worden toegevoegd.
//
// Redactie = bewuste wijzigingen in de productiestudio, apart opgeslagen (tabel redactie) en bij elke export over
// de brochure-inhoud gelegd. Een nieuwe import of conceptgeneratie overschrijft ze nooit; alleen 'terug naar de
// brochure' (met bevestiging) verwijdert een wijziging. 'bron' bewaart de brochurewaarde op het moment van de
// wijziging: wijkt de brochure later af, dan wordt dat gemeld.
import { readFileSync } from 'node:fs';
import type pg from 'pg';
import { audit } from './db.ts';
import { opslagPad } from './opslag.ts';
import { navigatieVoorKopers, type Objectdeel } from './publiek.ts';

type Rij = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

// ── teksten.md: blokken lezen en schrijven ─────────────────────────────────
export type Blok = { soort: string; id: string; velden: [string, string][]; tekst: string };

/** teksten.md → blokken ('# hoofdstuk <id>' met velden 'naam: waarde' en daarna de lopende tekst). */
export function leesBlokken(md: string): Blok[] {
  const uit: Blok[] = [];
  let b: Blok | null = null, inTekst = false;
  for (const regel of md.split('\n')) {
    const k = regel.match(/^# (\w+)(?: ([a-z0-9-]+))?\s*$/);
    if (k) { b = { soort: k[1], id: k[2] ?? k[1], velden: [], tekst: '' }; uit.push(b); inTekst = false; continue; }
    if (!b) continue;
    const v = !inTekst && regel.match(/^([a-z_]+):\s?(.*)$/);
    if (v) { b.velden.push([v[1], v[2]]); continue; }
    if (!inTekst && !regel.trim()) { inTekst = true; continue; }
    inTekst = true;
    b.tekst += (b.tekst ? '\n' : '') + regel;
  }
  for (const x of uit) x.tekst = x.tekst.replace(/\s+$/, '');
  return uit;
}

export function schrijfBlokken(blokken: Blok[]): string {
  return blokken.map((b) => [`# ${b.soort}${b.soort === 'hoofdstuk' ? ` ${b.id}` : ''}`, ...b.velden.map(([k, w]) => `${k}: ${w}`), '', ...(b.tekst ? [b.tekst, ''] : [])].join('\n'))
    .join('\n').replace(/\n{3,}/g, '\n\n') + '\n';
}

const veld = (b: Blok, k: string) => b.velden.find(([x]) => x === k)?.[1] ?? null;
function zetVeld(b: Blok, k: string, w: string | null) {
  const i = b.velden.findIndex(([x]) => x === k);
  if (w == null) { if (i >= 0) b.velden.splice(i, 1); return; }
  if (i >= 0) b.velden[i] = [k, w];
  else if (k === 'nav') b.velden.unshift([k, w]); else b.velden.push([k, w]);
}

/** Tekst uit de studio veilig maken voor teksten.md: geen nieuwe blokkoppen, geen velden aan het begin. */
export const veiligeTekst = (t: string) => t.replace(/\r\n?/g, '\n').split('\n').map((r) => r.replace(/^#(\s)/, '\\#$1')).join('\n').trim();
const regel = (t: string) => t.replace(/\s+/g, ' ').trim();

// ── Redactie lezen en toepassen ─────────────────────────────────────────────
export async function leesRedactie(c: pg.PoolClient, projectId: string) {
  return (await c.query(`SELECT r.id, r.soort, r.sleutel, r.waarde, r.bron, r.op, g.naam AS door FROM redactie r
    LEFT JOIN gebruiker g ON g.id = r.door WHERE r.project_id = $1 ORDER BY r.op, r.id`, [projectId])).rows as Rij[];
}

/** De brochure-inhoud (teksten van de laatste import, met de koperslabels) en de redactie daaroverheen. */
export function pasTekstenToe(brochureMd: string, plaats: string | null, objectdelen: Objectdeel[], redactie: Rij[]) {
  const nav = navigatieVoorKopers(brochureMd, plaats, objectdelen);
  const basis = leesBlokken(nav.md);
  const blokken = leesBlokken(nav.md);
  const meldingen: string[] = [];
  const hoofdstuk = (id: string) => blokken.find((b) => b.soort === 'hoofdstuk' && b.id === id) ?? (id === 'hero' ? blokken.find((b) => b.soort === 'hero') : undefined);
  // Extra onderdelen (in volgorde van aanmaken), na het opgegeven hoofdstuk of achteraan.
  for (const r of redactie.filter((x) => x.soort === 'onderdeel')) {
    const b: Blok = { soort: 'hoofdstuk', id: r.sleutel, velden: [], tekst: '' };
    const na = r.waarde.na ? blokken.findIndex((x) => x.soort === 'hoofdstuk' && x.id === r.waarde.na) : -1;
    blokken.splice(na >= 0 ? na + 1 : blokken.length, 0, b);
    zetVeld(b, 'nav', r.waarde.nav ? regel(r.waarde.nav) : null); zetVeld(b, 'titel', regel(r.waarde.titel ?? '')); b.tekst = veiligeTekst(r.waarde.tekst ?? '');
  }
  for (const r of redactie.filter((x) => x.soort === 'tekst')) {
    const b = hoofdstuk(r.sleutel);
    if (!b) { meldingen.push(`Redactie bij hoofdstuk '${r.sleutel}' heeft geen hoofdstuk meer in de brochure-inhoud (na een nieuwe import); de wijziging is bewaard maar niet toegepast.`); continue; }
    const w = r.waarde;
    if ('titel' in w) zetVeld(b, 'titel', w.titel ? regel(w.titel) : null);
    if ('nav' in w) zetVeld(b, 'nav', w.nav ? regel(w.nav) : null);
    if ('eyebrow' in w) zetVeld(b, 'eyebrow', w.eyebrow ? regel(w.eyebrow) : null);
    if ('intro' in w && b.soort === 'hero') zetVeld(b, 'intro', w.intro ? regel(w.intro) : null);
    if ('tekst' in w) b.tekst = veiligeTekst(w.tekst ?? '');
    const nu = basis.find((x) => x.id === b.id);
    if (r.bron && nu && (('tekst' in w && r.bron.tekst !== nu.tekst) || ('titel' in w && r.bron.titel !== veld(nu, 'titel'))))
      meldingen.push(`De brochuretekst van '${veld(nu, 'titel') ?? b.id}' is na de redactie gewijzigd (nieuwe import). De redactie blijft gelden; vergelijk en bevestig of zet terug naar de brochure.`);
  }
  const volgorde = redactie.find((x) => x.soort === 'volgorde' && x.sleutel === 'hoofdstukken')?.waarde as string[] | undefined;
  if (volgorde?.length) {
    const kop = blokken.filter((b) => b.soort !== 'hoofdstuk');
    const h = blokken.filter((b) => b.soort === 'hoofdstuk');
    const plek = (b: Blok) => { const i = volgorde.indexOf(b.id); return i >= 0 ? i : volgorde.length + h.indexOf(b); };
    blokken.splice(0, blokken.length, ...kop, ...[...h].sort((a, b) => plek(a) - plek(b)));
  }
  return { md: schrijfBlokken(blokken), blokken, basis, navigatie: nav.wijzigingen, meldingen };
}

/** Sleutel van een foto in de redactie: stabiel over een herimport heen (brochurefoto's op inhoud, losse op id). */
export const fotoSleutel = (b: Rij) => (b.herkomst === 'upload' ? `u:${b.id}` : `b:${b.sha256}`);

export type Plaatsing = { b: Rij; hoofdstuk: string; brochure: Rij | null; bron: 'brochure' | 'origineel' | 'toegevoegd' | 'openingsbeeld' };

/**
 * Foto's in brochurevolgorde bij hun hoofdstuk; het origineel in plaats van de brochurefoto waar gekoppeld.
 * Losse foto's zonder plek in de brochure: niet geplaatst (extra), behalve het gekozen openingsbeeld.
 */
export function fotoBasis(actief: Rij[], openingsbeeld: string | null, eersteHoofdstuk: string) {
  const brochure = actief.filter((b) => b.soort === 'foto' && b.herkomst === 'brochure').sort((a, b) => a.originele_naam.localeCompare(b.originele_naam, 'nl', { numeric: true }));
  const losse = actief.filter((b) => b.soort === 'foto' && b.herkomst === 'upload');
  const reeks: Plaatsing[] = [];
  const geplaatst = new Set<string>();
  for (const b of brochure) {
    if (!b.dubbel_van) { reeks.push({ b, hoofdstuk: b.hoofdstuk, brochure: b, bron: 'brochure' }); continue; }
    const o = losse.find((x) => x.id === b.dubbel_van);
    if (o && !geplaatst.has(o.id)) { reeks.push({ b: o, hoofdstuk: b.hoofdstuk, brochure: b, bron: 'origineel' }); geplaatst.add(o.id); }
  }
  const extra = losse.filter((x) => !x.dubbel_van && !geplaatst.has(x.id));
  const hero = extra.find((x) => x.id === openingsbeeld);
  if (hero) { reeks.unshift({ b: hero, hoofdstuk: eersteHoofdstuk, brochure: null, bron: 'openingsbeeld' }); geplaatst.add(hero.id); }
  return { reeks, extra: extra.filter((x) => x !== hero) };
}

/** Fotoredactie: verplaatsen, verwijderen en toevoegen. Volgorde van de wijzigingen telt (oudste eerst). */
export function pasFotosToe(basis: { reeks: Plaatsing[]; extra: Rij[] }, hoofdstukken: string[], redactie: Rij[], openingsbeeld: string | null) {
  const per = new Map<string, Plaatsing[]>(hoofdstukken.map((h) => [h, []]));
  for (const p of basis.reeks) { if (!per.has(p.hoofdstuk)) per.set(p.hoofdstuk, []); per.get(p.hoofdstuk)!.push(p); }
  const meldingen: string[] = [];
  for (const r of redactie.filter((x) => x.soort === 'foto')) {
    let p: Plaatsing | undefined;
    // Het openingsbeeld gaat nooit van de website: een 'weghalen' ervan wordt genegeerd (plaats ongewijzigd).
    if (r.waarde.hoofdstuk == null && [...per.values()].some((l) => l.some((x) => fotoSleutel(x.b) === r.sleutel && x.b.id === openingsbeeld))) continue;
    for (const lijst of per.values()) { const i = lijst.findIndex((x) => fotoSleutel(x.b) === r.sleutel); if (i >= 0) { p = lijst.splice(i, 1)[0]; break; } }
    if (!p) {
      const e = basis.extra.find((x) => fotoSleutel(x) === r.sleutel);
      if (e) p = { b: e, hoofdstuk: '', brochure: null, bron: 'toegevoegd' };
    }
    if (!p) { if (r.waarde.hoofdstuk) meldingen.push('Een foto uit de redactie is niet meer beschikbaar (ingetrokken of niet meer in de brochure).'); continue; }
    if (r.waarde.hoofdstuk == null) continue;   // van de website gehaald (blijft beschikbaar in de studio)
    const doel = r.waarde.hoofdstuk ?? p.hoofdstuk;
    if (!per.has(doel)) { meldingen.push(`Een foto staat in de redactie bij hoofdstuk '${doel}', dat niet meer bestaat; hij staat weer op zijn plek uit de brochure.`); per.get(p.hoofdstuk)?.push(p); continue; }
    const lijst = per.get(doel)!;
    const i = Number.isInteger(r.waarde.positie) ? Math.max(0, Math.min(lijst.length, r.waarde.positie)) : lijst.length;
    lijst.splice(i, 0, { ...p, hoofdstuk: doel });
  }
  const reeks = [...per.values()].flat();
  const gebruikt = new Set(reeks.map((p) => p.b.id));
  return { reeks, extra: basis.extra.filter((x) => !gebruikt.has(x.id)), meldingen };
}

// ── Overzicht voor de studio ────────────────────────────────────────────────
export async function brochureTeksten(c: pg.PoolClient, projectId: string) {
  const imp = (await c.query(`SELECT volgnummer, rapport FROM verwerking WHERE project_id = $1 AND soort = 'brochure-import' AND status = 'klaar' ORDER BY volgnummer DESC LIMIT 1`, [projectId])).rows[0];
  if (!imp) return null;
  return { imp, md: readFileSync(opslagPad(`projecten/${projectId}/import/${imp.volgnummer}/teksten.md`), 'utf8') };
}

export async function overzichtRedactie(c: pg.PoolClient, projectId: string) {
  const p = (await c.query('SELECT id, naam, plaats, openingsbeeld_id FROM project WHERE id = $1', [projectId])).rows[0];
  if (!p) return null;
  const bt = await brochureTeksten(c, projectId);
  if (!bt) return { project: p, klaar: false };
  const redactie = await leesRedactie(c, projectId);
  const t = pasTekstenToe(bt.md, p.plaats, bt.imp.rapport.objectdelen ?? [], redactie);
  const actief = (await c.query(`SELECT id, soort, herkomst, originele_naam, sha256, breedte, hoogte, pagina, hoofdstuk, dubbel_van, classificatie, koppeling
    FROM bestand WHERE project_id = $1 AND NOT vervallen AND soort = 'foto'`, [projectId])).rows;
  const ids = t.blokken.filter((b) => b.soort === 'hoofdstuk').map((b) => b.id);
  const f = pasFotosToe(fotoBasis(actief, p.openingsbeeld_id, ids[0] ?? 'fotos'), ids, redactie, p.openingsbeeld_id);
  const foto = (x: Plaatsing | Rij) => {
    const b: Rij = 'b' in x ? x.b : x;
    const br: Rij | null = 'b' in x ? x.brochure : null;
    return { sleutel: fotoSleutel(b), id: b.id, herkomst: b.herkomst, naam: b.originele_naam, breedte: b.breedte, hoogte: b.hoogte, categorie: b.classificatie?.categorie ?? null,
      bron: 'b' in x ? x.bron : 'extra', brochure: br ? { id: br.id, pagina: br.pagina, breedte: br.breedte, hoogte: br.hoogte, koppeling: br.koppeling ?? null } : null,
      gewijzigd: redactie.some((r) => r.soort === 'foto' && r.sleutel === fotoSleutel(b)), openingsbeeld: b.id === p.openingsbeeld_id };
  };
  const brochureFotos = actief.filter((b) => b.herkomst === 'brochure');
  const kp = brochureFotos.filter((b) => b.koppeling);
  return {
    project: p, klaar: true,
    hoofdstukken: t.blokken.filter((b) => b.soort === 'hoofdstuk' || b.soort === 'hero').map((b) => {
      const br = t.basis.find((x) => x.soort === b.soort && x.id === b.id);
      const r = redactie.find((x) => (x.soort === 'tekst' || x.soort === 'onderdeel') && x.sleutel === b.id);
      return { id: b.id, soort: b.soort, titel: veld(b, 'titel'), nav: veld(b, 'nav'), eyebrow: veld(b, 'eyebrow'), tekst: b.tekst,
        brochure: br ? { titel: veld(br, 'titel'), nav: veld(br, 'nav'), eyebrow: veld(br, 'eyebrow'), tekst: br.tekst } : null,
        redactie: r ? { soort: r.soort, op: r.op, door: r.door } : null,
        fotos: f.reeks.filter((x) => x.hoofdstuk === b.id).map(foto) };
    }),
    extra_fotos: f.extra.map(foto),
    volgorde_gewijzigd: redactie.some((r) => r.soort === 'volgorde'),
    koppeling: {
      brochurefotos: brochureFotos.length, vergeleken: kp.length,
      zeker: kp.filter((b) => b.koppeling.oordeel === 'zeker').length, controle: kp.filter((b) => b.koppeling.oordeel === 'controle').length,
      geen: kp.filter((b) => b.koppeling.oordeel === 'geen').length, vervangen: brochureFotos.filter((b) => b.dubbel_van && actief.some((u) => u.id === b.dubbel_van && u.herkomst === 'upload')).length,
      te_controleren: kp.filter((b) => b.koppeling.oordeel === 'controle').map((b) => ({ id: b.id, pagina: b.pagina, voorstel: b.koppeling.origineel, score: b.koppeling.score, gekoppeld: b.dubbel_van === b.koppeling.origineel })),
    },
    meldingen: [...t.meldingen, ...f.meldingen],
  };
}

// ── Wijzigen ────────────────────────────────────────────────────────────────
const MAX = { titel: 200, nav: 40, tekst: 20000 };
type Uitkomst = { ok: true } | { fout: string; status?: number };

async function bewaar(c: pg.PoolClient, gebruiker: string, projectId: string, soort: string, sleutel: string, waarde: unknown, bron: unknown) {
  const oud = (await c.query('SELECT waarde FROM redactie WHERE project_id = $1 AND soort = $2 AND sleutel = $3', [projectId, soort, sleutel])).rows[0];
  await c.query(`INSERT INTO redactie (project_id, kantoor_id, soort, sleutel, waarde, bron, door) SELECT $1, kantoor_id, $2, $3, $4, $5, $6 FROM project WHERE id = $1
    ON CONFLICT (project_id, soort, sleutel) DO UPDATE SET waarde = EXCLUDED.waarde, door = EXCLUDED.door, op = now(), bron = coalesce(redactie.bron, EXCLUDED.bron)`,
  [projectId, soort, sleutel, JSON.stringify(waarde), bron == null ? null : JSON.stringify(bron), gebruiker]);
  await audit(c, { gebruiker, actie: `redactie_${soort}`, tabel: 'redactie', id: `${projectId}/${soort}/${sleutel}`, oud: oud?.waarde ?? null, nieuw: waarde });
}

export async function zetTekst(c: pg.PoolClient, gebruiker: string, projectId: string, id: string, w: Rij): Promise<Uitkomst> {
  const bt = await brochureTeksten(c, projectId);
  if (!bt) return { fout: 'Nog geen brochure-import' };
  const extra = (await c.query("SELECT waarde FROM redactie WHERE project_id = $1 AND soort = 'onderdeel' AND sleutel = $2", [projectId, id])).rows[0];
  const p = (await c.query('SELECT plaats FROM project WHERE id = $1', [projectId])).rows[0];
  const basis = leesBlokken(navigatieVoorKopers(bt.md, p.plaats, bt.imp.rapport.objectdelen ?? []).md);
  const b = basis.find((x) => (x.soort === 'hoofdstuk' && x.id === id) || (id === 'hero' && x.soort === 'hero'));
  if (!b && !extra) return { fout: 'Onbekend hoofdstuk', status: 404 };
  const waarde: Rij = {};
  // 'intro': de openingstekst onder de titel, alleen bij de hero.
  if ('intro' in w && id !== 'hero') return { fout: 'Een openingstekst kan alleen bij de opening (hero)' };
  for (const k of ['titel', 'nav', 'eyebrow', 'intro'] as const) if (k in w) {
    if (w[k] != null && typeof w[k] !== 'string') return { fout: `Ongeldige ${k}` };
    const v = w[k] == null ? null : regel(w[k]);
    if (v && v.length > (k === 'nav' ? MAX.nav : k === 'intro' ? 400 : MAX.titel)) return { fout: `${k} is te lang` };
    waarde[k] = v;
  }
  if ('tekst' in w) {
    if (typeof w.tekst !== 'string' || w.tekst.length > MAX.tekst) return { fout: 'Tekst ontbreekt of is te lang' };
    waarde.tekst = veiligeTekst(w.tekst);
  }
  if (!Object.keys(waarde).length) return { fout: 'Niets te wijzigen' };
  if (extra) { await bewaar(c, gebruiker, projectId, 'onderdeel', id, { ...extra.waarde, ...waarde }, null); return { ok: true }; }
  const vorige = (await c.query("SELECT waarde FROM redactie WHERE project_id = $1 AND soort = 'tekst' AND sleutel = $2", [projectId, id])).rows[0]?.waarde ?? {};
  await bewaar(c, gebruiker, projectId, 'tekst', id, { ...vorige, ...waarde }, { titel: veld(b!, 'titel'), nav: veld(b!, 'nav'), eyebrow: veld(b!, 'eyebrow'), ...(id === 'hero' ? { intro: veld(b!, 'intro') } : {}), tekst: b!.tekst });
  return { ok: true };
}

export async function voegOnderdeelToe(c: pg.PoolClient, gebruiker: string, projectId: string, w: Rij): Promise<Uitkomst & { id?: string }> {
  const titel = typeof w.titel === 'string' ? regel(w.titel) : '';
  if (titel.length < 2 || titel.length > MAX.titel) return { fout: 'Geef een titel (2–200 tekens)' };
  if (w.tekst != null && (typeof w.tekst !== 'string' || w.tekst.length > MAX.tekst)) return { fout: 'Tekst is te lang' };
  const basis = titel.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'onderdeel';
  let id = `extra-${basis}`;
  for (let i = 2; (await c.query("SELECT 1 FROM redactie WHERE project_id = $1 AND soort = 'onderdeel' AND sleutel = $2", [projectId, id])).rowCount; i++) id = `extra-${basis}-${i}`;
  await bewaar(c, gebruiker, projectId, 'onderdeel', id, { titel, nav: w.nav ? regel(String(w.nav)).slice(0, MAX.nav) : null, tekst: veiligeTekst(w.tekst ?? ''), na: typeof w.na === 'string' ? w.na : null }, null);
  return { ok: true, id };
}

export async function zetVolgorde(c: pg.PoolClient, gebruiker: string, projectId: string, ids: unknown): Promise<Uitkomst> {
  if (!Array.isArray(ids) || !ids.every((x) => typeof x === 'string') || ids.length > 200 || new Set(ids).size !== ids.length) return { fout: 'Geef de hoofdstukken als lijst' };
  await bewaar(c, gebruiker, projectId, 'volgorde', 'hoofdstukken', ids, null);
  return { ok: true };
}

export async function zetFoto(c: pg.PoolClient, gebruiker: string, projectId: string, w: Rij): Promise<Uitkomst> {
  if (typeof w.sleutel !== 'string' || !/^(u:[0-9a-f-]{36}|b:[0-9a-f]{64})$/.test(w.sleutel)) return { fout: 'Onbekende foto' };
  if (w.hoofdstuk != null && (typeof w.hoofdstuk !== 'string' || !/^[a-z0-9-]{1,120}$/.test(w.hoofdstuk))) return { fout: 'Onbekend hoofdstuk' };
  if (w.positie != null && (!Number.isInteger(w.positie) || w.positie < 0)) return { fout: 'Ongeldige positie' };
  const [soort, sl] = w.sleutel.split(':');
  const b = (await c.query(`SELECT id FROM bestand WHERE project_id = $1 AND soort = 'foto' AND NOT vervallen AND ${soort === 'u' ? "id = $2::uuid AND herkomst = 'upload'" : "sha256 = $2 AND herkomst = 'brochure'"} LIMIT 1`, [projectId, sl])).rows[0];
  if (!b) return { fout: 'Foto niet gevonden bij dit project', status: 404 };
  const p = (await c.query('SELECT openingsbeeld_id FROM project WHERE id = $1', [projectId])).rows[0];
  if (w.hoofdstuk == null && b.id === p.openingsbeeld_id) return { fout: 'Dit is het gekozen openingsbeeld; kies eerst een ander openingsbeeld' };
  await bewaar(c, gebruiker, projectId, 'foto', w.sleutel, { hoofdstuk: w.hoofdstuk ?? null, ...(w.positie != null ? { positie: w.positie } : {}) }, null);
  return { ok: true };
}

/** Terug naar de brochure: verwijdert één redactionele wijziging. Alleen met expliciete bevestiging. */
export async function wisRedactie(c: pg.PoolClient, gebruiker: string, projectId: string, soort: string, sleutel: string, bevestigd: boolean): Promise<Uitkomst> {
  if (!bevestigd) return { fout: 'Bevestig dat deze wijziging vervalt en de brochure-inhoud terugkomt', status: 409 };
  const r = (await c.query('DELETE FROM redactie WHERE project_id = $1 AND soort = $2 AND sleutel = $3 RETURNING waarde', [projectId, soort, sleutel])).rows[0];
  if (!r) return { fout: 'Geen wijziging gevonden', status: 404 };
  await audit(c, { gebruiker, actie: `redactie_${soort}_terug`, tabel: 'redactie', id: `${projectId}/${soort}/${sleutel}`, oud: r.waarde });
  return { ok: true };
}
