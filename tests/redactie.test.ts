// Redactie bovenop de brochure-inhoud: teksten, volgorde, extra onderdelen en foto's. Verzonnen gegevens.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fotoBasis, leesBlokken, pasFotosToe, pasTekstenToe, schrijfBlokken, veiligeTekst } from '../api/src/redactie.ts';

const MD = ['# teksten', 'status: concept', 'herkomst: brochure', '', '# hero', 'eyebrow: Proefdorp', 'titel: Teststraat 9', '',
  '# hoofdstuk beschrijving', 'nav: Beschrijving', 'titel: Beschrijving', '', 'Een ruime woning.', '', '**De tuin**', '', 'Met een vijver.', '',
  '# hoofdstuk indeling', 'nav: Indeling', 'titel: Indeling', '', '- woonkamer', '- keuken', '',
  '# hoofdstuk omgeving', 'nav: Omgeving', 'titel: Omgeving', '', 'Rustig gelegen.', ''].join('\n');

test('teksten.md lezen en schrijven zonder verlies', () => {
  const b = leesBlokken(MD);
  assert.deepEqual(b.map((x) => x.id), ['teksten', 'hero', 'beschrijving', 'indeling', 'omgeving']);
  assert.equal(b[2].tekst, 'Een ruime woning.\n\n**De tuin**\n\nMet een vijver.');
  assert.deepEqual(leesBlokken(schrijfBlokken(b)), b);
});

test('zonder redactie: precies de brochure-inhoud', () => {
  const r = pasTekstenToe(MD, 'Proefdorp', [], []);
  assert.deepEqual(leesBlokken(r.md), leesBlokken(MD));
  assert.deepEqual(r.meldingen, []);
});

test('tekst, titel, volgorde en een extra onderdeel; brochure gewijzigd na redactie wordt gemeld', () => {
  const red = [
    { soort: 'tekst', sleutel: 'beschrijving', waarde: { titel: 'Over de woning', tekst: 'Een ruime, lichte woning.' }, bron: { titel: 'Beschrijving', tekst: 'Een ruime woning.\n\n**De tuin**\n\nMet een vijver.' } },
    { soort: 'onderdeel', sleutel: 'extra-zon-en-schaduw', waarde: { titel: 'Zon en schaduw', nav: 'Zon', tekst: 'Interactieve zonnestudie.', na: 'indeling' } },
    { soort: 'volgorde', sleutel: 'hoofdstukken', waarde: ['omgeving', 'beschrijving'] },
  ];
  const r = pasTekstenToe(MD, 'Proefdorp', [], red);
  const b = leesBlokken(r.md).filter((x) => x.soort === 'hoofdstuk');
  assert.deepEqual(b.map((x) => x.id), ['omgeving', 'beschrijving', 'indeling', 'extra-zon-en-schaduw']);
  assert.equal(b[1].velden.find(([k]) => k === 'titel')![1], 'Over de woning');
  assert.equal(b[1].tekst, 'Een ruime, lichte woning.');
  assert.equal(b[3].velden.find(([k]) => k === 'nav')![1], 'Zon');
  assert.deepEqual(r.meldingen, []);
  // De brochure verandert (nieuwe import): de redactie blijft, met een melding.
  const r2 = pasTekstenToe(MD.replace('Een ruime woning.', 'Een zeer ruime woning.'), 'Proefdorp', [], red);
  assert.ok(leesBlokken(r2.md).find((x) => x.id === 'beschrijving')!.tekst === 'Een ruime, lichte woning.');
  assert.equal(r2.meldingen.length, 1); assert.match(r2.meldingen[0], /na de redactie gewijzigd/);
  // Hoofdstuk verdwenen: bewaard, niet toegepast, gemeld.
  const r3 = pasTekstenToe(MD, 'Proefdorp', [], [{ soort: 'tekst', sleutel: 'bestaat-niet', waarde: { tekst: 'x' }, bron: null }]);
  assert.match(r3.meldingen[0], /geen hoofdstuk meer/);
});

test('tekst uit de studio kan geen nieuwe blokken of velden maken', () => {
  const t = veiligeTekst('Eerste regel\n# hoofdstuk kwaad\nnav: x');
  const r = pasTekstenToe(MD, 'Proefdorp', [], [{ soort: 'tekst', sleutel: 'indeling', waarde: { tekst: t }, bron: null }]);
  const b = leesBlokken(r.md);
  assert.ok(!b.some((x) => x.id === 'kwaad'));
  assert.equal(b.find((x) => x.id === 'indeling')!.velden.filter(([k]) => k === 'nav').length, 1);
});

test('foto\'s: brochurevolgorde, origineel waar gekoppeld, extra niet geplaatst; verplaatsen, toevoegen en weghalen', () => {
  const br = (n: number, h: string, dubbel: string | null = null) => ({ id: `b${n}`, soort: 'foto', herkomst: 'brochure', originele_naam: `fotos/${h}/${String(n).padStart(2, '0')}-p0${n}.jpg`, sha256: `${n}`.repeat(64).slice(0, 64), hoofdstuk: h, dubbel_van: dubbel, pagina: n });
  const up = (id: string, dubbel: string | null = null) => ({ id, soort: 'foto', herkomst: 'upload', originele_naam: `${id}.jpg`, dubbel_van: dubbel });
  const actief = [br(2, 'beschrijving', 'u-a'), br(1, 'beschrijving'), br(3, 'indeling'), up('u-a'), up('u-extra'), up('u-hero'), up('u-kopie', 'u-a')];
  const basis = fotoBasis(actief, 'u-hero', 'beschrijving');
  assert.deepEqual(basis.reeks.map((p) => [p.b.id, p.hoofdstuk, p.bron]), [['u-hero', 'beschrijving', 'openingsbeeld'], ['b1', 'beschrijving', 'brochure'], ['u-a', 'beschrijving', 'origineel'], ['b3', 'indeling', 'brochure']]);
  assert.deepEqual(basis.extra.map((x) => x.id), ['u-extra'], 'extra foto niet geplaatst; dubbelen niet als extra');
  const red = [
    { soort: 'foto', sleutel: 'u:u-extra', waarde: { hoofdstuk: 'indeling', positie: 0 } },
    { soort: 'foto', sleutel: `b:${'1'.repeat(64)}`, waarde: { hoofdstuk: null } },
    { soort: 'foto', sleutel: 'u:u-hero', waarde: { hoofdstuk: null } },
  ];
  const f = pasFotosToe(basis, ['beschrijving', 'indeling'], red, 'u-hero');
  assert.deepEqual(f.reeks.map((p) => [p.b.id, p.hoofdstuk]), [['u-hero', 'beschrijving'], ['u-a', 'beschrijving'], ['u-extra', 'indeling'], ['b3', 'indeling']]);
  assert.deepEqual(f.extra, []);
});
