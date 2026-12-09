// Redactie (productiestudio): eerst converteren, daarna redigeren en verrijken.
// De brochure-inhoud blijft de basis; wijzigingen worden apart bewaard, bij elke conceptgeneratie toegepast en
// nooit automatisch overschreven. 'Terug naar de brochure' vraagt om bevestiging.
import { useCallback, useEffect, useState } from 'react';
import { api, type Ik } from './api.ts';
import { Badge, Kaart } from './onderdelen/basis.tsx';

type Foto = { sleutel: string; id: string; herkomst: string; naam: string; breedte: number; hoogte: number; categorie: string | null;
  bron: 'brochure' | 'origineel' | 'toegevoegd' | 'openingsbeeld' | 'extra'; gewijzigd: boolean; openingsbeeld: boolean;
  brochure: { id: string; pagina: number; breedte: number; hoogte: number; koppeling: { oordeel: string; score: number } | null } | null };
type Hoofdstuk = { id: string; soort: string; titel: string | null; nav: string | null; eyebrow: string | null; tekst: string;
  brochure: { titel: string | null; nav: string | null; eyebrow: string | null; tekst: string } | null; redactie: { soort: string; op: string; door: string } | null; fotos: Foto[] };
type Data = { project: { id: string; naam: string }; klaar: boolean; hoofdstukken: Hoofdstuk[]; extra_fotos: Foto[]; volgorde_gewijzigd: boolean; meldingen: string[];
  koppeling: { brochurefotos: number; vergeleken: number; zeker: number; controle: number; geen: number; vervangen: number;
    te_controleren: { id: string; pagina: number; voorstel: string; score: number; gekoppeld: boolean }[] } };

const BRON: Record<Foto['bron'], string> = { brochure: 'brochurefoto', origineel: 'origineel', toegevoegd: 'toegevoegd', openingsbeeld: 'openingsbeeld', extra: 'niet in de brochure' };
const miniatuur = (id: string) => `/api/bestanden/${id}/miniatuur`;

