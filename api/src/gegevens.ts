// Vastgelegde woninggegevens (laag 3) en hun verhouding tot de brochure-extractie (laag 2).
//
// Regels:
//   - Een leeg gegeven wordt bij de import automatisch aangevuld: herkomst 'brochure', status 'overgenomen'.
//   - Een overgenomen (nog niet goedgekeurd) gegeven volgt een nieuwe import.
//   - Een handmatig ingevoerd of goedgekeurd gegeven wordt nooit automatisch vervangen; een
//     afwijkende brochurewaarde verschijnt als afwijking en kan alleen met bevestiging worden overgenomen.
//   - Adres, postcode, plaats en woningtype staan ook op het project (overzicht en filters); die
//     kolommen volgen het vastgelegde gegeven.
import type pg from 'pg';
import { audit } from './db.ts';
import { legVast } from './besluiten.ts';
import { normaliseerPostcode, WONINGTYPEN } from './projecten.ts';

export const BASIS = { adres: 'Straat en huisnummer', postcode: 'Postcode', plaats: 'Plaats', woningtype: 'Woningtype' } as const;
type Basis = keyof typeof BASIS;
const isBasis = (s: string): s is Basis => s in BASIS;

export type Kandidaat = { sleutel: string; label: string; waarde: unknown; eenheid?: string | null; bron: string; zekerheid?: string; verificatie?: string; toelichting?: string; publiceren?: boolean };

/** Woningtype uit de brochureomschrijving ('Maisonnette', 'Bovenwoning', …); null als het niet eenduidig is. */
export function woningtypeUit(soort: string): string | null {
  const s = soort.toLowerCase();
  const regels: [RegExp, string][] = [
    [/maisonn?ette/, 'maisonnette'], [/twee-onder-een-kap|2-onder-1-kap|halfvrijstaand/, 'twee-onder-een-kap'],
    [/appartement|bovenwoning|benedenwoning|penthouse|portiek|flat|bovenhuis|benedenhuis/, 'appartement'],
    [/tussenwoning|rijtjeshuis/, 'tussenwoning'], [/hoekwoning/, 'hoekwoning'], [/geschakeld/, 'geschakeld'],
    [/boerderij|woonboerderij/, 'boerderij'], [/landgoed/, 'landgoed'], [/vrijstaand/, 'vrijstaand'],
  ];
  return regels.find(([rx]) => rx.test(s))?.[1] ?? null;
}

type Rapport = {
  gegevens: Record<string, { waarde: unknown; pagina?: number | string; zekerheid?: string }>;
  feiten: { sleutel: string; label: string; waarde: unknown; eenheid?: string; toelichting?: string; bron: string; zekerheid: string; verificatie: string }[];
};

