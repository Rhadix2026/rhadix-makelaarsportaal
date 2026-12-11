// Vergelijking van een gebouwde publicatieversie met de goedgekeurde preview (het concept).
//
// De publicatieversie wordt uit precies dezelfde invoer gebouwd; alleen wat bij publicatie hoort mag verschillen:
// het websiteadres (canonical, og:url, og:image, sitemap), de indexering (robots-meta, robots.txt) en de
// omschrijving voor zoekmachines (description, og:description). Al het andere (teksten, hoofdstukken, navigatie,
// foto's en hun volgorde, opmaak, scripts, lettertypes en beeldbestanden) moet bit-voor-bit gelijk zijn.
// Geen afhankelijkheden van de database: ook bruikbaar in het kindproces en in tests.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

/** Bestanden die per definitie van het websiteadres of de indexering afhangen. */
const ADRESAFHANKELIJK = new Set(['robots.txt', 'sitemap.xml']);

export function alleBestanden(map: string): string[] {
  const uit: string[] = [];
  const loop = (d: string) => {
    for (const f of readdirSync(d)) {
      const p = join(d, f);
      if (statSync(p).isDirectory()) loop(p); else uit.push(relative(map, p).split(sep).join('/'));
    }
  };
  if (existsSync(map)) loop(map);
  return uit.sort();
}

const hash = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');

/** Vingerafdruk van een volledige site: alle paden met de sha256 van hun inhoud. */
export function siteVingerafdruk(map: string) {
  return hash(alleBestanden(map).map((f) => `${f} ${hash(readFileSync(join(map, f)))}`).join('\n'));
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** HTML zonder de onderdelen die bij publicatie horen; het websiteadres als neutrale plaatshouder. */
export function normaliseerHtml(html: string, adres: string) {
  return html
    .replace(new RegExp(escape(adres.replace(/\/+$/, '')), 'g'), 'https://§')
    .replace(/<meta name="robots"[^>]*>/g, '')
    .replace(/<meta name="description"[^>]*>/g, '')
    .replace(/<meta property="og:description"[^>]*>/g, '');
}

export type Vergelijking = {
  gelijk: boolean; bestanden: number; html: number; beelden: number;
  verwacht: string[]; verschillen: { pad: string; soort: 'ontbreekt' | 'extra' | 'inhoud'; fragment?: string }[];
};

/**
 * Vergelijkt de gebouwde publicatieversie (pub) met de goedgekeurde preview (concept).
 * conceptAdres / pubAdres: de canonical van beide (https://…/).
 */
export function vergelijkSites(concept: string, pub: string, conceptAdres: string, pubAdres: string): Vergelijking {
  const a = alleBestanden(concept), b = alleBestanden(pub);
  const sa = new Set(a), sb = new Set(b);
  const verschillen: Vergelijking['verschillen'] = [];
  const verwacht: string[] = [];
  for (const f of a) if (!sb.has(f) && !ADRESAFHANKELIJK.has(f)) verschillen.push({ pad: f, soort: 'ontbreekt' });
  for (const f of b) if (!sa.has(f) && !ADRESAFHANKELIJK.has(f)) verschillen.push({ pad: f, soort: 'extra' });
  let html = 0, beelden = 0;
  for (const f of a.filter((x) => sb.has(x))) {
    if (ADRESAFHANKELIJK.has(f)) { verwacht.push(f); continue; }
    const x = readFileSync(join(concept, f)), y = readFileSync(join(pub, f));
    if (f.endsWith('.html')) {
      html++;
      const nx = normaliseerHtml(x.toString('utf8'), conceptAdres), ny = normaliseerHtml(y.toString('utf8'), pubAdres);
      if (nx !== ny) {
        let i = 0; while (i < nx.length && nx[i] === ny[i]) i++;
        verschillen.push({ pad: f, soort: 'inhoud', fragment: `preview: …${nx.slice(Math.max(0, i - 60), i + 80)}… | publicatie: …${ny.slice(Math.max(0, i - 60), i + 80)}…` });
      } else if (x.toString('utf8') !== y.toString('utf8')) verwacht.push(`${f} (websiteadres, indexering, omschrijving)`);
    } else {
      if (/\.(jpe?g|webp|png|avif|svg)$/i.test(f)) beelden++;
      if (!x.equals(y)) verschillen.push({ pad: f, soort: 'inhoud' });
    }
  }
  return { gelijk: verschillen.length === 0, bestanden: b.length, html, beelden, verwacht, verschillen: verschillen.slice(0, 50) };
}

/**
 * Omschrijving voor zoekmachines uit de eerste alinea van de brochuretekst: hele zinnen, letterlijk, tot ±160
 * tekens. Is de eerste zin al langer, dan afgekapt op een woordgrens met '…'. Geen nieuwe tekst.
 */
export function omschrijvingUitTekst(tekst: string, max = 160) {
  const schoon = tekst.replace(/\*\*|__|[*_`#>]/g, '').replace(/\s+/g, ' ').trim();
  if (!schoon) return null;
  const zinnen = schoon.match(/[^.!?]+[.!?]+(\s|$)|[^.!?]+$/g) ?? [schoon];
  let uit = '';
  for (const z of zinnen) { const n = (uit + z).trim(); if (n.length > max) break; uit = n + ' '; }
  uit = uit.trim();
  if (uit) return uit;
  const kort = schoon.slice(0, max - 1);
  return `${kort.slice(0, Math.max(kort.lastIndexOf(' '), 40)).replace(/[,;:\s]+$/, '')}…`;
}
