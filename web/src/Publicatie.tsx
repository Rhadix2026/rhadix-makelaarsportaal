// Publicatie (productiestudio): van een geaccepteerd concept naar de website.
// Publicatieversie maken (zelfde inhoud als de goedgekeurde preview, automatisch vergeleken) → eindcontrole →
// publiceren (actief maken) → openbaar maken na uitdrukkelijk akkoord. Terugzetten = een eerdere versie actief maken.
// Wijzigen van inhoud gaat altijd via de redactie en een nieuw concept; hier verandert geen tekst of foto.
import { useCallback, useEffect, useState } from 'react';
import { api, type Ik } from './api.ts';
import { Badge, Kaart } from './onderdelen/basis.tsx';

type Versie = { id: string; versie: number; concept_versie: number; domein: string | null; indexeren: boolean; publiceerbaar: boolean; redenen: string[];
  omschrijving: string | null; vergelijking: { gelijk: boolean; bestanden: number; html: number; beelden: number; verwacht: string[]; verschillen: { pad: string; soort: string; fragment?: string }[] };
  kwaliteit_kort: { blokkerend: number; waarschuwingen: number }; metingen: { totaal_ms: number; omvang?: { bytes: number; bestanden: number } };
  generator_commit: string; controle_token: string; aangemaakt_op: string; aangemaakt_door: string };
type Data = {
  website: { slug: string; domein: string | null; status: string; actief: string | null; actief_versie: number | null; actief_sinds: string | null; openbaar: boolean;
    openbaar_sinds: string | null; gewijzigd_door: string | null; schijf: { actief_versie: number | null; openbaar: boolean } };
  versies: Versie[]; geaccepteerde_concepten: { id: string; versie: number }[];
  voorwaarden: { domein: string | null; rechten: boolean; onbevestigd: string[]; redenen: string[] };
  lopend: { status: string; voortgang: { percentage?: number; tekst?: string; stap?: string } | null } | null;
  laatste_fout: { fout: string; klaar_op: string } | null;
};

const datum = (s: string | null) => (s ? new Date(s).toLocaleString('nl-NL', { dateStyle: 'medium', timeStyle: 'short' }) : '—');
const mb = (b?: number) => (b ? `${(b / 1024 / 1024).toFixed(0)} MB` : '—');