/** De gegevens die de brochure-import heeft gevonden, als kandidaat per sleutel. */
export function kandidaten(r: Rapport): Kandidaat[] {
  const uit: Kandidaat[] = [];
  const a = r.gegevens.adres as { waarde: { straat?: string; postcode?: string | null; plaats?: string | null }; pagina?: number | null; zekerheid?: string; bron?: string; toelichting?: string } | undefined;
  if (a) {
    // Bron: de pagina, of (zonder pagina) de herkomst die de import opgeeft, bv. de titel in de PDF-eigenschappen.
    const bron = a.pagina != null ? `brochure p. ${a.pagina}` : `brochure (${a.bron ?? 'documenteigenschappen'})`;
    if (a.waarde.straat) uit.push({ sleutel: 'adres', label: BASIS.adres, waarde: a.waarde.straat, bron, zekerheid: a.zekerheid });
    if (a.waarde.postcode) uit.push({ sleutel: 'postcode', label: BASIS.postcode, waarde: normaliseerPostcode(a.waarde.postcode) ?? a.waarde.postcode, bron, zekerheid: a.zekerheid });
    if (a.waarde.plaats) uit.push({ sleutel: 'plaats', label: BASIS.plaats, waarde: a.waarde.plaats, bron, zekerheid: a.zekerheid });
  }
  const soort = r.feiten.find((f) => f.sleutel === 'soort');
  const type = soort && woningtypeUit(String(soort.waarde));
  if (soort && type) uit.push({ sleutel: 'woningtype', label: BASIS.woningtype, waarde: type, bron: `${soort.bron}: '${soort.waarde}'`, zekerheid: 'middel', toelichting: 'afgeleid uit de soort woning' });
  // Zonder 'soort woning' in de kenmerken: het type dat de omschrijving noemt (afgeleid, zekerheid middel).
  const tekst = r.gegevens.woningtype_tekst as { waarde: string; pagina?: number; toelichting?: string } | undefined;
  const type2 = !type && tekst && woningtypeUit(String(tekst.waarde));
  if (tekst && type2) uit.push({ sleutel: 'woningtype', label: BASIS.woningtype, waarde: type2, bron: `brochure p. ${tekst.pagina}: '${tekst.waarde}'`, zekerheid: 'middel', toelichting: tekst.toelichting ?? 'afgeleid uit de omschrijving' });
  // Objectnaam (eigennaam van het object, bv. 'Erve …'): afgeleid uit de brochuretekst.
  const on = r.gegevens.objectnaam as { waarde: string; pagina?: number; zekerheid?: string; toelichting?: string } | undefined;
  if (on) uit.push({ sleutel: 'objectnaam', label: 'Objectnaam', waarde: on.waarde, bron: `brochure p. ${on.pagina}`, zekerheid: on.zekerheid ?? 'middel', toelichting: on.toelichting });
  for (const f of r.feiten) uit.push({ sleutel: `feit.${f.sleutel}`, label: f.label, waarde: f.waarde, eenheid: f.eenheid ?? null, bron: f.bron,
    zekerheid: f.zekerheid, verificatie: f.verificatie, toelichting: f.toelichting });
  const d = r.gegevens.disclaimer as { waarde: string; pagina?: number } | undefined;
  if (d) uit.push({ sleutel: 'disclaimer', label: 'Disclaimer makelaar', waarde: d.waarde, bron: `brochure p. ${d.pagina}` });
  return uit;
}

export type Conflict = { ernst: string; bronnen: string[] };
/** 'conflict' van de generator = inhoudelijke tegenstrijdigheid; 'onduidelijk' = mogelijke terminologische afwijking. */
export const soortConflict = (c: Conflict) => (c.ernst === 'conflict' ? 'tegenstrijdigheid' : 'terminologie');

