// API van de productiestudio. Luistert alleen op 127.0.0.1.
//
// Elke route behalve /api/inloggen en /api/inlogopties vraagt een aangemelde gebruiker: via de
// centrale Rhadix-login (api/src/rhadixsso.ts) of, als noodtoegang, de eigen sessie (STUDIO_LOKALE_LOGIN).
// Gebruikersgegevens worden altijd gelezen en geschreven via alsGebruiker(): de database (RLS)
// bepaalt wat iemand ziet.
import Fastify, { type FastifyReply, type FastifyRequest } from 'fastify';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { config, ROOT } from './config.ts';
import { alsGebruiker, audit, databaseStatus, migreer, pool } from './db.ts';
import { generatorStatus, profielCatalogus, profielen, standaardOntwerpsysteem } from './generator.ts';
import { COOKIE, beeindigSessie, leesCookie, meldAan, sessieCookie, sessieGebruiker, wisCookie } from './auth.ts';
import { meldAanViaRhadix, SSO_MELDING, ssoActief, wisSsoCache, type Huisstijl, type SsoFout } from './rhadixsso.ts';
import { isThema, themaVoor, type Thema } from './themas.ts';
import { aanvraagBijConcept, metInternePlaatshouder } from './zonschaduw.ts';
import { overzichtRedactie, voegOnderdeelToe, wisRedactie, zetFoto, zetTekst, zetVolgorde } from './redactie.ts';
import { toegangsoverzicht } from './toegang.ts';
import { aandacht, markeerGezien, relevanteVerbeterpunten, rolVan } from './aandacht.ts';
import { behandel, dienIn, puntenOpen, puntenVanProject } from './verbeterpunten.ts';
import { controleerDomein, geldigNlDomein, legDomeinwens, legZonschaduw, leesKeuzes } from './keuzes.ts';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { leesKantoor, lijstKantoren, maakKantoor, valideerKantoor, wijzigKantoor } from './kantoren.ts';
import { foutMelding } from './voortgang.ts';
import { beslisKoppeling, bulkGoedkeuren, conflictVoor, corrigeerCategorie, extractieVoor, herstelVerwerkingen, leverAan, overzicht, slaOp, trekIn, vraagVerwerking, wekVerwerker } from './aanlevering.ts';
import { bewerkGegeven } from './gegevens.ts';
import { bevestigVoorstel, leesHuisstijl, logoUitBrochure, uploadLogo } from './huisstijl.ts';
import { miniatuur, opslagPad } from './opslag.ts';
import { createReadStream } from 'node:fs';
import { beoordeling, beslis, kwaliteitscontrole, snelleBeoordeling } from './controle.ts';
import { registreerActiviteit } from './tijd.ts';
import { kandidaatKantoren, kantoorControle, zetOver, zetVormgeving } from './kantoorwissel.ts';
import { activeer, overzichtPublicatie, publicatieBestand, vraagPublicatieversie, zetOpenbaar } from './publicatie.ts';
import { beoordeelConcept, conceptBestand, leesConcept, lijstConcepten, magGenereren, vraagConcept } from './concepten.ts';
import { leesProject, lijstProjecten, maakProject, STATUSSEN, telling, valideerProject, wijzigProject, WONINGTYPEN } from './projecten.ts';

const STUDIO_VERSIE = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version as string;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

declare module 'fastify' { interface FastifyRequest { gebruiker: string; huisstijl: Huisstijl | null } }

type Ik = { id: string; email: string; naam: string; platformbeheer: boolean; kantoren: { id: string; naam: string; rol: string }[]; bron: 'rhadix' | 'lokaal'; thema: Thema | null };

async function ik(gebruiker: string): Promise<Ik> {
  return alsGebruiker(gebruiker, async (c) => {
    const g = (await c.query('SELECT id, email, naam, platformrol, extern_bron FROM gebruiker WHERE id = $1', [gebruiker])).rows[0];
    const rijen = (await c.query(`SELECT k.id, k.merknaam AS naam, l.rol, k.slug FROM lidmaatschap l JOIN kantoor k ON k.id = l.kantoor_id
      WHERE l.gebruiker_id = $1 ORDER BY lower(k.merknaam)`, [gebruiker])).rows;
    const platformbeheer = g.platformrol === 'platformbeheer';
    return { id: g.id, email: g.email, naam: g.naam, platformbeheer, kantoren: rijen.map(({ slug: _s, ...k }) => k),
      bron: g.extern_bron === 'rhadix' ? 'rhadix' : 'lokaal',
      thema: themaVoor(platformbeheer, rijen.map((r) => r.slug), config.kantoorthemas) };
  });
}

/** Mag de eigen wachtwoordlogin hier? Online alleen via een SSH-tunnel (Host 127.0.0.1, niet via Cloudflare). */
export function lokaleLoginToegestaan(req: FastifyRequest) {
  if (config.lokaleLogin === 'aan') return true;
  if (config.lokaleLogin === 'uit') return false;
  const host = (req.headers.host ?? '').replace(/:\d+$/, '');
  return (host === '127.0.0.1' || host === 'localhost') && !req.headers['cf-connecting-ip'];
}

// Fouten uit de database die op een rechten- of uniciteitsprobleem wijzen, netjes vertalen.
function dbFout(e: unknown, reply: FastifyReply) {
  const code = (e as { code?: string }).code;
  if (code === '42501') return reply.code(403).send({ fout: 'Geen rechten voor deze handeling' });
  if (code === '23505') return reply.code(409).send({ fout: 'Bestaat al', fouten: { slug: 'Deze korte naam is al in gebruik' } });
  throw e;
}

// ── Previewcookie: toegang tot de bestanden van één concept, na aanmelding (zie /api/voorbeeld) ──
// Ondertekend met een geheim dat alleen in dit proces bestaat (na een herstart opnieuw aanmelden),
// 2 uur geldig, alleen voor het pad van dit concept. SameSite=None: de sandbox heeft een anonieme
// herkomst; het cookie blijft first-party (zelfde site) en is HttpOnly en Secure.
const VOORBEELD_GEHEIM = randomBytes(32);
const VOORBEELD_DUUR_S = 2 * 60 * 60;
const VOORBEELD_COOKIE = 'mp_voorbeeld';
// Ook voor de eindcontrole van een publicatieversie (/api/publicatie/<token>/): eigen pad in de handtekening.
type Soort = 'voorbeeld' | 'publicatie';
const voorbeeldHandtekening = (tok: string, tot: number, soort: Soort = 'voorbeeld') =>
  createHmac('sha256', VOORBEELD_GEHEIM).update(soort === 'voorbeeld' ? `${tok}.${tot}` : `${soort}.${tok}.${tot}`).digest('base64url');
function voorbeeldCookie(tok: string, soort: Soort = 'voorbeeld') {
  const tot = Math.floor(Date.now() / 1000) + VOORBEELD_DUUR_S;
  return `${VOORBEELD_COOKIE}=${tot}.${voorbeeldHandtekening(tok, tot, soort)}; Path=/api/${soort}/${tok}/; Max-Age=${VOORBEELD_DUUR_S}; HttpOnly; Secure; SameSite=None`;
}
function geldigVoorbeeldCookie(req: FastifyRequest, tok: string, soort: Soort = 'voorbeeld') {
  const [tot, sig] = (leesCookie(req.headers.cookie, VOORBEELD_COOKIE) ?? '').split('.');
  if (!tot || !sig || !(Number(tot) > Date.now() / 1000)) return false;
  const verwacht = Buffer.from(voorbeeldHandtekening(tok, Number(tot), soort)), echt = Buffer.from(sig);
  return verwacht.length === echt.length && timingSafeEqual(verwacht, echt);
}

