// Stap 3A.4: publieke naam, navigatie voor kopers en de interne plaatshouder voor zon/schaduw.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { navigatieVoorKopers, publiekeNaam } from '../api/src/publiek.ts';
import { metInternePlaatshouder, PLAATSHOUDER_MARKERING } from '../api/src/zonschaduw.ts';

test('publieke naam: objectadres, nooit de interne projectnaam', () => {
  assert.equal(publiekeNaam({ adres: 'Beusemkolkweg 16', plaats: 'Tilligte' }), 'Beusemkolkweg 16');
  assert.equal(publiekeNaam({ adres: ' ', plaats: 'Tilligte' }), 'Tilligte');
  assert.equal(publiekeNaam({ adres: 'Beusemkolkweg 16', objectnaam: 'Erve Beusemkolk' }), 'Erve Beusemkolk', 'expliciete objectnaam gaat voor');
  assert.equal(publiekeNaam({}), 'Woning');
});

// De koppen van Beusemkolkweg 16 (brochure-import), zonder de brochuretekst.
const BEUSEMKOLKWEG = `# teksten
status: concept
herkomst: brochure

# hero
eyebrow: Tilligte
titel: Beusemkolkweg 16

# hoofdstuk beschrijving
nav: Beschrijving
titel: Beschrijving
Tekst.

# hoofdstuk indeling-begane-grond
nav: Begane grond
titel: Indeling begane grond
- entree

# hoofdstuk indeling-eerste-en-tweede-verdieping
nav: Eerste en tweede
titel: Indeling eerste en tweede verdieping
- slaapkamers

# hoofdstuk indeling-begane-grond-kantoor
nav: Begane grond kantoor
titel: Indeling begane grond kantoor
- entree

# hoofdstuk verdieping
nav: Verdieping
titel: Verdieping
- multifunctionele ruimte

# hoofdstuk bijzonderheden
nav: Bijzonderheden
titel: Bijzonderheden
- royaal

# hoofdstuk wonen-in
nav: Wonen in
titel: Wonen in
Landgoed Singraven.
`;