export function PublicatieScherm({ id, ik }: { id: string; ik: Ik }) {
  const [d, setD] = useState<Data | null>(null);
  const [fout, setFout] = useState<string | null>(null);
  const [melding, setMelding] = useState<{ toon: 'goed' | 'fout'; tekst: string } | null>(null);
  const [bezig, setBezig] = useState(false);
  const [omschrijving, setOmschrijving] = useState('');
  const laad = useCallback(() => api<Data>(`/api/projecten/${id}/publicatie`).then(setD, (e) => setFout(e.message)), [id]);
  useEffect(() => { void laad(); }, [laad]);
  // Tijdens het bouwen elke paar seconden de voortgang ophalen.
  useEffect(() => { if (!d?.lopend) return; const t = setInterval(() => void laad(), 3000); return () => clearInterval(t); }, [d?.lopend, laad]);
  const mag = ik.platformbeheer;
  async function doe(fn: () => Promise<unknown>, gelukt: string) {
    setBezig(true); setMelding(null);
    try { await fn(); setMelding({ toon: 'goed', tekst: gelukt }); await laad(); }
    catch (e) { setMelding({ toon: 'fout', tekst: (e as Error).message }); }
    finally { setBezig(false); }
  }
  if (fout) return <p className="melding melding-fout">{fout}</p>;
  if (!d) return <p className="stat-sub">Laden…</p>;
  const w = d.website;
  const basis = d.geaccepteerde_concepten[0];
  const maak = () => doe(() => api(`/api/projecten/${id}/publicaties`, { methode: 'POST', data: { concept_id: basis?.id, ...(omschrijving.trim() ? { omschrijving: omschrijving.trim() } : {}) } }),
    'Publicatieversie wordt gemaakt (±1–2 minuten)');
  const activeer = (v: Versie) => {
    const terug = w.actief_versie != null && v.versie < w.actief_versie;
    if (!confirm(`${terug ? 'Terugzetten naar' : 'Publiceren:'} versie p${v.versie} (concept v${v.concept_versie})${w.openbaar ? ` — direct zichtbaar op ${w.domein}` : ' — de website is nog afgeschermd'}. Doorgaan?`)) return;
    return doe(() => api(`/api/projecten/${id}/website/actief`, { methode: 'PUT', data: { publicatie_id: v.id, bevestigd: true } }), `Versie p${v.versie} is ${terug ? 'teruggezet' : 'gepubliceerd'}`);
  };
  const openbaar = (aan: boolean) => {
    const wie = prompt(aan ? `Website ${w.domein} openbaar maken (zoekmachines mogen indexeren). Op wiens akkoord?` : 'Website weer afschermen (wachtwoord, niet indexeren). Reden?');
    if (!wie) return;
    return doe(() => api(`/api/projecten/${id}/website/openbaar`, { methode: 'PUT', data: { openbaar: aan, bevestigd: true, motivering: wie } }), aan ? 'Website is openbaar' : 'Website is afgeschermd');
  };
  const afwijking = w.schijf.actief_versie !== w.actief_versie || w.schijf.openbaar !== w.openbaar;
  return (
    <div className="pagina">
      <div className="rij" style={{ alignItems: 'flex-start' }}>
        <div className="titel">
          <div className="titel-badge">Publicatie</div>
          <h1>Website</h1>
          <p>Van een geaccepteerd concept naar de website. Inhoud wijzigen gaat via de <a href={`#/projecten/${id}/redactie`}>redactie</a> en een nieuw <a href={`#/projecten/${id}/concept`}>concept</a>.</p>
        </div>
      </div>
      {melding && <p className={`melding melding-${melding.toon === 'goed' ? 'goed' : 'fout'}`}>{melding.tekst}</p>}

      <Kaart titel="Status">
        <p>
          {w.openbaar ? <Badge toon="goed">Openbaar</Badge> : <Badge toon="let-op">Afgeschermd</Badge>}{' '}
          {w.actief_versie ? <>Actieve versie <strong>p{w.actief_versie}</strong> sinds {datum(w.actief_sinds)}</> : 'Nog geen versie gepubliceerd'}
        </p>
        <p className="bron">Websiteadres: {w.domein ? <strong>https://{w.domein}/</strong> : 'nog niet vastgelegd (beoordeling → websiteadres)'}
          {w.openbaar_sinds && ` · openbaar sinds ${datum(w.openbaar_sinds)}`}{w.gewijzigd_door && ` · laatst gewijzigd door ${w.gewijzigd_door}`}</p>
        {afwijking && <p className="melding melding-fout">Let op: de websitemap op de server (versie {w.schijf.actief_versie ?? '—'}, {w.schijf.openbaar ? 'openbaar' : 'afgeschermd'}) wijkt af van de registratie.</p>}
        {d.voorwaarden.redenen.length > 0 && <>
          <p className="bron" style={{ marginTop: 8 }}>Nog nodig vóór openbaar maken:</p>
          <ul className="bron">{d.voorwaarden.redenen.map((r) => <li key={r}>{r}</li>)}</ul>
        </>}
        {mag && w.actief && (
          <button type="button" className={`knop ${w.openbaar ? 'knop-lijn' : 'knop-primair'}`} disabled={bezig} onClick={() => void openbaar(!w.openbaar)}>
            {w.openbaar ? 'Website afschermen' : 'Website openbaar maken'}</button>)}
      </Kaart>

      {mag && (
        <Kaart titel="Nieuwe publicatieversie">
          {basis ? <>
            <p className="bron">Basis: concept v{basis.versie} (geaccepteerd). De generator bouwt opnieuw uit precies dezelfde invoer; alleen websiteadres, indexering,
              omschrijving voor zoekmachines en de bevestiging van kenmerken wijken af. Het resultaat wordt automatisch vergeleken met de goedgekeurde preview.</p>
            <label className="veld"><span>Omschrijving voor zoekmachines (leeg = eerste zinnen van de brochuretekst, letterlijk)</span>
              <textarea rows={2} maxLength={300} value={omschrijving} onChange={(e) => setOmschrijving(e.target.value)} /></label>
            <button type="button" className="knop knop-primair" disabled={bezig || !!d.lopend} onClick={() => void maak()}>
              {d.lopend ? `Bezig… ${d.lopend.voortgang?.percentage ?? 0}%` : 'Publicatieversie maken'}</button>
          </> : <p className="bron">Er is nog geen geaccepteerd concept.</p>}
          {d.laatste_fout && !d.lopend && <p className="melding melding-fout">Laatste poging mislukt ({datum(d.laatste_fout.klaar_op)}): {d.laatste_fout.fout}</p>}
        </Kaart>
      )}

      <Kaart titel="Publicatieversies">
        {!d.versies.length && <p className="bron">Nog geen publicatieversies.</p>}
        {d.versies.map((v) => (
          <div key={v.id} className="kaart" style={{ marginBottom: 12 }}>
            <div className="rij" style={{ alignItems: 'flex-start' }}>
              <div>
                <strong>p{v.versie}</strong> · concept v{v.concept_versie} · {v.domein ?? 'zonder domein (proef)'} · {datum(v.aangemaakt_op)} · {v.aangemaakt_door}{' '}
                {v.id === w.actief && <Badge toon="goed">actief</Badge>}{' '}
                {v.publiceerbaar ? <Badge toon="goed">publiceerbaar</Badge> : <Badge toon="let-op">proef / niet publiceerbaar</Badge>}
                <div className="bron">
                  Vergelijking met de preview: {v.vergelijking.gelijk ? `gelijk (${v.vergelijking.bestanden} bestanden, ${v.vergelijking.beelden} beelden)` : `${v.vergelijking.verschillen.length} verschil(len)`}
                  {' · '}kwaliteit: {v.kwaliteit_kort.blokkerend} blokkerend, {v.kwaliteit_kort.waarschuwingen} waarschuwingen · {mb(v.metingen.omvang?.bytes)} · indexeren {v.indexeren ? 'aan' : 'uit'}
                </div>
                {v.omschrijving && <div className="bron">Omschrijving: “{v.omschrijving}”</div>}
                {v.redenen.length > 0 && <ul className="bron">{v.redenen.map((r) => <li key={r}>{r}</li>)}</ul>}
                {v.vergelijking.verschillen.length > 0 && <ul className="bron">{v.vergelijking.verschillen.slice(0, 8).map((x) => <li key={x.pad}>{x.soort}: {x.pad}{x.fragment ? ` — ${x.fragment}` : ''}</li>)}</ul>}
              </div>
              <div style={{ textAlign: 'right', minWidth: 180 }}>
                <a className="knop knop-lijn knop-klein" href={`/api/publicatie/${v.controle_token}/`} target="_blank" rel="noreferrer noopener" style={{ textDecoration: 'none' }}>Eindcontrole ↗</a>
                {mag && v.id !== w.actief && (!w.openbaar || v.publiceerbaar) && (
                  <div style={{ marginTop: 6 }}><button type="button" className="knop knop-klein" disabled={bezig} onClick={() => void activeer(v)}>
                    {w.actief_versie != null && v.versie < w.actief_versie ? 'Terugzetten' : 'Publiceren'}</button></div>)}
              </div>
            </div>
          </div>
        ))}
      </Kaart>
    </div>
  );
}