export function RedactieScherm({ id, ik }: { id: string; ik: Ik }) {
  const [d, setD] = useState<Data | null>(null);
  const [fout, setFout] = useState<string | null>(null);
  const [melding, setMelding] = useState<{ toon: 'goed' | 'fout'; tekst: string } | null>(null);
  const [bezig, setBezig] = useState(false);
  const laad = useCallback(() => api<Data>(`/api/projecten/${id}/redactie`).then(setD, (e) => setFout(e.message)), [id]);
  useEffect(() => { void laad(); }, [laad]);
  const mag = ik.platformbeheer;
  async function doe(fn: () => Promise<unknown>, gelukt: string) {
    setBezig(true); setMelding(null);
    try { await fn(); setMelding({ toon: 'goed', tekst: gelukt }); await laad(); }
    catch (e) { setMelding({ toon: 'fout', tekst: (e as Error).message }); }
    finally { setBezig(false); }
  }
  if (fout) return <p className="melding melding-fout">{fout}</p>;
  if (!d) return <p className="stat-sub">Laden…</p>;
  if (!d.klaar) return <Kaart titel="Redactie"><p className="bron">Nog geen brochure-import: de redactie begint bij de inhoud van de brochure.</p></Kaart>;
  const hoofdstukken = d.hoofdstukken.filter((h) => h.soort === 'hoofdstuk');
  const volgorde = hoofdstukken.map((h) => h.id);
  const verplaats = (i: number, r: -1 | 1) => { const v = [...volgorde]; [v[i], v[i + r]] = [v[i + r], v[i]]; return doe(() => api(`/api/projecten/${id}/redactie/volgorde`, { methode: 'PUT', data: { hoofdstukken: v } }), 'Volgorde aangepast.'); };
  const foto = (sleutel: string, hoofdstuk: string | null, positie?: number) => doe(() => api(`/api/projecten/${id}/redactie/foto`, { methode: 'PUT', data: { sleutel, hoofdstuk, ...(positie != null ? { positie } : {}) } }),
    hoofdstuk ? 'Foto geplaatst.' : 'Foto van de website gehaald (blijft beschikbaar in de studio).');
  const terug = (soort: string, sleutel: string, wat: string) => {
    if (!window.confirm(`${wat} terugzetten naar de brochure? De redactionele wijziging vervalt.`)) return;
    void doe(() => api(`/api/projecten/${id}/redactie/${soort}/${encodeURIComponent(sleutel)}?bevestigd=ja`, { methode: 'DELETE' }), 'Teruggezet naar de brochure.');
  };
  const k = d.koppeling;
  return (
    <>
      <div className="rij" style={{ alignItems: 'flex-start' }}>
        <div className="titel">
          <div className="titel-badge">Redactie</div>
          <h1>{d.project.naam}</h1>
          <p>De brochure is leidend: teksten, hoofdstukken, volgorde en foto's komen uit de brochure. Wijzigingen hier worden apart bewaard, gaan mee in de volgende conceptversie en blijven behouden bij een nieuwe import.</p>
        </div>
        <a className="knop knop-lijn" href={`#/projecten/${id}/concept`} style={{ textDecoration: 'none' }}>Naar concept en preview →</a>
      </div>
      {!mag && <p className="melding melding-let-op">Alleen inzien: wijzigen kan de productiestudio (platformbeheer).</p>}
      {melding && <p className={`melding melding-${melding.toon}`} role="status" style={{ marginBottom: 16 }}>{melding.tekst}</p>}
      {d.meldingen.map((m, i) => <p key={i} className="melding melding-let-op">{m}</p>)}

      <Kaart titel="Foto's uit de brochure en originelen">
        <div className="fotokwaliteit">
          <div><span className="fk-getal">{k.brochurefotos}</span><span className="fk-label">brochurefoto's herkend</span></div>
          <div><span className="fk-getal fk-goed">{k.vervangen}</span><span className="fk-label">vervangen door het origineel</span><span className="fk-sub">{k.zeker} zekere koppelingen</span></div>
          <div><span className={`fk-getal${k.controle ? ' fk-let-op' : ''}`}>{k.controle}</span><span className="fk-label">ter controle</span><span className="fk-sub">brochurefoto blijft in gebruik</span></div>
          <div><span className="fk-getal">{k.geen}</span><span className="fk-label">zonder origineel</span><span className="fk-sub">brochurefoto in gebruik</span></div>
        </div>
        {k.te_controleren.length > 0 && <>
          <h3 className="tussenkop">Ter controle: is dit hetzelfde beeld?</h3>
          <div className="fotoraster">{k.te_controleren.map((x) => (
            <figure key={x.id} className="foto">
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr' }}><img src={miniatuur(x.id)} alt={`Brochurefoto pagina ${x.pagina}`} /><img src={miniatuur(x.voorstel)} alt="Voorgesteld origineel" /></div>
              <figcaption>
                <div className="chips"><span className="chip">brochure p. {x.pagina}</span><span className="chip chip-let-op">overeenkomst {x.score.toFixed(2)}</span>{x.gekoppeld && <span className="chip">gekoppeld</span>}</div>
                {mag && <div style={{ display: 'flex', gap: 6, marginTop: 6 }}>
                  <button type="button" className="knop knop-primair knop-klein" disabled={bezig} onClick={() => void doe(() => api(`/api/bestanden/${x.id}/koppeling`, { methode: 'PUT', data: { besluit: 'koppelen', origineel: x.voorstel } }), 'Gekoppeld: het origineel vervangt de brochurefoto.')}>Koppelen</button>
                  <button type="button" className="knop knop-lijn knop-klein" disabled={bezig} onClick={() => void doe(() => api(`/api/bestanden/${x.id}/koppeling`, { methode: 'PUT', data: { besluit: 'niet' } }), 'Niet gekoppeld: de brochurefoto blijft.')}>Niet koppelen</button>
                </div>}
              </figcaption>
            </figure>))}</div>
        </>}
      </Kaart>

      <Kaart titel={`Hoofdstukken (${hoofdstukken.length})`}>
        <p className="stat-sub" style={{ marginTop: 0 }}>In de volgorde van de website.{d.volgorde_gewijzigd ? ' De volgorde is gewijzigd ten opzichte van de brochure.' : ' Volgorde van de brochure.'}
          {d.volgorde_gewijzigd && mag && <> <button type="button" className="tekstknop" onClick={() => terug('volgorde', 'hoofdstukken', 'De volgorde')}>Volgorde van de brochure herstellen</button></>}</p>
        {d.hoofdstukken.map((h) => {
          const i = volgorde.indexOf(h.id);
          return <HoofdstukRedactie key={h.id} h={h} mag={mag} bezig={bezig} hoofdstukken={hoofdstukken}
            omhoog={i > 0 ? () => void verplaats(i, -1) : undefined} omlaag={i >= 0 && i < volgorde.length - 1 ? () => void verplaats(i, 1) : undefined}
            bewaar={(w) => doe(() => api(`/api/projecten/${id}/redactie/tekst/${h.id}`, { methode: 'PUT', data: w }), 'Tekst bewaard.')}
            terug={() => terug(h.redactie?.soort === 'onderdeel' ? 'onderdeel' : 'tekst', h.id, h.redactie?.soort === 'onderdeel' ? 'Dit toegevoegde onderdeel verwijderen en' : 'Deze tekst')}
            foto={foto} fotoTerug={(f) => terug('foto', f.sleutel, 'De plaats van deze foto')} />;
        })}
        {mag && <NieuwOnderdeel hoofdstukken={hoofdstukken} bezig={bezig} voegToe={(w) => doe(() => api(`/api/projecten/${id}/redactie/onderdelen`, { methode: 'POST', data: w }), 'Onderdeel toegevoegd.')} />}
      </Kaart>

      <Kaart titel={`Foto's die niet in de brochure staan (${d.extra_fotos.length})`}>
        <p className="stat-sub" style={{ marginTop: 0 }}>Deze losse foto's staan niet in de brochure en komen niet automatisch op de website. Voeg ze bewust toe aan een hoofdstuk.</p>
        <div className="fotoraster">{d.extra_fotos.map((f) => (
          <figure key={f.id} className="foto">
            <a href={`/api/bestanden/${f.id}`} target="_blank" rel="noreferrer"><img src={miniatuur(f.id)} alt={f.naam} loading="lazy" /></a>
            <figcaption>
              <div className="chips"><span className="chip" title={f.naam}>{f.naam.length > 22 ? `${f.naam.slice(0, 21)}…` : f.naam}</span><span className="chip">{f.breedte}×{f.hoogte}</span></div>
              {mag && <select className="foto-categorie" aria-label={`Foto ${f.naam} toevoegen aan hoofdstuk`} value="" disabled={bezig} onChange={(e) => e.target.value && void foto(f.sleutel, e.target.value)}>
                <option value="">Toevoegen aan…</option>{hoofdstukken.map((h) => <option key={h.id} value={h.id}>{h.titel ?? h.id}</option>)}</select>}
            </figcaption>
          </figure>))}</div>
      </Kaart>
    </>
  );
}