// Financiële gegevens in de lopende brochuretekst. Ze worden als feit met bron vastgelegd, maar niet
// automatisch gepubliceerd: de makelaar bepaalt welke financiële gegevens op de website komen.
const FINANCIEEL: [RegExp, string, string][] = [
  [/bijdrage\s+(?:aan\s+de\s+)?vve[^€\n]{0,25}€\s?([\d.]+(?:,\d+)?)(?:\s*(?:per|p\/)\s*(maand|jaar|m|j)\b)?/i, 'vve_bijdrage', 'Bijdrage VvE'],
  [/vve[- ]bijdrage[^€\n]{0,25}€\s?([\d.]+(?:,\d+)?)(?:\s*(?:per|p\/)\s*(maand|jaar|m|j)\b)?/i, 'vve_bijdrage', 'Bijdrage VvE'],
  [/servicekosten[^€\n]{0,25}€\s?([\d.]+(?:,\d+)?)(?:\s*(?:per|p\/)\s*(maand|jaar|m|j)\b)?/i, 'servicekosten', 'Servicekosten'],
];
export function financieleKandidaten(md: string, hoofdstukken: { id: string; titel: string; paginas: number[] }[]): Kandidaat[] {
  const uit: Kandidaat[] = [];
  let h: { titel: string; paginas: number[] } | undefined;
  for (const regel of md.split('\n')) {
    const kop = regel.match(/^# hoofdstuk ([a-z0-9-]+)/);
    if (kop) { h = hoofdstukken.find((x) => x.id === kop[1]); continue; }
    for (const [rx, sleutel, label] of FINANCIEEL) {
      const m = regel.match(rx);
      if (!m || uit.some((k) => k.sleutel === `feit.${sleutel}`)) continue;
      const per = m[2] ? ({ m: 'maand', j: 'jaar' } as Record<string, string>)[m[2].toLowerCase()] ?? m[2].toLowerCase() : null;
      uit.push({ sleutel: `feit.${sleutel}`, label, waarde: Number(m[1].replace(/\./g, '').replace(',', '.')), eenheid: per ? `€ per ${per}` : '€',
        bron: `brochure p. ${h?.paginas?.[0] ?? '?'} (${h?.titel ?? 'tekst'}: '${regel.replace(/^[-*\s]+/, '').trim()}')`, zekerheid: 'hoog',
        toelichting: 'financieel gegeven; niet automatisch gepubliceerd', publiceren: false });
    }
  }
  return uit;
}

const gelijk = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

async function spiegelProject(c: pg.PoolClient, project: string, sleutel: string, waarde: unknown) {
  if (isBasis(sleutel)) await c.query(`UPDATE project SET ${sleutel} = $2, gewijzigd_op = now() WHERE id = $1`, [project, waarde]);
}

/**
 * Vult na een import de lege gegevens aan. Bestaande projectwaarden zonder gegeven (ingevoerd in het
 * projectformulier vóór de aanlevering) gelden als handmatig en dus beschermd. Geeft de telling terug.
 */
export async function vulAan(c: pg.PoolClient, gebruiker: string, project: { id: string; kantoor_id: string } & Record<string, unknown>, verwerking: string, lijst: Kandidaat[]) {
  const t = { aangevuld: 0, bijgewerkt: 0, beschermd: 0, gelijk: 0 };
  const bestaand = new Map((await c.query('SELECT * FROM gegeven WHERE project_id = $1', [project.id])).rows.map((r) => [r.sleutel, r]));
  for (const s of Object.keys(BASIS)) if (!bestaand.has(s) && project[s] != null) {
    const r = (await c.query(`INSERT INTO gegeven (project_id, kantoor_id, sleutel, label, waarde, herkomst, status, bron, gewijzigd_door)
      VALUES ($1, $2, $3, $4, $5, 'handmatig', 'goedgekeurd', 'projectformulier', $6) RETURNING *`,
      [project.id, project.kantoor_id, s, BASIS[s as Basis], JSON.stringify(project[s]), gebruiker])).rows[0];
    bestaand.set(s, r);
  }
  for (const k of lijst) {
    const oud = bestaand.get(k.sleutel);
    if (oud && gelijk(oud.waarde, k.waarde) && (oud.eenheid ?? null) === (k.eenheid ?? null)) { t.gelijk++; continue; }
    // Goedgekeurd, handmatig of afgewezen: nooit automatisch vervangen (afwijkingen worden gemeld).
    if (oud && oud.status !== 'overgenomen') { t.beschermd++; continue; }
    if (oud) {
      await c.query(`UPDATE gegeven SET label = $3, waarde = $4, eenheid = $5, bron = $6, verwerking_id = $7, gewijzigd_door = $8, gewijzigd_op = now()
        WHERE project_id = $1 AND sleutel = $2`, [project.id, k.sleutel, k.label, JSON.stringify(k.waarde), k.eenheid ?? null, k.bron, verwerking, gebruiker]);
      t.bijgewerkt++;
    } else {
      await c.query(`INSERT INTO gegeven (project_id, kantoor_id, sleutel, label, waarde, eenheid, herkomst, status, verwerking_id, bron, gewijzigd_door, publiceren)
        VALUES ($1, $2, $3, $4, $5, $6, 'brochure', 'overgenomen', $7, $8, $9, $10)`,
        [project.id, project.kantoor_id, k.sleutel, k.label, JSON.stringify(k.waarde), k.eenheid ?? null, verwerking, k.bron, gebruiker, k.publiceren ?? true]);
      t.aangevuld++;
    }
    await spiegelProject(c, project.id, k.sleutel, k.waarde);
  }
  await audit(c, { gebruiker, actie: 'gegevens_aanvullen', tabel: 'gegeven', id: project.id, nieuw: t });
  return t;
}

/** Controleert en normaliseert een handmatige waarde. */
export function valideerWaarde(sleutel: string, waarde: unknown, eenheid?: string | null): { ok: true; waarde: unknown } | { ok: false; fout: string } {
  if (waarde == null || (typeof waarde === 'string' && !waarde.trim())) return { ok: false, fout: 'Vul een waarde in' };
  if (sleutel === 'postcode') {
    const p = normaliseerPostcode(String(waarde));
    return p ? { ok: true, waarde: p } : { ok: false, fout: 'Gebruik 1234 AB' };
  }
  if (sleutel === 'woningtype') return (WONINGTYPEN as readonly string[]).includes(String(waarde)) ? { ok: true, waarde } : { ok: false, fout: 'Kies een woningtype uit de lijst' };
  if (eenheid === 'm²' || eenheid === 'm³') {
    const n = Number(String(waarde).replace(/\./g, '').replace(',', '.'));
    return Number.isFinite(n) && n > 0 && n < 1e7 ? { ok: true, waarde: n } : { ok: false, fout: `Geef een getal (${eenheid})` };
  }
  const s = String(waarde).trim();
  if (s.length > 2000) return { ok: false, fout: 'Te lang (maximaal 2000 tekens)' };
  return { ok: true, waarde: s };
}

/**
 * Een handeling op één gegeven.
 *   goedkeuren        de huidige waarde bevestigen (herkomst blijft)
 *   corrigeren        handmatige waarde; altijd goedgekeurd, bron 'handmatig'
 *   brochure          de waarde uit de laatste import overnemen; over een goedgekeurde waarde
 *                     alleen met bevestigd = true
 */
export async function bewerkGegeven(c: pg.PoolClient, gebruiker: string, project: { id: string; kantoor_id: string },
  sleutel: string, h: { actie: string; waarde?: unknown; label?: string; eenheid?: string | null; bevestigd?: boolean; motivering?: string },
  extractie: Kandidaat | null, conflict: Conflict | null = null) {
  const oud = (await c.query('SELECT * FROM gegeven WHERE project_id = $1 AND sleutel = $2', [project.id, sleutel])).rows[0] ?? null;
  // Een tegenstrijdigheid (of terminologische afwijking) in de brochure wordt nooit stilzwijgend opgelost:
  // de eerste vaststelling vraagt een bevestiging en een motivering, die bij het gegeven worden bewaard.
  const besluitNodig = !!conflict && !oud?.besluit && ['goedkeuren', 'corrigeren', 'brochure', 'afwijzen'].includes(h.actie);
  const motivering = typeof h.motivering === 'string' ? h.motivering.trim() : '';
  if (besluitNodig && (h.bevestigd !== true || motivering.length < 3)) return { fout: 'besluit' as const };
  let nieuw;
  if (h.actie === 'goedkeuren') {
    if (!oud) return { fout: 'onbekend' as const };
    nieuw = (await c.query(`UPDATE gegeven SET status = 'goedgekeurd', gewijzigd_door = $3, gewijzigd_op = now() WHERE project_id = $1 AND sleutel = $2 RETURNING *`,
      [project.id, sleutel, gebruiker])).rows[0];
  } else if (h.actie === 'corrigeren') {
    const label = oud?.label ?? extractie?.label ?? (isBasis(sleutel) ? BASIS[sleutel] : h.label?.trim());
    if (!label) return { fout: 'label' as const };
    const eenheid = h.eenheid !== undefined ? h.eenheid : (oud?.eenheid ?? extractie?.eenheid ?? null);
    const v = valideerWaarde(sleutel, h.waarde, eenheid);
    if (!v.ok) return { fout: 'waarde' as const, melding: v.fout };
    nieuw = (await c.query(`INSERT INTO gegeven (project_id, kantoor_id, sleutel, label, waarde, eenheid, herkomst, status, bron, gewijzigd_door)
      VALUES ($1, $2, $3, $4, $5, $6, 'handmatig', 'goedgekeurd', $7, $8)
      ON CONFLICT (project_id, sleutel) DO UPDATE SET waarde = EXCLUDED.waarde, eenheid = EXCLUDED.eenheid, herkomst = 'handmatig', status = 'goedgekeurd',
        bron = EXCLUDED.bron, verwerking_id = NULL, gewijzigd_door = EXCLUDED.gewijzigd_door, gewijzigd_op = now() RETURNING *`,
      [project.id, project.kantoor_id, sleutel, label, JSON.stringify(v.waarde), eenheid, `handmatig ${new Date().toLocaleDateString('nl-NL')}`, gebruiker])).rows[0];
  } else if (h.actie === 'brochure') {
    if (!extractie) return { fout: 'geen_extractie' as const };
    if (oud?.status === 'goedgekeurd' && h.bevestigd !== true) return { fout: 'bevestiging' as const };
    nieuw = (await c.query(`INSERT INTO gegeven (project_id, kantoor_id, sleutel, label, waarde, eenheid, herkomst, status, bron, gewijzigd_door, publiceren)
      VALUES ($1, $2, $3, $4, $5, $6, 'brochure', 'goedgekeurd', $7, $8, $9)
      ON CONFLICT (project_id, sleutel) DO UPDATE SET waarde = EXCLUDED.waarde, eenheid = EXCLUDED.eenheid, herkomst = 'brochure', status = 'goedgekeurd',
        bron = EXCLUDED.bron, gewijzigd_door = EXCLUDED.gewijzigd_door, gewijzigd_op = now() RETURNING *`,
      [project.id, project.kantoor_id, sleutel, extractie.label, JSON.stringify(extractie.waarde), extractie.eenheid ?? null, extractie.bron, gebruiker, extractie.publiceren ?? true])).rows[0];
  } else if (h.actie === 'afwijzen') {
    // Gemotiveerd afwijzen: het brochuregegeven wordt niet gebruikt. Alleen voor brochuregegevens.
    if (!oud || oud.herkomst !== 'brochure') return { fout: 'onbekend' as const };
    if (motivering.length < 3) return { fout: 'motivering' as const };
    nieuw = (await c.query(`UPDATE gegeven SET status = 'afgewezen', gewijzigd_door = $3, gewijzigd_op = now() WHERE project_id = $1 AND sleutel = $2 RETURNING *`,
      [project.id, sleutel, gebruiker])).rows[0];
  } else return { fout: 'actie' as const };
  if (!nieuw) return { fout: 'geweigerd' as const };
  if (besluitNodig) {
    const besluit = { soort: soortConflict(conflict!), keuze: nieuw.waarde, motivering, bronnen: conflict!.bronnen, door: gebruiker, op: new Date().toISOString() };
    nieuw = (await c.query('UPDATE gegeven SET besluit = $3 WHERE project_id = $1 AND sleutel = $2 RETURNING *', [project.id, sleutel, JSON.stringify(besluit)])).rows[0];
  }
  await spiegelProject(c, project.id, sleutel, nieuw.status === 'afgewezen' ? null : nieuw.waarde);
  await legVast(c, { project: project.id, door: gebruiker, onderwerp: `gegeven: ${nieuw.label}`, handeling: { goedkeuren: 'goedgekeurd', corrigeren: 'gecorrigeerd', brochure: 'brochurewaarde overgenomen', afwijzen: 'afgewezen' }[h.actie] ?? h.actie,
    waarde: { sleutel, waarde: nieuw.waarde, eenheid: nieuw.eenheid, ...(oud && JSON.stringify(oud.waarde) !== JSON.stringify(nieuw.waarde) ? { was: oud.waarde } : {}) }, motivering: motivering || null });
  await audit(c, { gebruiker, actie: `gegeven_${h.actie}`, tabel: 'gegeven', id: `${project.id}/${sleutel}`, oud, nieuw });
  return { gegeven: nieuw };
}

/** Wijzigingen via het projectformulier: een gewijzigd basisveld wordt een handmatig (goedgekeurd) gegeven. */
export async function vanFormulier(c: pg.PoolClient, gebruiker: string, project: { id: string; kantoor_id: string }, oud: Record<string, unknown> | null, nieuw: Record<string, unknown>) {
  for (const s of Object.keys(BASIS) as Basis[]) {
    if (oud && oud[s] === nieuw[s]) continue;
    if (nieuw[s] == null) { if (oud) await c.query('DELETE FROM gegeven WHERE project_id = $1 AND sleutel = $2', [project.id, s]); continue; }
    await c.query(`INSERT INTO gegeven (project_id, kantoor_id, sleutel, label, waarde, herkomst, status, bron, gewijzigd_door)
      VALUES ($1, $2, $3, $4, $5, 'handmatig', 'goedgekeurd', 'projectformulier', $6)
      ON CONFLICT (project_id, sleutel) DO UPDATE SET waarde = EXCLUDED.waarde, herkomst = 'handmatig', status = 'goedgekeurd', bron = 'projectformulier',
        verwerking_id = NULL, gewijzigd_door = EXCLUDED.gewijzigd_door, gewijzigd_op = now()`,
      [project.id, project.kantoor_id, s, BASIS[s], JSON.stringify(nieuw[s]), gebruiker]);
  }
}
