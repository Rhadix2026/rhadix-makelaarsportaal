import { StrictMode, useCallback, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './tokens.css';
import { api, type Ik } from './api.ts';
import { Navigatie, Pagina } from './onderdelen/basis.tsx';
import { Inloggen } from './Inloggen.tsx';
import { KantoorDetail, KantoorFormulier, KantorenLijst } from './Kantoren.tsx';
import { StatusPagina } from './Status.tsx';
import { Dashboard, ProjectDetail, ProjectFormulier } from './Projecten.tsx';
import { AanleverScherm } from './Aanlevering.tsx';
import { BeoordelingScherm } from './Beoordeling.tsx';
import { ConceptScherm } from './Concepten.tsx';
import { RedactieScherm } from './Redactie.tsx';
import { PublicatieScherm } from './Publicatie.tsx';
import { eenvoudigeAanlevering, magGebruikersInzien, magProjectenAanmaken } from './onderdelen/rechten.ts';
import { GebruikersScherm } from './Gebruikers.tsx';
import { ConceptBekijken } from './ConceptBekijken.tsx';
import { VerbeterpuntenOverzicht } from './VerbeterpuntenOverzicht.tsx';
import { MijnVerbeterpunten } from './MijnVerbeterpunten.tsx';
import { AandachtMelding } from './onderdelen/Aandacht.tsx';
import { AangeleverdScherm, AanleverFormulier } from './Aanleveren.tsx';
import { merkUitUrl, zetThema } from './themas.ts';

function useHash() {
  const [hash, setHash] = useState(location.hash || '#/projecten');
  useEffect(() => {
    const f = () => setHash(location.hash || '#/projecten');
    addEventListener('hashchange', f);
    return () => removeEventListener('hashchange', f);
  }, []);
  return hash;
}

function Scherm({ hash, ik }: { hash: string; ik: Ik }) {
  let m;
  // Gebruikers en rollen (alleen lezen): platformbeheer en kantoorbeheerder; anders een melding.
  if (hash === '#/gebruikers') return magGebruikersInzien(ik) ? <GebruikersScherm /> : <p className="melding melding-fout">Alleen voor de kantoorbeheerder of platformbeheer.</p>;
  if (hash === '#/verbeterpunten') return ik.platformbeheer ? <VerbeterpuntenOverzicht /> : ik.kantoren.length ? <MijnVerbeterpunten /> : <p className="melding melding-fout">Geen verbeterpunten voor deze gebruiker.</p>;
  // Concept bekijken met verbeterpunten: voor iedereen; de makelaar komt hier ook via de oude conceptlink.
  if ((m = hash.match(/^#\/projecten\/([0-9a-f-]{36})\/bekijken(?:\/v(\d+))?(?:\?punt=([0-9a-f-]{36}))?$/))) return <ConceptBekijken key={hash} id={m[1]} ik={ik} versie={m[2] ? Number(m[2]) : undefined} punt={m[3]} />;
  // Vereenvoudigde aanlevering (stap 3A.1): eenvoudig formulier, geen kantorenbeheer in de interface.
  if (eenvoudigeAanlevering(ik)) {
    if (hash === '#/aanleveren' || hash === '#/projecten/nieuw') return <AanleverFormulier ik={ik} />;
    if (hash.startsWith('#/kantoren')) return <Dashboard ik={ik} />;
    if ((m = hash.match(/^#\/projecten\/([0-9a-f-]{36})\/concept(?:\/v(\d+))?$/))) return <ConceptBekijken key={hash} id={m[1]} ik={ik} versie={m[2] ? Number(m[2]) : undefined} />;
    // Projecten openen op de woningpagina met de keuzes, niet in de technische beheerschermen.
    if ((m = hash.match(/^#\/projecten\/([0-9a-f-]{36})(?:\/(?:aanlevering|beoordeling|bewerken))?$/))) return <AangeleverdScherm id={m[1]} />;
  }
  if ((m = hash.match(/^#\/projecten\/([0-9a-f-]{36})\/aangeleverd$/))) return <AangeleverdScherm id={m[1]} />;
  if (hash === '#/aanleveren') return magProjectenAanmaken(ik) ? <ProjectFormulier /> : <Dashboard ik={ik} />;
  if (hash === '#/systeem') return ik.platformbeheer ? <StatusPagina /> : <p className="melding melding-fout">Alleen voor platformbeheer.</p>;
  if (hash === '#/kantoren/nieuw') return ik.platformbeheer ? <KantoorFormulier platform /> : <p className="melding melding-fout">Alleen voor platformbeheer.</p>;
  if ((m = hash.match(/^#\/kantoren\/([0-9a-f-]{36})\/bewerken$/))) return <KantoorFormulier id={m[1]} platform={ik.platformbeheer} />;
  if ((m = hash.match(/^#\/kantoren\/([0-9a-f-]{36})$/))) return <KantoorDetail id={m[1]} ik={ik} />;
  if (hash.startsWith('#/kantoren')) return <KantorenLijst ik={ik} />;
  if (hash === '#/projecten/nieuw') return magProjectenAanmaken(ik) ? <ProjectFormulier /> : <p className="melding melding-fout">U heeft nog geen kantoor om een woningproject voor aan te maken.</p>;
  if ((m = hash.match(/^#\/projecten\/([0-9a-f-]{36})\/bewerken$/))) return <ProjectFormulier id={m[1]} />;
  if ((m = hash.match(/^#\/projecten\/([0-9a-f-]{36})\/aanlevering$/))) return <AanleverScherm id={m[1]} ik={ik} />;
  if ((m = hash.match(/^#\/projecten\/([0-9a-f-]{36})\/concept(?:\/v(\d+))?$/))) return <ConceptScherm key={hash} id={m[1]} ik={ik} versie={m[2] ? Number(m[2]) : undefined} />;
  if ((m = hash.match(/^#\/projecten\/([0-9a-f-]{36})\/beoordeling$/))) return <BeoordelingScherm id={m[1]} ik={ik} />;
  if ((m = hash.match(/^#\/projecten\/([0-9a-f-]{36})\/redactie$/))) return <RedactieScherm id={m[1]} ik={ik} />;
  if ((m = hash.match(/^#\/projecten\/([0-9a-f-]{36})\/publicatie$/))) return <PublicatieScherm id={m[1]} ik={ik} />;
  if ((m = hash.match(/^#\/projecten\/([0-9a-f-]{36})$/))) return <ProjectDetail id={m[1]} ik={ik} />;
  return <Dashboard ik={ik} />;
}

/** Omgevingsband: test en lokaal zijn altijd herkenbaar; productie toont geen band. */
const OMGEVINGSNAAM: Record<string, string> = { test: 'Testomgeving', lokaal: 'Lokale ontwikkelomgeving' };
function OmgevingsBand({ omgeving }: { omgeving: string | null }) {
  useEffect(() => {
    const naam = omgeving && omgeving !== 'productie' ? OMGEVINGSNAAM[omgeving] ?? omgeving : null;
    const basis = document.title.replace(/^\[[^\]]*\] /, '');
    document.title = naam ? `[${naam}] ${basis}` : basis;
  }, [omgeving]);
  if (!omgeving || omgeving === 'productie') return null;
  return <div className="omgevingsband" role="note">{OMGEVINGSNAAM[omgeving] ?? omgeving}: geen live websites en geen echte publicaties</div>;
}

function App() {
  const [ik, setIk] = useState<Ik | null | undefined>(undefined);
  const [omgeving, setOmgeving] = useState<string | null>(null);
  useEffect(() => { api<{ omgeving?: string }>('/api/inlogopties').then((o) => setOmgeving(o.omgeving ?? null), () => {}); }, []);
  const hash = useHash();

  useEffect(() => { api<Ik>('/api/ik').then(setIk, () => setIk(null)); }, []);
  useEffect(() => {
    const f = () => setIk(null);
    addEventListener('studio:uitgelogd', f);
    return () => removeEventListener('studio:uitgelogd', f);
  }, []);
  const uitloggen = useCallback(async () => {
    await api('/api/uitloggen', { methode: 'POST' }).catch(() => {});
    // Aangemeld via Rhadix: centraal uitloggen (wist het Rhadix-cookie en gaat terug naar het platform).
    if (ik?.bron === 'rhadix' && ik.uitloggen) { location.href = ik.uitloggen; return; }
    setIk(null);
  }, [ik]);
  // Huisstijl van de eigen organisatie uit Rhadix in de interface (kleuren als CSS-variabelen).
  // Een kantoorthema (stap 2) gaat vóór de organisatiekleuren uit Rhadix. Op het inlogscherm geldt
  // het merk uit de URL (?merk=…), na het inloggen het thema van het eigen kantoor.
  useEffect(() => {
    if (ik === undefined) return;
    const thema = ik ? ik.thema ?? null : merkUitUrl();
    zetThema(thema);
    const h = thema ? null : ik?.huisstijl, s = document.documentElement.style;
    if (h?.primair) s.setProperty('--navy', h.primair); else s.removeProperty('--navy');
    if (h?.accent) s.setProperty('--accent', h.accent); else s.removeProperty('--accent');
  }, [ik]);

  if (ik === undefined) return <OmgevingsBand omgeving={omgeving} />;
  if (ik === null) return <><OmgevingsBand omgeving={omgeving} /><Inloggen ingelogd={setIk} /></>;

  const actief = (pad: string) => (hash.startsWith(pad) ? 'page' : undefined);
  return (
    <>
      <OmgevingsBand omgeving={omgeving} />
      <Navigatie
        woordmerk={ik.huisstijl?.woordmerk} logo={ik.huisstijl?.logo} thema={ik.thema}
        links={<>
          <a className="nav-link" href="#/projecten" aria-current={actief('#/projecten')}>Woningprojecten</a>
          {!eenvoudigeAanlevering(ik) && <a className="nav-link" href="#/kantoren" aria-current={actief('#/kantoren')}>Kantoren</a>}
          {magGebruikersInzien(ik) && <a className="nav-link" href="#/gebruikers" aria-current={actief('#/gebruikers')}>Gebruikers<span className="nav-lang"> en rollen</span></a>}
          {(ik.platformbeheer || ik.kantoren.length > 0) && <a className="nav-link" href="#/verbeterpunten" aria-current={actief('#/verbeterpunten')}>Verbeterpunten</a>}
          {ik.platformbeheer && <a className="nav-link" href="#/systeem" aria-current={actief('#/systeem')}>Systeem</a>}
        </>}
        rechts={<>
          <span className="nav-gebruiker">{ik.naam}{ik.platformbeheer ? ' · platformbeheer' : ''}</span>
          <button type="button" className="nav-knop" onClick={uitloggen}>Uitloggen</button>
        </>}
      />
      <AandachtMelding ik={ik} />
      <Pagina><Scherm hash={hash} ik={ik} /></Pagina>
    </>
  );
}

createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