function HoofdstukRedactie({ h, mag, bezig, hoofdstukken, omhoog, omlaag, bewaar, terug, foto, fotoTerug }: {
  h: Hoofdstuk; mag: boolean; bezig: boolean; hoofdstukken: Hoofdstuk[]; omhoog?: () => void; omlaag?: () => void;
  bewaar: (w: Record<string, unknown>) => Promise<void>; terug: () => void; foto: (sleutel: string, hoofdstuk: string | null, positie?: number) => Promise<void>; fotoTerug: (f: Foto) => void }) {
  const [v, setV] = useState({ titel: h.titel ?? '', nav: h.nav ?? '', eyebrow: h.eyebrow ?? '', tekst: h.tekst });
  useEffect(() => setV({ titel: h.titel ?? '', nav: h.nav ?? '', eyebrow: h.eyebrow ?? '', tekst: h.tekst }), [h.titel, h.nav, h.eyebrow, h.tekst]);
  const gewijzigd = v.titel !== (h.titel ?? '') || v.nav !== (h.nav ?? '') || v.eyebrow !== (h.eyebrow ?? '') || v.tekst !== h.tekst;
  const hero = h.soort === 'hero';
  return (
    <details className="uitklap" style={{ borderTop: '1px solid var(--rand)', paddingTop: 10 }}>
      <summary>
        <strong>{hero ? 'Openingsbeeld (titel)' : h.titel ?? h.id}</strong>{' '}
        {h.redactie ? <Badge toon="let-op">{h.redactie.soort === 'onderdeel' ? 'toegevoegd' : 'gewijzigd'}</Badge> : <Badge toon="goed">brochure</Badge>}{' '}
        {!hero && <span className="bron">{h.nav ? `navigatie: ${h.nav}` : 'geen eigen navigatielink'} · {h.fotos.length} foto's</span>}
        {mag && !hero && <span style={{ float: 'right', display: 'inline-flex', gap: 4 }}>
          <button type="button" className="knop knop-lijn knop-klein" disabled={bezig || !omhoog} aria-label={`${h.titel} omhoog`} onClick={(e) => { e.preventDefault(); omhoog?.(); }}>↑</button>
          <button type="button" className="knop knop-lijn knop-klein" disabled={bezig || !omlaag} aria-label={`${h.titel} omlaag`} onClick={(e) => { e.preventDefault(); omlaag?.(); }}>↓</button></span>}
      </summary>
      <div style={{ display: 'grid', gap: 8, marginTop: 10 }}>
        <label>Titel<input value={v.titel} disabled={!mag} onChange={(e) => setV({ ...v, titel: e.target.value })} /></label>
        {hero ? <label>Bovenregel<input value={v.eyebrow} disabled={!mag} onChange={(e) => setV({ ...v, eyebrow: e.target.value })} /></label>
          : <label>Navigatielabel (leeg = geen eigen link)<input value={v.nav} maxLength={40} disabled={!mag} onChange={(e) => setV({ ...v, nav: e.target.value })} /></label>}
        {!hero && <label>Tekst (zoals in de brochure; **vet** voor een tussenkop, '- ' voor een opsomming)
          <textarea value={v.tekst} rows={Math.min(18, Math.max(4, v.tekst.split('\n').length + 1))} disabled={!mag} onChange={(e) => setV({ ...v, tekst: e.target.value })} style={{ width: '100%', fontFamily: 'inherit' }} /></label>}
        {h.brochure && h.redactie && <details className="uitklap"><summary>Oorspronkelijke brochuretekst</summary>
          <p className="bron"><strong>{h.brochure.titel}</strong></p><p className="bron" style={{ whiteSpace: 'pre-wrap' }}>{h.brochure.tekst}</p></details>}
        {mag && <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button type="button" className="knop knop-primair knop-klein" disabled={bezig || !gewijzigd}
            onClick={() => void bewaar(hero ? { titel: v.titel, eyebrow: v.eyebrow } : { titel: v.titel, nav: v.nav, tekst: v.tekst })}>Wijziging bewaren</button>
          {h.redactie && <button type="button" className="knop knop-lijn knop-klein" disabled={bezig} onClick={terug}>{h.redactie.soort === 'onderdeel' ? 'Onderdeel verwijderen' : 'Terug naar de brochure'}</button>}
        </div>}
        {!hero && h.fotos.length > 0 && <div className="fotoraster" style={{ marginTop: 6 }}>{h.fotos.map((f, j) => (
          <figure key={f.id} className="foto">
            <a href={`/api/bestanden/${f.id}`} target="_blank" rel="noreferrer"><img src={miniatuur(f.id)} alt={f.naam} loading="lazy" /></a>
            <figcaption>
              <div className="chips">
                <span className={`chip${f.bron === 'brochure' && f.brochure?.koppeling?.oordeel === 'controle' ? ' chip-let-op' : ''}`}>{BRON[f.bron]}{f.brochure ? ` p. ${f.brochure.pagina}` : ''}</span>
                <span className="chip">{f.breedte}×{f.hoogte}</span>{f.gewijzigd && <span className="chip chip-let-op">verplaatst</span>}{f.openingsbeeld && <span className="chip">openingsbeeld</span>}
              </div>
              {mag && <div style={{ display: 'flex', gap: 4, marginTop: 6, flexWrap: 'wrap' }}>
                <button type="button" className="knop knop-lijn knop-klein" disabled={bezig || j === 0} aria-label="Eerder" onClick={() => void foto(f.sleutel, h.id, j - 1)}>←</button>
                <button type="button" className="knop knop-lijn knop-klein" disabled={bezig || j === h.fotos.length - 1} aria-label="Later" onClick={() => void foto(f.sleutel, h.id, j + 1)}>→</button>
                {!f.openingsbeeld && <button type="button" className="knop knop-lijn knop-klein" disabled={bezig} onClick={() => void foto(f.sleutel, null)}>Van website</button>}
                {f.gewijzigd && <button type="button" className="tekstknop" disabled={bezig} onClick={() => fotoTerug(f)}>Plaats uit brochure</button>}
                <select className="foto-categorie" aria-label="Verplaatsen naar hoofdstuk" value="" disabled={bezig} onChange={(e) => e.target.value && void foto(f.sleutel, e.target.value)}>
                  <option value="">Verplaatsen naar…</option>{hoofdstukken.filter((x) => x.id !== h.id).map((x) => <option key={x.id} value={x.id}>{x.titel ?? x.id}</option>)}</select>
              </div>}
            </figcaption>
          </figure>))}</div>}
      </div>
    </details>
  );
}

function NieuwOnderdeel({ hoofdstukken, bezig, voegToe }: { hoofdstukken: Hoofdstuk[]; bezig: boolean; voegToe: (w: Record<string, unknown>) => Promise<void> }) {
  const [v, setV] = useState({ titel: '', nav: '', tekst: '', na: hoofdstukken.at(-1)?.id ?? '' });
  return (
    <details className="uitklap" style={{ borderTop: '1px solid var(--rand)', paddingTop: 10 }}>
      <summary><strong>Onderdeel toevoegen</strong> <span className="bron">een extra hoofdstuk dat niet in de brochure staat</span></summary>
      <div style={{ display: 'grid', gap: 8, marginTop: 10 }}>
        <label>Titel<input value={v.titel} onChange={(e) => setV({ ...v, titel: e.target.value })} /></label>
        <label>Navigatielabel (optioneel)<input value={v.nav} maxLength={40} onChange={(e) => setV({ ...v, nav: e.target.value })} /></label>
        <label>Tekst<textarea rows={5} value={v.tekst} onChange={(e) => setV({ ...v, tekst: e.target.value })} style={{ width: '100%', fontFamily: 'inherit' }} /></label>
        <label>Plaats: na<select value={v.na} onChange={(e) => setV({ ...v, na: e.target.value })}>{hoofdstukken.map((h) => <option key={h.id} value={h.id}>{h.titel ?? h.id}</option>)}</select></label>
        <div><button type="button" className="knop knop-primair knop-klein" disabled={bezig || v.titel.trim().length < 2}
          onClick={() => void voegToe(v).then(() => setV({ titel: '', nav: '', tekst: '', na: v.na }))}>Toevoegen</button></div>
      </div>
    </details>
  );
}