test('navigatie voor kopers: Beusemkolkweg 16 (benchmark)', () => {
  const { md, wijzigingen } = navigatieVoorKopers(BEUSEMKOLKWEG, 'Tilligte');
  const blok = (id: string) => md.split(`# hoofdstuk ${id}\n`)[1].split('\n# ')[0];
  const nav = (id: string) => blok(id).match(/^nav: (.*)$/m)?.[1] ?? null;
  const titel = (id: string) => blok(id).match(/^titel: (.*)$/m)?.[1];
  assert.equal(nav('beschrijving'), 'Beschrijving');
  assert.equal(nav('indeling-begane-grond'), 'Begane grond');
  assert.equal(nav('indeling-eerste-en-tweede-verdieping'), 'Verdiepingen', 'niet meer afgekapt');
  assert.equal(titel('indeling-eerste-en-tweede-verdieping'), 'Indeling eerste en tweede verdieping', 'kop ongewijzigd');
  assert.equal(nav('indeling-begane-grond-kantoor'), 'Kantoor');
  assert.equal(titel('verdieping'), 'Verdieping kantoor', 'kale verdieping hoort bij het kantoor');
  assert.equal(nav('verdieping'), null, 'geen eigen link');
  assert.equal(titel('wonen-in'), 'Wonen in de omgeving van Tilligte'); assert.equal(nav('wonen-in'), 'Omgeving');
  assert.equal(nav('bijzonderheden'), 'Bijzonderheden');
  assert.match(md, /^# hero\neyebrow: Tilligte\ntitel: Beusemkolkweg 16$/m, 'hero ongewijzigd');
  assert.ok(md.includes('Landgoed Singraven.') && md.includes('- multifunctionele ruimte'), 'teksten ongewijzigd');
  assert.equal(wijzigingen.length, 6, JSON.stringify(wijzigingen));
  // Zonder bijgebouw: een kale 'Verdieping' blijft gewoon staan.
  const los = navigatieVoorKopers('# hoofdstuk a\nnav: Begane grond\ntitel: Indeling begane grond\n\n# hoofdstuk b\nnav: Verdieping\ntitel: Verdieping\n', null);
  assert.deepEqual(los.wijzigingen, []);
  assert.equal(navigatieVoorKopers('# hoofdstuk w\nnav: Wonen in\ntitel: Wonen in\n', null).md.includes('titel: Omgeving'), true, 'zonder plaats');
});

test('zon/schaduw: interne plaatshouder vóór contact, alleen bij een aanvraag, met ontsnapte tekst', () => {
  const html = '<main><section id="wonen-in">x</section><section id="contact" class="closing">c</section></main>';
  assert.equal(metInternePlaatshouder(html, null), html);
  assert.equal(metInternePlaatshouder(html, { gewenst: false, adres: null, foto: null, op: '2026-11-20T12:00:00Z', door: null }), html, 'niet gewenst');
  const uit = metInternePlaatshouder(html, { gewenst: true, adres: 'Beusemkolkweg 16, Tilligte', foto: 'brochure, pagina 1', op: '2026-11-20T12:00:00Z', door: '<b>Jan</b>' });
  assert.ok(uit.indexOf(PLAATSHOUDER_MARKERING) < uit.indexOf('id="contact"'), 'vóór de afsluiting');
  assert.match(uit, /Intern · alleen in de afgeschermde preview/); assert.match(uit, /nog niet berekend/); assert.match(uit, /nooit gepubliceerd/);
  assert.ok(uit.includes('&lt;b&gt;Jan&lt;/b&gt;') && !uit.includes('<b>Jan</b>'), 'ontsnapt');
  assert.equal(metInternePlaatshouder(uit, { gewenst: true, adres: null, foto: null, op: '2026-11-20T12:00:00Z', door: null }), uit, 'niet dubbel');
  assert.doesNotMatch(uit, /zonuren:\s*\d|\d+\s*uur zon/i, 'geen fictieve berekening');
});

// ── Meerdere objectdelen, afgeleide gegevens en fase-afhankelijke meldingen (generiek, verzonnen gegevens) ──
import { kandidaten } from '../api/src/gegevens.ts';
import { fotokwaliteit, meldingen } from '../api/src/beoordeling.ts';
import { nietBlokkerendVoorIntern } from '../api/src/fasen.ts';

test('navigatie: per objectdeel één link met de naam van het deel; koppen ongewijzigd', () => {
  const md = ['# hoofdstuk beschrijving', 'nav: Beschrijving', 'titel: Beschrijving', '',
    '# hoofdstuk bg-9', 'nav: Begane grond Teststraat', 'titel: Indeling begane grond Teststraat 9', '',
    '# hoofdstuk ev-9', 'nav: Eerste verdieping', 'titel: Indeling eerste verdieping Teststraat 9', '',
    '# hoofdstuk bg-9a', 'nav: Begane grond Teststraat', 'titel: Indeling begane grond Teststraat 9a', '',
    '# hoofdstuk bijgebouwen', 'nav: Bijgebouwen', 'titel: Bijgebouwen', ''].join('\n');
  const delen = [{ naam: 'Teststraat 9', hoofdstukken: ['bg-9', 'ev-9'] }, { naam: 'Teststraat 9a', hoofdstukken: ['bg-9a'] }];
  const r = navigatieVoorKopers(md, 'Proefdorp', delen);
  const navs = r.md.split('\n').filter((x) => x.startsWith('nav:'));
  assert.deepEqual(navs, ['nav: Beschrijving', 'nav: Teststraat 9', 'nav: Teststraat 9a', 'nav: Bijgebouwen']);
  assert.ok(r.md.includes('titel: Indeling eerste verdieping Teststraat 9'));
  // Eén objectdeel: niets bijzonders.
  assert.equal(navigatieVoorKopers(md, 'Proefdorp', [delen[0]]).md, navigatieVoorKopers(md, 'Proefdorp').md);
});

test('kandidaten: objectnaam, woningtype uit de omschrijving en adres uit de PDF-titel', () => {
  const k = kandidaten({ gegevens: {
    adres: { waarde: { straat: 'Teststraat 9 & 9a', postcode: null, plaats: 'Proefdorp' }, pagina: null as unknown as number, zekerheid: 'middel', bron: 'titel in de PDF-eigenschappen' } as never,
    objectnaam: { waarde: 'Erve Proefhof', pagina: 3, zekerheid: 'middel' },
    woningtype_tekst: { waarde: 'woonboerderij', pagina: 3 },
  }, feiten: [] });
  const v = (s: string) => k.find((x) => x.sleutel === s);
  assert.equal(v('adres')?.waarde, 'Teststraat 9 & 9a');
  assert.equal(v('adres')?.bron, 'brochure (titel in de PDF-eigenschappen)');
  assert.equal(v('objectnaam')?.waarde, 'Erve Proefhof');
  assert.equal(v('woningtype')?.waarde, 'boerderij');
  assert.equal(v('woningtype')?.zekerheid, 'middel');
});

test('ontbrekend adres en keuzes in behandeling blokkeren het interne concept niet', () => {
  const leeg = (sleutel: string, label: string) => ({ sleutel, label, vastgelegd: null, extractie: null, signalen: [] }) as never;
  const m = meldingen({ gegevens: [leeg('adres', 'Straat en huisnummer'), leeg('plaats', 'Plaats')], project: { profiel: 'landgoed', domein: null },
    imp: { rapport: { gegevens: {} }, controle: { fouten: ["woning.json: 'adres' ontbreekt", "woning.json: 'plaats' ontbreekt"], waarschuwingen: [] } },
    foto: fotokwaliteit([], { goedeBreedte: 1600, minimaleBreedte: 800, heroBreedte: 1600 } as never), makelaar: [],
    keuzes: { zonschaduw: { waarde: { gewenst: true }, op: '2026-12-09' }, domeinwens: { waarde: { domein: 'voorbeeld.nl', uitkomst: { status: 'beschikbaar' } }, op: '2026-12-09' } } });
  assert.equal(m.filter((x) => x.niveau === 'blokkerend').length, 0);
  assert.ok(m.some((x) => x.titel === 'Ontbreekt: Straat en huisnummer' && x.actie === 'publicatie'));
  assert.ok(m.some((x) => /Zon- en schaduw/.test(x.titel) && x.niveau === 'aandacht'));
  assert.ok(m.some((x) => /Domeinwens voorbeeld\.nl/.test(x.titel) && x.niveau === 'aandacht'));
  assert.ok(nietBlokkerendVoorIntern("woning.json: 'adres' ontbreekt", false));
  assert.ok(!nietBlokkerendVoorIntern("woning.json: 'profiel' ontbreekt", false), 'andere generatorfouten blijven blokkeren');
});

test('navigatie: een dubbel label krijgt maar één link', () => {
  const md = ['# hoofdstuk omgeving', 'nav: Omgeving', 'titel: Omgeving', '', '# hoofdstuk wonen-in', 'nav: Wonen in', 'titel: Wonen in', ''].join('\n');
  const r = navigatieVoorKopers(md, 'Proefdorp');
  assert.deepEqual(r.md.split('\n').filter((x) => x.startsWith('nav:')), ['nav: Omgeving']);
  assert.ok(r.md.includes('titel: Wonen in de omgeving van Proefdorp'));
});