export function bouwApp() {
  const app = Fastify({ logger: { level: 'warn' }, bodyLimit: 64 * 1024 });
  app.decorateRequest('gebruiker', '');
  app.decorateRequest('huisstijl', null);
  // Bestanden komen als ruwe inhoud binnen (één bestand per verzoek); het type volgt uit de inhoud zelf.
  for (const type of ['application/pdf', 'application/octet-stream', /^image\//])
    app.addContentTypeParser(type, { parseAs: 'buffer', bodyLimit: 160 * 1024 * 1024 }, (_req, body, done) => done(null, body));

  const toegestaneHerkomst = new Set([`http://127.0.0.1:${config.webPoort}`, `http://localhost:${config.webPoort}`, ...config.herkomst]);

  app.addHook('onRequest', async (req, reply) => {
    // Wijzigende verzoeken alleen vanaf de eigen interface (naast SameSite=Strict op het cookie).
    const origin = req.headers.origin;
    if (req.method !== 'GET' && origin && !toegestaneHerkomst.has(origin)) return reply.code(403).send({ fout: 'Onbekende herkomst' });
    // Op het pad vergelijken, zonder querystring (/api/inlogopties?merk=… blijft openbaar).
    const pad = req.url.split('?')[0];
    if (pad === '/api/inloggen' || pad === '/api/gezond' || pad === '/api/inlogopties') return;
    // Preview van een concept: toegang via het geheime voorbeeldtoken in het pad (alleen lezen).
    // Preview van een concept: eigen toegangscontrole in de route (aanmelding of previewcookie).
    if (req.method === 'GET' && req.url.startsWith('/api/voorbeeld/')) return;
    // Eindcontrole van een publicatieversie: idem (aanmelding of cookie), toegang in de route.
    if (req.method === 'GET' && req.url.startsWith('/api/publicatie/')) return;
    const a = await aanmelding(req);
    if (a && 'gebruiker' in a) {
      // Het Rhadix-cookie gaat naar elke rhadix.nl-app (SameSite=Lax); wijzigingen daarom alleen met
      // een expliciete, eigen herkomst: een andere rhadix.nl-app kan hier niets namens de gebruiker doen.
      if (a.sso && req.method !== 'GET' && !(origin && toegestaneHerkomst.has(origin))) return reply.code(403).send({ fout: 'Onbekende herkomst' });
      req.gebruiker = a.gebruiker; req.huisstijl = a.huisstijl;
      return;
    }
    if (a) return reply.code(403).send({ fout: SSO_MELDING[a.fout], sso: a.fout });
    return reply.code(401).send({ fout: 'Niet ingelogd' });
  });

  /** Wie is dit? Noodtoegang (eigen sessie, alleen waar toegestaan) of de centrale Rhadix-login. */
  async function aanmelding(req: FastifyRequest): Promise<{ gebruiker: string; huisstijl: Huisstijl | null; sso: boolean } | { fout: SsoFout } | null> {
    const g = lokaleLoginToegestaan(req) ? await sessieGebruiker(leesCookie(req.headers.cookie)) : null;
    if (g) return { gebruiker: g, huisstijl: null, sso: false };
    const token = ssoActief() ? leesCookie(req.headers.cookie, config.sso.cookie) : undefined;
    if (!token) return null;
    const r = await meldAanViaRhadix(token);
    if (r.ok) return { gebruiker: r.gebruikerId, huisstijl: r.huisstijl, sso: true };
    return r.fout === 'ongeldig' ? null : { fout: r.fout };
  }

  const alleenPlatform = async (req: FastifyRequest, reply: FastifyReply) => {
    if (!(await ik(req.gebruiker)).platformbeheer) return reply.code(403).send({ fout: 'Alleen voor platformbeheer' });
  };

  // Rollen binnen het kantoor (migratie 010): platformbeheer overal; kantoorbeheerder en makelaar
  // werken in het eigen kantoor. De database (RLS) dwingt dit ook zelf af; deze controles geven een
  // nette melding en bewaken de handelingen die alleen de kantoorbeheerder mag.
  type Recht = 'produceren' | 'kantoorbeheer';
  const KANTOOR_VAN: Record<'project' | 'kantoor' | 'concept' | 'bestand', string> = {
    project: 'SELECT kantoor_id AS k FROM project WHERE id = $1',
    kantoor: 'SELECT id AS k FROM kantoor WHERE id = $1',
    concept: 'SELECT kantoor_id AS k FROM concept WHERE id = $1',
    bestand: 'SELECT kantoor_id AS k FROM bestand WHERE id = $1',
  };
  async function rechtOp(gebruiker: string, soort: keyof typeof KANTOOR_VAN, id: string) {
    if (!UUID.test(id)) return null;
    return alsGebruiker(gebruiker, async (c) => {
      const k = (await c.query(KANTOOR_VAN[soort], [id])).rows[0]?.k;
      if (!k) return null;    // niet zichtbaar: ander kantoor of bestaat niet
      return (await c.query('SELECT app.mag_produceren($1) AS produceren, app.is_kantoorbeheer($1) AS kantoorbeheer', [k])).rows[0] as Record<Recht, boolean>;
    });
  }
  const vereist = (recht: Recht, soort: keyof typeof KANTOOR_VAN = 'project') => async (req: FastifyRequest, reply: FastifyReply) => {
    const r = await rechtOp(req.gebruiker, soort, (req.params as { id: string }).id);
    if (!r) return reply.code(404).send({ fout: 'Niet gevonden' });
    if (!r[recht]) return reply.code(403).send({ fout: recht === 'kantoorbeheer' ? 'Alleen voor de kantoorbeheerder' : 'Geen rechten voor dit kantoor' });
  };
  const productie = vereist('produceren'), kantoorbeheer = vereist('kantoorbeheer', 'kantoor');

  // ── Inloggen en sessie ──────────────────────────────────────────────────
  // Wat het inlogscherm toont: de Rhadix-login en/of de eigen login, en waarom een Rhadix-aanmelding
  // (nog) niet lukt. Geeft alleen iets over het cookie van de aanvrager zelf.
  app.get<{ Querystring: { merk?: string } }>('/api/inlogopties', async (req) => {
    let melding: string | null = null;
    const merk = isThema(req.query.merk) ? req.query.merk : null;
    const token = ssoActief() ? leesCookie(req.headers.cookie, config.sso.cookie) : undefined;
    if (token) { const r = await meldAanViaRhadix(token); if (!r.ok && r.fout !== 'ongeldig') melding = SSO_MELDING[r.fout]; }
    // `inloggen`: rechtstreekse ingang op het platform (?app=<slug>); na het inloggen stuurt Rhadix
    // direct terug naar dit portaal, zonder applicatieoverzicht. De slug is de vaste app-slug.
    return { rhadix: ssoActief() ? config.sso.platform : null,
      inloggen: ssoActief() ? `${config.sso.platform}/?app=${encodeURIComponent(config.sso.app)}${merk ? `&merk=${merk}` : ''}` : null,
      // Merkvariant van de ingang (alleen een bekend thema, zie api/src/themas.ts).
      merk, lokaal: lokaleLoginToegestaan(req), melding,
      // Zichtbaar onderscheid in de interface: alles behalve productie krijgt een omgevingsband.
      omgeving: config.omgeving };
  });

  app.post<{ Body: { email?: string; wachtwoord?: string } }>('/api/inloggen', async (req, reply) => {
    if (!lokaleLoginToegestaan(req)) return reply.code(403).send({ fout: 'Inloggen gaat via Rhadix' });
    const { email, wachtwoord } = req.body ?? {};
    if (typeof email !== 'string' || typeof wachtwoord !== 'string' || !email || !wachtwoord)
      return reply.code(400).send({ fout: 'Vul e-mailadres en wachtwoord in' });
    const r = await meldAan(email.trim(), wachtwoord);
    if (!r.ok) return r.reden === 'geblokkeerd'
      ? reply.code(429).send({ fout: 'Te veel mislukte pogingen. Probeer het over 15 minuten opnieuw.' })
      : reply.code(401).send({ fout: 'E-mailadres of wachtwoord onjuist' });
    reply.header('set-cookie', sessieCookie(r.token));
    return ik(r.gebruikerId);
  });

  app.post('/api/uitloggen', async (req, reply) => {
    await beeindigSessie(leesCookie(req.headers.cookie, COOKIE));
    reply.header('set-cookie', wisCookie());
    return { ok: true };
  });

  app.get('/api/ik', async (req) => {
    const i = await ik(req.gebruiker);
    // Sessiecode (eenrichting afgeleid van het aanmeldtoken; niet het token zelf): elke nieuwe aanmelding geeft
    // een nieuwe code, tabbladen binnen dezelfde aanmelding delen hem. Gebruikt voor 'één melding per sessie'.
    const token = leesCookie(req.headers.cookie) ?? (ssoActief() ? leesCookie(req.headers.cookie, config.sso.cookie) : undefined);
    const sessie = token ? createHash('sha256').update(`mp-sessie:${token}`).digest('base64url').slice(0, 16) : null;
    // Centraal uitloggen; daarna landt de gebruiker weer op de ingang van dit portaal (met het eigen merk).
    return { ...i, sessie, huisstijl: req.huisstijl,
      uitloggen: ssoActief() ? `${config.sso.platform}/api/auth/logout?app=${encodeURIComponent(config.sso.app)}${i.thema ? `&merk=${i.thema}` : ''}` : null };
  });

  // ── Koppeling kantoor ↔ Rhadix-organisatie (alleen platformbeheer; op ID, nooit op naam) ──
  app.get('/api/rhadix-organisaties', { preHandler: alleenPlatform }, async (req) => alsGebruiker(req.gebruiker, async (c) =>
    (await c.query(`SELECT o.tenant_id, o.naam, o.laatst_gezien, k.id AS kantoor_id, k.merknaam AS kantoor
      FROM rhadix_organisatie o LEFT JOIN kantoor k ON k.rhadix_tenant_id = o.tenant_id ORDER BY lower(o.naam)`)).rows));

  app.put<{ Params: { id: string }; Body: { tenant_id?: string | null } }>('/api/kantoren/:id/rhadix-organisatie', { preHandler: alleenPlatform }, async (req, reply) => {
    const t = req.body?.tenant_id ?? null;
    if (!UUID.test(req.params.id) || (t !== null && (typeof t !== 'string' || !UUID.test(t))))
      return reply.code(400).send({ fout: 'Ongeldig organisatie-ID', fouten: { tenant_id: 'Een organisatie-ID (UUID) uit Rhadix' } });
    try {
      const r = await alsGebruiker(req.gebruiker, async (c) => {
        const oud = (await c.query('SELECT rhadix_tenant_id FROM kantoor WHERE id = $1', [req.params.id])).rows[0];
        if (!oud) return null;
        await c.query('UPDATE kantoor SET rhadix_tenant_id = $2, gewijzigd_op = now() WHERE id = $1', [req.params.id, t?.toLowerCase() ?? null]);
        await audit(c, { gebruiker: req.gebruiker, actie: 'rhadix-koppeling', tabel: 'kantoor', id: req.params.id, oud, nieuw: { rhadix_tenant_id: t } });
        return { id: req.params.id, rhadix_tenant_id: t?.toLowerCase() ?? null };
      });
      wisSsoCache();
      return r ?? reply.code(404).send({ fout: 'Kantoor niet gevonden' });
    } catch (e) {
      if ((e as { code?: string }).code === '23505') return reply.code(409).send({ fout: 'Deze Rhadix-organisatie is al aan een ander kantoor gekoppeld' });
      return dbFout(e, reply);
    }
  });

  // ── Makelaarskantoren ───────────────────────────────────────────────────
  // ── Gebruikers en rollen (alleen lezen) ────────────────────────────────
  // Beheer van gebruikers, rollen, licenties en applicatietoegang gebeurt uitsluitend centraal in het
  // Rhadix-platform. Platformbeheer krijgt de verwijzing daarheen; een kantoorbeheerder ziet alleen
  // de leden van het eigen kantoor; een makelaar heeft geen toegang. Er is geen schrijfroute.
  app.get('/api/toegang', async (req, reply) => {
    const wie = await ik(req.gebruiker);
    const o = await alsGebruiker(req.gebruiker, (c) => toegangsoverzicht(c, wie.platformbeheer));
    if (!o) return reply.code(403).send({ fout: 'Alleen voor de kantoorbeheerder of platformbeheer' });
    return {
      rol: wie.platformbeheer ? 'platformbeheer' : 'kantoorbeheerder',
      // Alleen voor platformbeheer, en alleen het vast ingestelde platformadres (https, zie rhadixsso.ts).
      centraal_beheer: wie.platformbeheer && ssoActief() && config.sso.platform ? `${config.sso.platform}/` : null,
      ...o,
    };
  });

  // ── Aandachtspunten: inlogmelding en aandachtspaneel (migratie 016) ──────
  // Alleen lezen, behalve het eigen 'bewust bekeken'-tijdstip. Alles onder de rijregels van de aanvrager.
  app.get('/api/aandacht', async (req) => {
    const wie = await ik(req.gebruiker);
    return alsGebruiker(req.gebruiker, (c) => aandacht(c, wie.platformbeheer));
  });
  app.get('/api/aandacht/verbeterpunten', async (req, reply) => {
    const wie = await ik(req.gebruiker);
    const r = await alsGebruiker(req.gebruiker, async (c) => { const rol = await rolVan(c, wie.platformbeheer); return rol ? relevanteVerbeterpunten(c, rol) : null; });
    return r ?? reply.code(403).send({ fout: 'Geen verbeterpunten voor deze gebruiker' });
  });
  app.post<{ Params: { onderwerp: string } }>('/api/aandacht/:onderwerp/gezien', async (req, reply) => {
    const r = await alsGebruiker(req.gebruiker, (c) => markeerGezien(c, req.params.onderwerp));
    if ('fout' in r) return reply.code(404).send({ fout: 'Onbekend onderwerp' });
    return r;
  });

  app.get('/api/kantoren', async (req) => alsGebruiker(req.gebruiker, lijstKantoren));

  app.get<{ Params: { id: string } }>('/api/kantoren/:id', async (req, reply) => {
    if (!UUID.test(req.params.id)) return reply.code(404).send({ fout: 'Kantoor niet gevonden' });
    const k = await alsGebruiker(req.gebruiker, (c) => leesKantoor(c, req.params.id));
    return k ?? reply.code(404).send({ fout: 'Kantoor niet gevonden' });
  });

  app.post<{ Body: Record<string, unknown> }>('/api/kantoren', { preHandler: alleenPlatform }, async (req, reply) => {
    const v = valideerKantoor(req.body ?? {}, await profielen());
    if (!v.ok) return reply.code(400).send({ fout: 'Controleer de invoer', fouten: v.fouten });
    try { return reply.code(201).send(await alsGebruiker(req.gebruiker, (c) => maakKantoor(c, req.gebruiker, v.kantoor))); }
    catch (e) { return dbFout(e, reply); }
  });

  app.put<{ Params: { id: string }; Body: Record<string, unknown> }>('/api/kantoren/:id', { preHandler: kantoorbeheer }, async (req, reply) => {
    const v = valideerKantoor(req.body ?? {}, await profielen());
    if (!v.ok) return reply.code(400).send({ fout: 'Controleer de invoer', fouten: v.fouten });
    try {
      // Korte naam (mapnamen) en status blijven bij platformbeheer: voor de kantoorbeheerder ongewijzigd.
      if (!(await ik(req.gebruiker)).platformbeheer) {
        const oud = await alsGebruiker(req.gebruiker, (c) => leesKantoor(c, req.params.id));
        if (oud) Object.assign(v.kantoor, { slug: oud.slug, status: oud.status });
      }
      const r = await alsGebruiker(req.gebruiker, (c) => wijzigKantoor(c, req.gebruiker, req.params.id, v.kantoor));
      if (r === null) return reply.code(404).send({ fout: 'Kantoor niet gevonden' });
      if (r === 'geweigerd') return reply.code(403).send({ fout: 'Geen rechten voor deze handeling' });
      return r;
    } catch (e) { return dbFout(e, reply); }
  });

  // ── Catalogus: keuzelijsten uit de generator en het projectmodel ────────
  app.get('/api/catalogus/profielen', async () => ({ profielen: await profielen(), details: await profielCatalogus() }));
  app.get('/api/catalogus/project', async () => ({
    woningtypen: WONINGTYPEN, statussen: STATUSSEN.map(([waarde, label]) => ({ waarde, label })),
    profielen: await profielCatalogus(), ontwerpsysteem: await standaardOntwerpsysteem(),
  }));

  // ── Woningprojecten ─────────────────────────────────────────────────────
  app.get<{ Querystring: { kantoor?: string; status?: string; zoek?: string } }>('/api/projecten', async (req) =>
    alsGebruiker(req.gebruiker, async (c) => ({ projecten: await lijstProjecten(c, req.query), telling: await telling(c) })));

  app.get<{ Params: { id: string } }>('/api/projecten/:id', async (req, reply) => {
    const p = await alsGebruiker(req.gebruiker, (c) => leesProject(c, req.params.id));
    return p ?? reply.code(404).send({ fout: 'Woningproject niet gevonden' });
  });

  const projectFout = (reply: FastifyReply, fout: string) => ({
    kantoor: () => reply.code(400).send({ fout: 'Controleer de invoer', fouten: { kantoor_id: 'Kantoor niet gevonden' } }),
    inactief: () => reply.code(400).send({ fout: 'Controleer de invoer', fouten: { kantoor_id: 'Dit kantoor is inactief' } }),
    gereserveerd: () => reply.code(400).send({ fout: 'Controleer de invoer', fouten: { slug: 'Deze korte naam is gereserveerd' } }),
    kantoor_vast: () => reply.code(409).send({ fout: 'Het kantoor kan niet meer wijzigen: de aanlevering is al begonnen', fouten: { kantoor_id: 'Vast na de start van de aanlevering' } }),
    onbekend: () => reply.code(404).send({ fout: 'Woningproject niet gevonden' }),
    geweigerd: () => reply.code(403).send({ fout: 'Geen rechten voor deze handeling' }),
  } as Record<string, () => FastifyReply>)[fout]();

  app.post<{ Body: Record<string, unknown> }>('/api/projecten', async (req, reply) => {
    const v = valideerProject(req.body ?? {}, await profielen());
    if (v.ok) {
      const r = await rechtOp(req.gebruiker, 'kantoor', v.project.kantoor_id);
      if (!r?.produceren) return reply.code(400).send({ fout: 'Controleer de invoer', fouten: { kantoor_id: 'Kies een van uw kantoren' } });
      if (v.project.domein && !r.kantoorbeheer) return reply.code(403).send({ fout: 'Het definitieve websiteadres legt de kantoorbeheerder vast' });
    }
    if (!v.ok) return reply.code(400).send({ fout: 'Controleer de invoer', fouten: v.fouten });
    const ds = await standaardOntwerpsysteem();
    try {
      const r = await alsGebruiker(req.gebruiker, (c) => maakProject(c, req.gebruiker, v.project, ds));
      return 'fout' in r ? projectFout(reply, r.fout!) : reply.code(201).send(r.project);
    } catch (e) { return dbFout(e, reply); }
  });

  app.put<{ Params: { id: string }; Body: Record<string, unknown> }>('/api/projecten/:id', { preHandler: productie }, async (req, reply) => {
    const v = valideerProject(req.body ?? {}, await profielen());
    if (!v.ok) return reply.code(400).send({ fout: 'Controleer de invoer', fouten: v.fouten });
    const recht = await rechtOp(req.gebruiker, 'project', req.params.id);
    if (!recht?.kantoorbeheer) {
      const oud = await alsGebruiker(req.gebruiker, (c) => leesProject(c, req.params.id));
      if (v.project.domein && v.project.domein !== oud?.domein) return reply.code(403).send({ fout: 'Het definitieve websiteadres legt de kantoorbeheerder vast' });
    }
    try {
      const r = await alsGebruiker(req.gebruiker, (c) => wijzigProject(c, req.gebruiker, req.params.id, v.project));
      return 'fout' in r ? projectFout(reply, r.fout!) : r.project;
    } catch (e) { return dbFout(e, reply); }
  });

  // ── Aanlevering: bestanden, verwerkingen, gegevens ─────────────────────
  const UPLOAD = { preHandler: productie, bodyLimit: 160 * 1024 * 1024 };
  const LOGO = { preHandler: kantoorbeheer, bodyLimit: 160 * 1024 * 1024 };
  const bestandsnaam = (req: FastifyRequest) => { try { return decodeURIComponent(String(req.headers['x-bestandsnaam'] ?? '')); } catch { return ''; } };
  const isBuffer = (b: unknown): b is Buffer => Buffer.isBuffer(b);

  app.post<{ Params: { id: string }; Querystring: { soort?: string } }>('/api/projecten/:id/bestanden', UPLOAD, async (req, reply) => {
    const soort = req.query.soort;
    if (soort !== 'brochure' && soort !== 'foto') return reply.code(400).send({ fout: 'soort moet brochure of foto zijn' });
    if (!UUID.test(req.params.id)) return reply.code(404).send({ fout: 'Woningproject niet gevonden' });
    if (!isBuffer(req.body)) return reply.code(415).send({ fout: 'Stuur het bestand als ruwe inhoud' });
    const body = req.body;
    const r = await alsGebruiker(req.gebruiker, (c) => leverAan(c, req.gebruiker, req.params.id, soort, bestandsnaam(req), body));
    if ('fout' in r) return reply.code(r.fout === 'onbekend' ? 404 : r.fout === 'grootte' ? 413 : 415).send({ fout: r.melding });
    return reply.code(r.al_aanwezig ? 200 : 201).send(r);
  });

  app.delete<{ Params: { id: string } }>('/api/bestanden/:id', { preHandler: vereist('produceren', 'bestand') }, async (req, reply) => {
    if (!UUID.test(req.params.id)) return reply.code(404).send({ fout: 'Bestand niet gevonden' });
    const ok = await alsGebruiker(req.gebruiker, (c) => trekIn(c, req.gebruiker, req.params.id));
    return ok ? { ok } : reply.code(404).send({ fout: 'Bestand niet gevonden of niet in te trekken' });
  });

  // Fotocategorie handmatig corrigeren (gaat voor op de beeldherkenning).
  app.put<{ Params: { id: string }; Body: { categorie?: string } }>('/api/bestanden/:id/categorie', { preHandler: vereist('produceren', 'bestand') }, async (req, reply) => {
    if (!UUID.test(req.params.id)) return reply.code(404).send({ fout: 'Bestand niet gevonden' });
    const r = await alsGebruiker(req.gebruiker, (c) => corrigeerCategorie(c, req.gebruiker, req.params.id, String(req.body?.categorie ?? '')));
    if (!r) return reply.code(404).send({ fout: 'Foto niet gevonden' });
    return 'fout' in r ? reply.code(400).send(r) : r;
  });

  // ── Redactie (productiestudio, Rhadix): wijzigingen bovenop de brochure-inhoud; nooit automatisch overschreven ──
  const fout = (reply: FastifyReply, r: { fout: string; status?: number }) => reply.code(r.status ?? 400).send({ fout: r.fout });
  app.get<{ Params: { id: string } }>('/api/projecten/:id/redactie', async (req, reply) => {
    if (!UUID.test(req.params.id)) return reply.code(404).send({ fout: 'Woningproject niet gevonden' });
    return (await alsGebruiker(req.gebruiker, (c) => overzichtRedactie(c, req.params.id))) ?? reply.code(404).send({ fout: 'Woningproject niet gevonden' });
  });
  app.put<{ Params: { id: string; hoofdstuk: string }; Body: Record<string, unknown> }>('/api/projecten/:id/redactie/tekst/:hoofdstuk', { preHandler: alleenPlatform }, async (req, reply) => {
    if (!UUID.test(req.params.id) || !/^[a-z0-9-]{1,120}$/.test(req.params.hoofdstuk)) return reply.code(404).send({ fout: 'Niet gevonden' });
    const r = await alsGebruiker(req.gebruiker, (c) => zetTekst(c, req.gebruiker, req.params.id, req.params.hoofdstuk, req.body ?? {}));
    return 'fout' in r ? fout(reply, r) : r;
  });
  app.post<{ Params: { id: string }; Body: Record<string, unknown> }>('/api/projecten/:id/redactie/onderdelen', { preHandler: alleenPlatform }, async (req, reply) => {
    if (!UUID.test(req.params.id)) return reply.code(404).send({ fout: 'Woningproject niet gevonden' });
    const r = await alsGebruiker(req.gebruiker, (c) => voegOnderdeelToe(c, req.gebruiker, req.params.id, req.body ?? {}));
    return 'fout' in r ? fout(reply, r) : reply.code(201).send(r);
  });
  app.put<{ Params: { id: string }; Body: { hoofdstukken?: unknown } }>('/api/projecten/:id/redactie/volgorde', { preHandler: alleenPlatform }, async (req, reply) => {
    if (!UUID.test(req.params.id)) return reply.code(404).send({ fout: 'Woningproject niet gevonden' });
    const r = await alsGebruiker(req.gebruiker, (c) => zetVolgorde(c, req.gebruiker, req.params.id, req.body?.hoofdstukken));
    return 'fout' in r ? fout(reply, r) : r;
  });
  app.put<{ Params: { id: string }; Body: Record<string, unknown> }>('/api/projecten/:id/redactie/foto', { preHandler: alleenPlatform }, async (req, reply) => {
    if (!UUID.test(req.params.id)) return reply.code(404).send({ fout: 'Woningproject niet gevonden' });
    const r = await alsGebruiker(req.gebruiker, (c) => zetFoto(c, req.gebruiker, req.params.id, req.body ?? {}));
    return 'fout' in r ? fout(reply, r) : r;
  });
  app.delete<{ Params: { id: string; soort: string; sleutel: string }; Querystring: { bevestigd?: string } }>('/api/projecten/:id/redactie/:soort/:sleutel', { preHandler: alleenPlatform }, async (req, reply) => {
    if (!UUID.test(req.params.id) || !['tekst', 'foto', 'volgorde', 'onderdeel'].includes(req.params.soort)) return reply.code(404).send({ fout: 'Niet gevonden' });
    const r = await alsGebruiker(req.gebruiker, (c) => wisRedactie(c, req.gebruiker, req.params.id, req.params.soort, req.params.sleutel, req.query.bevestigd === 'ja'));
    return 'fout' in r ? fout(reply, r) : r;
  });
  // Koppeling brochurefoto ↔ origineel handmatig vastleggen ('koppelen', 'niet' of 'voorstel'); blijft gelden na een herimport.
  app.put<{ Params: { id: string }; Body: { besluit?: string; origineel?: string | null } }>('/api/bestanden/:id/koppeling', { preHandler: alleenPlatform }, async (req, reply) => {
    if (!UUID.test(req.params.id)) return reply.code(404).send({ fout: 'Bestand niet gevonden' });
    const o = req.body?.origineel && UUID.test(req.body.origineel) ? req.body.origineel : null;
    const r = await alsGebruiker(req.gebruiker, (c) => beslisKoppeling(c, req.gebruiker, req.params.id, String(req.body?.besluit ?? ''), o));
    if (!r) return reply.code(404).send({ fout: 'Brochurefoto niet gevonden' });
    return 'fout' in r ? reply.code(400).send(r) : r;
  });

  // Bestanden tonen: alleen wie het project (of kantoor) mag zien; nooit als uitvoerbare pagina.
  const toonBestand = (klein: boolean) => async (req: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply) => {
    if (!UUID.test(req.params.id)) return reply.code(404).send({ fout: 'Bestand niet gevonden' });
    const b = await alsGebruiker(req.gebruiker, async (c) => (await c.query('SELECT opslag, mime, sha256, originele_naam FROM bestand WHERE id = $1', [req.params.id])).rows[0]);
    if (!b) return reply.code(404).send({ fout: 'Bestand niet gevonden' });
    reply.header('x-content-type-options', 'nosniff').header('cache-control', 'private, max-age=3600')
      .header('content-security-policy', "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox");
    if (klein && b.mime.startsWith('image/')) return reply.type('image/webp').send(await miniatuur(b.opslag, b.sha256));
    reply.header('content-disposition', `inline; filename*=UTF-8''${encodeURIComponent(b.originele_naam.split('/').pop())}`);
    return reply.type(b.mime).send(createReadStream(opslagPad(b.opslag)));
  };
  app.get('/api/bestanden/:id', toonBestand(false));
  app.get('/api/bestanden/:id/miniatuur', toonBestand(true));

  // Wat deze gebruiker met dit project mag (voor de interface; de API en de database dwingen het zelf af).
  app.get<{ Params: { id: string } }>('/api/projecten/:id/rechten', async (req, reply) =>
    (await rechtOp(req.gebruiker, 'project', req.params.id)) ?? reply.code(404).send({ fout: 'Niet gevonden' }));

  // Verwerkingen naar de interface: een begrijpelijke melding bij een fout; de technische fout alleen voor platformbeheer.
  const toonVerwerking = <T extends { status: string; fout?: string | null }>(v: T, platform: boolean) =>
    ({ ...v, fout: platform ? v.fout ?? null : null, melding: v.status === 'mislukt' ? foutMelding(v.fout) : null });

  app.get<{ Params: { id: string } }>('/api/projecten/:id/aanlevering', async (req, reply) => {
    const o = await alsGebruiker(req.gebruiker, (c) => overzicht(c, req.params.id));
    if (!o) return reply.code(404).send({ fout: 'Woningproject niet gevonden' });
    const platform = (await ik(req.gebruiker)).platformbeheer;
    return { ...o, verwerkingen: o.verwerkingen.map((v) => toonVerwerking(v, platform)) };
  });

  // Lichte statusvraag voor de voortgangsweergave (één rij, via RLS: alleen het eigen kantoor of
  // platformbeheer). De interface vraagt dit om de paar seconden zolang een verwerking loopt.
  app.get<{ Params: { id: string; vid: string } }>('/api/projecten/:id/verwerkingen/:vid', async (req, reply) => {
    if (!UUID.test(req.params.id) || !UUID.test(req.params.vid)) return reply.code(404).send({ fout: 'Niet gevonden' });
    const v = await alsGebruiker(req.gebruiker, async (c) => (await c.query(
      `SELECT id, soort, volgnummer, status, aangevraagd_op, gestart_op, klaar_op, duur_ms, voortgang, fout,
         CASE WHEN soort = 'conceptgeneratie' AND status = 'klaar' THEN rapport END AS concept
       FROM verwerking WHERE id = $1 AND project_id = $2`, [req.params.vid, req.params.id])).rows[0]);
    if (!v) return reply.code(404).send({ fout: 'Niet gevonden' });
    reply.header('cache-control', 'no-store');
    return toonVerwerking(v, (await ik(req.gebruiker)).platformbeheer);
  });

  // Twee gelijktijdige verzoeken: de database houdt de tweede tegen (migratie 013, of de unieke
  // volgnummersleutel); dat is dezelfde situatie als 'er loopt al een verwerking'.
  const LOPEND = 'Er loopt al een verwerking voor dit project';
  const alLopend = (e: unknown) => (e as { code?: string; constraint?: string }).code === '23505'
    && ['verwerking_een_lopend', 'verwerking_project_id_volgnummer_key'].includes((e as { constraint?: string }).constraint ?? '');

  app.post<{ Params: { id: string }; Body: { soort?: string } }>('/api/projecten/:id/verwerkingen', { preHandler: productie }, async (req, reply) => {
    const soort = req.body?.soort;
    if (soort !== 'brochure-import' && soort !== 'foto-indeling') return reply.code(400).send({ fout: 'Onbekende verwerking' });
    let r: Awaited<ReturnType<typeof vraagVerwerking>>;
    try { r = await alsGebruiker(req.gebruiker, (c) => vraagVerwerking(c, req.gebruiker, req.params.id, soort)); }
    catch (e) { if (alLopend(e)) return reply.code(409).send({ fout: LOPEND }); throw e; }
    if ('fout' in r) return reply.code(r.fout === 'onbekend' ? 404 : 409).send({ fout: ({
      onbekend: 'Woningproject niet gevonden', lopend: 'Er loopt al een verwerking voor dit project',
      geen_brochure: 'Lever eerst een brochure aan', geen_fotos: 'Er zijn nog geen foto\'s om in te delen' } as Record<string, string>)[r.fout!] });
    void wekVerwerker();
    return reply.code(202).send(r.verwerking);
  });

  app.put<{ Params: { id: string; sleutel: string }; Body: { actie?: string; waarde?: unknown; label?: string; eenheid?: string | null; bevestigd?: boolean; motivering?: string } }>(
    '/api/projecten/:id/gegevens/:sleutel', { preHandler: productie }, async (req, reply) => {
      const { id, sleutel } = req.params;
      if (!UUID.test(id)) return reply.code(404).send({ fout: 'Woningproject niet gevonden' });
      if (!/^[a-z][a-z0-9_:.-]{0,80}$/.test(sleutel)) return reply.code(400).send({ fout: 'Ongeldig gegeven' });
      const r = await alsGebruiker(req.gebruiker, async (c) => {
        const p = await leesProject(c, id);
        if (!p) return { fout: 'project' as const };
        return bewerkGegeven(c, req.gebruiker, p, sleutel, { actie: String(req.body?.actie ?? ''), ...req.body }, await extractieVoor(c, id, sleutel), await conflictVoor(c, id, sleutel));
      });
      if ('fout' in r) {
        const [code, fout] = ({
          project: [404, 'Woningproject niet gevonden'], onbekend: [404, 'Dit gegeven is nog niet vastgelegd'], label: [400, 'Geef een omschrijving van het gegeven'],
          waarde: [400, ('melding' in r && r.melding) || 'Ongeldige waarde'], geen_extractie: [409, 'De brochure bevat dit gegeven niet'],
          bevestiging: [409, 'Dit gegeven is goedgekeurd of handmatig ingevoerd. Bevestig dat de brochurewaarde het mag vervangen.'],
          besluit: [409, 'Dit gegeven is tegenstrijdig in de brochure. Leg het besluit vast: bevestig de keuze en geef een korte motivering.'],
          motivering: [400, 'Geef een motivering voor het afwijzen'],
          actie: [400, 'Onbekende handeling'], geweigerd: [403, 'Geen rechten voor deze handeling'],
        } as Record<string, [number, string]>)[r.fout as string];
        return reply.code(code).send({ fout });
      }
      return r.gegeven;
    });

  app.post<{ Params: { id: string } }>('/api/projecten/:id/gegevens/bulkgoedkeuring', { preHandler: productie }, async (req, reply) => {
    if (!UUID.test(req.params.id)) return reply.code(404).send({ fout: 'Woningproject niet gevonden' });
    const r = await alsGebruiker(req.gebruiker, (c) => bulkGoedkeuren(c, req.gebruiker, req.params.id));
    return r ?? reply.code(404).send({ fout: 'Woningproject niet gevonden' });
  });

  app.post<{ Params: { id: string } }>('/api/projecten/:id/aanleveringen', { preHandler: productie }, async (req, reply) => {
    if (!UUID.test(req.params.id)) return reply.code(404).send({ fout: 'Woningproject niet gevonden' });
    const r = await alsGebruiker(req.gebruiker, (c) => slaOp(c, req.gebruiker, req.params.id));
    if ('fout' in r) return reply.code(r.fout === 'onbekend' ? 404 : 409).send({ fout: r.fout === 'onbekend' ? 'Woningproject niet gevonden' : 'Wacht tot de verwerking klaar is' });
    return reply.code(201).send(r.aanlevering);
  });

  // ── Broncontrole, kwaliteitscontrole en vrijgave (stap 5) ──────────────
  // ── Keuzes van de makelaar (stap 3A.2): domeinwens, homepagefoto (= openingsbeeld), zon/schaduw ──
  app.get<{ Params: { id: string } }>('/api/projecten/:id/keuzes', async (req, reply) => {
    if (!UUID.test(req.params.id)) return reply.code(404).send({ fout: 'Woningproject niet gevonden' });
    const k = await alsGebruiker(req.gebruiker, (c) => leesKeuzes(c, req.params.id));
    return k ?? reply.code(404).send({ fout: 'Woningproject niet gevonden' });
  });

  app.post<{ Params: { id: string }; Body: { domein?: string; controleer?: boolean } }>('/api/projecten/:id/keuzes/domein', { preHandler: productie }, async (req, reply) => {
    if (!UUID.test(req.params.id)) return reply.code(404).send({ fout: 'Woningproject niet gevonden' });
    const domein = String(req.body?.domein ?? '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/.*$/, '');
    if (!geldigNlDomein(domein)) return reply.code(400).send({ fout: 'Vul een geldige .nl-domeinnaam in, bijvoorbeeld denekamperstraat23b.nl' });
    // De controle gebeurt altijd hier op de server; een uitslag van de interface wordt nooit overgenomen.
    const uitkomst = req.body?.controleer ? await controleerDomein(domein) : null;
    await alsGebruiker(req.gebruiker, (c) => legDomeinwens(c, req.gebruiker, req.params.id, domein, uitkomst));
    return { domein, uitkomst, gereserveerd: false };
  });

  app.put<{ Params: { id: string }; Body: { gewenst?: boolean; bestand_id?: string | null } }>('/api/projecten/:id/keuzes/zonschaduw', { preHandler: productie }, async (req, reply) => {
    if (!UUID.test(req.params.id)) return reply.code(404).send({ fout: 'Woningproject niet gevonden' });
    if (typeof req.body?.gewenst !== 'boolean') return reply.code(400).send({ fout: 'Kies ja of nee' });
    const bestand = req.body.bestand_id && UUID.test(req.body.bestand_id) ? req.body.bestand_id : null;
    const r = await alsGebruiker(req.gebruiker, (c) => legZonschaduw(c, req.gebruiker, req.params.id, req.body.gewenst!, bestand));
    if ('fout' in r) return reply.code(r.fout === 'onbekend' ? 404 : 400).send({ fout: r.fout === 'onbekend' ? 'Woningproject niet gevonden' : 'Kies een foto van deze woning' });
    return r;
  });

  app.get<{ Params: { id: string } }>('/api/projecten/:id/beoordeling', async (req, reply) => {
    if (!UUID.test(req.params.id)) return reply.code(404).send({ fout: 'Woningproject niet gevonden' });
    const b = await alsGebruiker(req.gebruiker, (c) => beoordeling(c, req.params.id));
    return b ?? reply.code(404).send({ fout: 'Woningproject niet gevonden' });
  });

  app.post<{ Params: { id: string } }>('/api/projecten/:id/kwaliteitscontrole', { preHandler: productie }, async (req, reply) => {
    if (!UUID.test(req.params.id)) return reply.code(404).send({ fout: 'Woningproject niet gevonden' });
    const r = await alsGebruiker(req.gebruiker, (c) => kwaliteitscontrole(c, req.gebruiker, req.params.id));
    if ('fout' in r) return reply.code(r.fout === 'onbekend' ? 404 : 409).send({ fout: r.fout === 'onbekend' ? 'Woningproject niet gevonden' : 'Importeer eerst de brochure' });
    return reply.code(201).send(r.controle);
  });

  app.put<{ Params: { id: string; onderwerp: string }; Body: Record<string, unknown> }>('/api/projecten/:id/beslissingen/:onderwerp', { preHandler: productie }, async (req, reply) => {
    if (req.params.onderwerp === 'websiteadres' && req.body?.domein !== undefined && !(await rechtOp(req.gebruiker, 'project', req.params.id))?.kantoorbeheer)
      return reply.code(403).send({ fout: 'Het definitieve websiteadres legt de kantoorbeheerder vast; kies voor nu het tijdelijke conceptadres' });
    if (!UUID.test(req.params.id)) return reply.code(404).send({ fout: 'Woningproject niet gevonden' });
    const r = await alsGebruiker(req.gebruiker, (c) => beslis(c, req.gebruiker, req.params.id, req.params.onderwerp, req.body ?? {}));
    if ('fout' in r) {
      const x = r as { fout: string; melding?: string; open?: { titel: string; actie: string }[] };
      const [code, fout] = ({
        onbekend: [404, 'Woningproject niet gevonden'], motivering: [400, 'Geef een korte motivering of toelichting'],
        waarde: [400, x.melding ?? 'Ongeldige waarde'], onderwerp: [400, 'Onbekende beslissing'],
        niet_klaar: [409, `Nog niet alle verplichte controles zijn afgerond: ${(x.open ?? []).map((o) => o.titel).join('; ')}`],
      } as Record<string, [number, string]>)[x.fout];
      return reply.code(code).send({ fout, ...(x.open ? { open: x.open } : {}) });
    }
    return r.beoordeling;
  });

  // Snelle beoordeling: bron overnemen als uitgangspunt, verplichte keuzes, kwaliteitscontrole en vrijgave in één handeling.
  app.post<{ Params: { id: string }; Body: Record<string, unknown> }>('/api/projecten/:id/snelle-beoordeling', { preHandler: productie }, async (req, reply) => {
    if (req.body?.domein && !(await rechtOp(req.gebruiker, 'project', req.params.id))?.kantoorbeheer)
      return reply.code(403).send({ fout: 'Het definitieve websiteadres legt de kantoorbeheerder vast; kies voor nu het tijdelijke conceptadres' });
    if (!UUID.test(req.params.id)) return reply.code(404).send({ fout: 'Woningproject niet gevonden' });
    const r = await alsGebruiker(req.gebruiker, (c) => snelleBeoordeling(c, req.gebruiker, req.params.id, req.body ?? {}));
    if ('fout' in r) return reply.code(r.fout === 'onbekend' ? 404 : 400).send({ fout: r.fout === 'onbekend' ? 'Woningproject niet gevonden' : r.melding });
    return r;
  });

  // Interactiemoment voor de actieve gebruikerstijd (gedempt; geen inhoud, alleen tijdstip en scherm).
  app.post<{ Params: { id: string }; Body: { scherm?: string } }>('/api/projecten/:id/activiteit', async (req, reply) => {
    if (!UUID.test(req.params.id)) return reply.code(404).send({ fout: 'Woningproject niet gevonden' });
    const r = await alsGebruiker(req.gebruiker, (c) => registreerActiviteit(c, req.gebruiker, req.params.id, String(req.body?.scherm ?? '')));
    if ('fout' in r) return reply.code(r.fout === 'onbekend' ? 404 : 400).send({ fout: r.fout === 'onbekend' ? 'Woningproject niet gevonden' : 'Onbekend scherm' });
    return reply.code(204).send();
  });

  // ── Conceptgeneratie en preview (stap 6) ───────────────────────────────
  app.get<{ Params: { id: string } }>('/api/projecten/:id/concepten', async (req, reply) => {
    if (!UUID.test(req.params.id)) return reply.code(404).send({ fout: 'Woningproject niet gevonden' });
    const r = await alsGebruiker(req.gebruiker, async (c) => {
      const p = await leesProject(c, req.params.id);
      if (!p) return null;
      const m = await magGenereren(c, req.params.id);
      const v = (await c.query(`SELECT id, soort, status, volgnummer, aangevraagd_op, gestart_op, klaar_op, duur_ms, fout, voortgang FROM verwerking
        WHERE project_id = $1 AND soort = 'conceptgeneratie' ORDER BY volgnummer DESC LIMIT 1`, [req.params.id])).rows[0] ?? null;
      return { project: p, concepten: await lijstConcepten(c, req.params.id), mag_genereren: { ok: m.ok, reden: m.reden }, generatie: v };
    });
    if (!r) return reply.code(404).send({ fout: 'Woningproject niet gevonden' });
    // Zelfde regel als bij de aanlevering: begrijpelijke melding, technische fout alleen voor platformbeheer.
    return { ...r, generatie: r.generatie && toonVerwerking(r.generatie, (await ik(req.gebruiker)).platformbeheer) };
  });

  app.post<{ Params: { id: string } }>('/api/projecten/:id/concepten', { preHandler: productie }, async (req, reply) => {
    if (!UUID.test(req.params.id)) return reply.code(404).send({ fout: 'Woningproject niet gevonden' });
    let r: Awaited<ReturnType<typeof vraagConcept>>;
    try { r = await alsGebruiker(req.gebruiker, (c) => vraagConcept(c, req.gebruiker, req.params.id)); }
    catch (e) { if (alLopend(e)) return reply.code(409).send({ fout: LOPEND }); throw e; }
    if ('fout' in r) return reply.code(409).send({ fout: r.reden });
    void wekVerwerker();
    return reply.code(202).send(r.verwerking);
  });

  app.get<{ Params: { id: string } }>('/api/concepten/:id', async (req, reply) => {
    if (!UUID.test(req.params.id)) return reply.code(404).send({ fout: 'Concept niet gevonden' });
    const k = await alsGebruiker(req.gebruiker, (c) => leesConcept(c, req.params.id));
    return k ?? reply.code(404).send({ fout: 'Concept niet gevonden' });
  });

  app.put<{ Params: { id: string }; Body: { besluit?: string; motivering?: string; verbeterpunten?: unknown } }>('/api/concepten/:id/beoordeling', { preHandler: vereist('kantoorbeheer', 'concept') }, async (req, reply) => {
    if (!UUID.test(req.params.id)) return reply.code(404).send({ fout: 'Concept niet gevonden' });
    const r = await alsGebruiker(req.gebruiker, (c) => beoordeelConcept(c, req.gebruiker, req.params.id, req.body ?? {}));
    if ('fout' in r && r.fout === 'open')
      return reply.code(409).send({ fout: 'Deze conceptversie kan nog niet worden geaccepteerd: er staan nog verbeterpunten open of in behandeling', open: r.open });
    if ('fout' in r) return reply.code(r.fout === 'onbekend' ? 404 : 400).send({ fout: ({ onbekend: 'Concept niet gevonden', punten: 'Leg minstens één verbeterpunt vast', teveel: 'Maximaal 20 verbeterpunten per keer', besluit: 'Kies accepteren of verbeterpunten' } as Record<string, string>)[r.fout as string] });
    return r.concept;
  });

  // ── Verbeterpunten (migratie 015): indienen door iedereen in het kantoor, behandelen door platformbeheer ──
  app.get<{ Params: { id: string } }>('/api/projecten/:id/verbeterpunten', async (req, reply) => {
    if (!UUID.test(req.params.id)) return reply.code(404).send({ fout: 'Woningproject niet gevonden' });
    const r = await alsGebruiker(req.gebruiker, async (c) => (await leesProject(c, req.params.id)) ? puntenVanProject(c, req.params.id) : null);
    return r ?? reply.code(404).send({ fout: 'Woningproject niet gevonden' });
  });

  app.post<{ Params: { id: string }; Body: { punten?: unknown } }>('/api/concepten/:id/verbeterpunten', { preHandler: vereist('produceren', 'concept') }, async (req, reply) => {
    if (!UUID.test(req.params.id)) return reply.code(404).send({ fout: 'Concept niet gevonden' });
    const r = await alsGebruiker(req.gebruiker, (c) => dienIn(c, req.gebruiker, req.params.id, req.body?.punten));
    if ('fout' in r) return reply.code(r.fout === 'onbekend' ? 404 : 400).send({ fout: ({ onbekend: 'Concept niet gevonden', punten: 'Vul minstens één verbeterpunt in (minimaal 3 tekens)', teveel: 'Maximaal 20 verbeterpunten per keer' } as Record<string, string>)[r.fout as string] });
    return reply.code(201).send(r);
  });

  app.get<{ Querystring: { status?: string } }>('/api/verbeterpunten', { preHandler: alleenPlatform }, async (req) => alsGebruiker(req.gebruiker, (c) => puntenOpen(c, req.query.status === 'alle')));

  app.patch<{ Params: { id: string }; Body: { status?: string; reactie?: string; verwerkt_in_versie?: number } }>('/api/verbeterpunten/:id', { preHandler: alleenPlatform }, async (req, reply) => {
    if (!UUID.test(req.params.id)) return reply.code(404).send({ fout: 'Verbeterpunt niet gevonden' });
    const r = await alsGebruiker(req.gebruiker, (c) => behandel(c, req.gebruiker, req.params.id, req.body ?? {}));
    if ('fout' in r) return reply.code(r.fout === 'onbekend' ? 404 : r.fout === 'definitief' ? 409 : 400).send({ fout: ({
      onbekend: 'Verbeterpunt niet gevonden', definitief: 'Dit verbeterpunt is al afgehandeld', status: 'Onbekende status', leeg: 'Geef een status of een reactie',
      toelichting: 'Licht toe wat er is aangepast (minimaal 3 tekens)', versie: 'Kies de latere conceptversie waarin het punt is verwerkt',
      motivering: 'Geef een motivering voor het annuleren (minimaal 3 tekens)' } as Record<string, string>)[r.fout as string] });
    return r.punt;
  });

  // Lokale preview: de gegenereerde site, in een afgeschermde omgeving (sandbox, geen cookies, geen referrer, niet indexeren).
  app.get<{ Params: { token: string; '*': string } }>('/api/voorbeeld/:token/*', async (req, reply) => {
    const tok = req.params.token;
    if (!/^[A-Za-z0-9_-]{40,64}$/.test(tok)) return reply.code(404).send({ fout: 'Niet gevonden' });
    let rij: { map: string; project_id: string; aangemaakt_op: Date } | undefined;
    const KOLOMMEN = 'SELECT map, project_id, aangemaakt_op FROM concept WHERE voorbeeld_token = $1';
    if (!config.voorbeeldAfgeschermd || geldigVoorbeeldCookie(req, tok)) {
      rij = (await pool.query(KOLOMMEN, [tok])).rows[0];
    } else {
      // Afgeschermd: alleen een aangemelde gebruiker die het concept mag zien (RLS: eigen kantoor of platform).
      const a = await aanmelding(req);
      if (a && 'gebruiker' in a) rij = await alsGebruiker(a.gebruiker, async (c) => (await c.query(KOLOMMEN, [tok])).rows[0]);
      // De preview draait in een sandbox (anonieme herkomst): de browser stuurt daar het gewone inlogcookie niet
      // mee. Daarom krijgt de aangemelde gebruiker een kortlevend, ondertekend cookie voor alleen dit concept.
      if (rij) reply.header('set-cookie', voorbeeldCookie(tok));
    }
    const b = rij && conceptBestand(rij.map, req.params['*']);
    if (!b) return reply.code(404).send({ fout: 'Niet gevonden' });
    reply.header('content-security-policy', "sandbox allow-scripts; frame-ancestors 'self'").header('referrer-policy', 'no-referrer')
      .header('x-robots-tag', 'noindex, nofollow').header('x-content-type-options', 'nosniff').header('cache-control', 'private, max-age=300');
    // De sandbox geeft de preview een anonieme herkomst; lettertypes worden altijd met CORS opgehaald.
    if (b.type === 'font/woff2') reply.header('access-control-allow-origin', '*');
    // Alleen in deze afgeschermde preview: interne plaatshouder voor een aangevraagde zon- en schaduwvisualisatie.
    // Het bestand op schijf (de gegenereerde site) blijft ongewijzigd.
    if (b.type.startsWith('text/html') && /(^|\/)index\.html$|^$/.test(req.params['*'])) {
      const aanvraag = await aanvraagBijConcept(pool, rij!.project_id, rij!.aangemaakt_op);
      if (aanvraag?.gewenst) return reply.type(b.type).send(metInternePlaatshouder(readFileSync(b.pad, 'utf8'), aanvraag));
    }
    return reply.type(b.type).send(createReadStream(b.pad));
  });

  // ── Makelaarskantoor van een project: controle tegen de brochure en overzetten (alleen platformbeheer) ──
  app.get<{ Params: { id: string } }>('/api/projecten/:id/kantoor', async (req, reply) => {
    if (!UUID.test(req.params.id)) return reply.code(404).send({ fout: 'Woningproject niet gevonden' });
    const r = await alsGebruiker(req.gebruiker, async (c) => {
      const controle = await kantoorControle(c, req.params.id);
      if (!controle) return null;
      const platform = (await c.query('SELECT app.is_platformbeheer() AS b')).rows[0].b as boolean;
      const vormgeving = (await c.query('SELECT vormgeving FROM project WHERE id = $1', [req.params.id])).rows[0]?.vormgeving ?? null;
      return { controle, vormgeving, kandidaten: platform ? await kandidaatKantoren(c, req.params.id) : [] };
    });
    return r ?? reply.code(404).send({ fout: 'Woningproject niet gevonden' });
  });
  app.put<{ Params: { id: string }; Body: Record<string, unknown> }>('/api/projecten/:id/kantoor', { preHandler: alleenPlatform }, async (req, reply) => {
    if (!UUID.test(req.params.id)) return reply.code(404).send({ fout: 'Woningproject niet gevonden' });
    const r = await alsGebruiker(req.gebruiker, (c) => zetOver(c, req.gebruiker, req.params.id, req.body ?? {}));
    return 'fout' in r ? fout(reply, r as { fout: string; status?: number }) : r;
  });

  app.put<{ Params: { id: string }; Body: Record<string, unknown> }>('/api/projecten/:id/vormgeving', { preHandler: alleenPlatform }, async (req, reply) => {
    if (!UUID.test(req.params.id)) return reply.code(404).send({ fout: 'Woningproject niet gevonden' });
    const r = await alsGebruiker(req.gebruiker, (c) => zetVormgeving(c, req.gebruiker, req.params.id, req.body ?? {}));
    return 'fout' in r ? fout(reply, r as { fout: string; status?: number }) : r;
  });

  // ── Publicatie (alleen platformbeheer wijzigt; het eigen kantoor kan meekijken) ──────────────
  app.get<{ Params: { id: string } }>('/api/projecten/:id/publicatie', async (req, reply) => {
    if (!UUID.test(req.params.id)) return reply.code(404).send({ fout: 'Woningproject niet gevonden' });
    return (await alsGebruiker(req.gebruiker, (c) => overzichtPublicatie(c, req.params.id))) ?? reply.code(404).send({ fout: 'Woningproject niet gevonden' });
  });
  app.post<{ Params: { id: string }; Body: Record<string, unknown> }>('/api/projecten/:id/publicaties', { preHandler: alleenPlatform }, async (req, reply) => {
    if (!UUID.test(req.params.id)) return reply.code(404).send({ fout: 'Woningproject niet gevonden' });
    let r: Awaited<ReturnType<typeof vraagPublicatieversie>>;
    try { r = await alsGebruiker(req.gebruiker, (c) => vraagPublicatieversie(c, req.gebruiker, req.params.id, req.body ?? {})); }
    catch (e) { if (alLopend(e)) return reply.code(409).send({ fout: LOPEND }); throw e; }
    if ('fout' in r) return fout(reply, r as { fout: string; status?: number });
    void wekVerwerker();
    return reply.code(202).send(r.verwerking);
  });
  app.put<{ Params: { id: string }; Body: Record<string, unknown> }>('/api/projecten/:id/website/actief', { preHandler: alleenPlatform }, async (req, reply) => {
    if (!UUID.test(req.params.id)) return reply.code(404).send({ fout: 'Woningproject niet gevonden' });
    const r = await alsGebruiker(req.gebruiker, (c) => activeer(c, req.gebruiker, req.params.id, req.body ?? {}));
    return 'fout' in r ? fout(reply, r as { fout: string; status?: number }) : r;
  });
  app.put<{ Params: { id: string }; Body: Record<string, unknown> }>('/api/projecten/:id/website/openbaar', { preHandler: alleenPlatform }, async (req, reply) => {
    if (!UUID.test(req.params.id)) return reply.code(404).send({ fout: 'Woningproject niet gevonden' });
    const r = await alsGebruiker(req.gebruiker, (c) => zetOpenbaar(c, req.gebruiker, req.params.id, req.body ?? {}));
    return 'fout' in r ? fout(reply, r as { fout: string; status?: number }) : r;
  });
  // Eindcontrole van een publicatieversie: precies de bestanden die de webserver zal tonen, afgeschermd zoals de preview.
  app.get<{ Params: { token: string; '*': string } }>('/api/publicatie/:token/*', async (req, reply) => {
    const tok = req.params.token;
    if (!/^[A-Za-z0-9_-]{40,64}$/.test(tok)) return reply.code(404).send({ fout: 'Niet gevonden' });
    const KOLOMMEN = 'SELECT map FROM publicatie WHERE controle_token = $1';
    let rij: { map: string } | undefined;
    if (!config.voorbeeldAfgeschermd || geldigVoorbeeldCookie(req, tok, 'publicatie')) rij = (await pool.query(KOLOMMEN, [tok])).rows[0];
    else {
      const a = await aanmelding(req);
      if (a && 'gebruiker' in a) rij = await alsGebruiker(a.gebruiker, async (c) => (await c.query(KOLOMMEN, [tok])).rows[0]);
      if (rij) reply.header('set-cookie', voorbeeldCookie(tok, 'publicatie'));
    }
    const b = rij && publicatieBestand(rij.map, req.params['*']);
    if (!b) return reply.code(404).send({ fout: 'Niet gevonden' });
    reply.header('content-security-policy', "sandbox allow-scripts; frame-ancestors 'self'").header('referrer-policy', 'no-referrer')
      .header('x-robots-tag', 'noindex, nofollow').header('x-content-type-options', 'nosniff').header('cache-control', 'private, max-age=300');
    if (b.type === 'font/woff2') reply.header('access-control-allow-origin', '*');
    return reply.type(b.type).send(createReadStream(b.pad));
  });

  // ── Kantoorhuisstijl ────────────────────────────────────────────────────
  app.get<{ Params: { id: string } }>('/api/kantoren/:id/huisstijl', async (req, reply) => {
    if (!UUID.test(req.params.id)) return reply.code(404).send({ fout: 'Kantoor niet gevonden' });
    const h = await alsGebruiker(req.gebruiker, (c) => leesHuisstijl(c, req.params.id));
    return h ?? reply.code(404).send({ fout: 'Kantoor niet gevonden' });
  });

  const huisstijlAntwoord = (reply: FastifyReply, r: { fout?: string; melding?: string; huisstijl?: unknown }) => r.fout
    ? reply.code(r.fout === 'onbekend' ? 404 : r.fout === 'geweigerd' ? 403 : r.fout === 'grootte' ? 413 : r.fout === 'geen_voorstel' ? 409 : 415)
      .send({ fout: r.melding ?? (r.fout === 'geen_voorstel' ? 'Er is geen voorstel uit een logo' : 'Geen rechten voor deze handeling') })
    : r.huisstijl;

  app.post<{ Params: { id: string } }>('/api/kantoren/:id/logo', LOGO, async (req, reply) => {
    if (!UUID.test(req.params.id)) return reply.code(404).send({ fout: 'Kantoor niet gevonden' });
    if (!isBuffer(req.body)) return reply.code(415).send({ fout: 'Stuur het logo als ruwe inhoud' });
    const body = req.body;
    return huisstijlAntwoord(reply, await alsGebruiker(req.gebruiker, (c) => uploadLogo(c, req.gebruiker, req.params.id, bestandsnaam(req), body)));
  });

  app.post<{ Params: { id: string }; Body: { bestand_id?: string } }>('/api/kantoren/:id/logo/brochure', { preHandler: kantoorbeheer }, async (req, reply) => {
    if (!UUID.test(req.params.id) || !UUID.test(String(req.body?.bestand_id))) return reply.code(404).send({ fout: 'Niet gevonden' });
    return huisstijlAntwoord(reply, await alsGebruiker(req.gebruiker, (c) => logoUitBrochure(c, req.gebruiker, req.params.id, String(req.body.bestand_id))));
  });

  app.post<{ Params: { id: string } }>('/api/kantoren/:id/huisstijl/voorstel', { preHandler: kantoorbeheer }, async (req, reply) => {
    if (!UUID.test(req.params.id)) return reply.code(404).send({ fout: 'Kantoor niet gevonden' });
    return huisstijlAntwoord(reply, await alsGebruiker(req.gebruiker, (c) => bevestigVoorstel(c, req.gebruiker, req.params.id)));
  });

  // Gezondheidscontrole voor de container en de beschikbaarheidsmeting: zonder sessie, zonder details.
  app.get('/api/gezond', async (_req, reply) => {
    try { await pool.query('SELECT 1'); return { ok: true }; } catch { return reply.code(503).send({ ok: false }); }
  });

  // ── Systeembeheer (technische status; alleen platformbeheer) ────────────
  app.get('/api/status', { preHandler: alleenPlatform }, async () => {
    const [database, generator] = await Promise.all([databaseStatus(), generatorStatus()]);
    return {
      studio: { versie: STUDIO_VERSIE, node: process.versions.node, omgeving: config.omgeving, rol: config.rol, adres: `${config.host}:${config.apiPoort}` },
      database,
      generator,
      tijd: new Date().toISOString(),
    };
  });

  app.addHook('onClose', async () => { await pool.end(); });
  return app;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  await migreer();
  // Alleen het proces dat de wachtrij verwerkt, mag onderbroken verwerkingen afsluiten (online: de verwerker).
  if (config.rol === 'alles') await herstelVerwerkingen();
  const app = bouwApp();
  await app.listen({ host: config.host, port: config.apiPoort });
  console.log(`studio-API op http://${config.host}:${config.apiPoort} (${config.rol})`);
  void wekVerwerker();
}
