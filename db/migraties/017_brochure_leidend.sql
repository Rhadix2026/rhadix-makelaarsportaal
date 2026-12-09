-- Brochure leidend: koppeling van brochurefoto's aan originelen en een redactielaag na de conceptgeneratie.
--
-- bestand.koppeling (alleen brochurefoto's): uitkomst van de uitsnede-tolerante vergelijking met de losse foto's
--   { origineel, score, tweede, oordeel: zeker|controle|geen, methode, uitsnede }. Een handmatig besluit staat
--   in het besluitenlog (onderwerp 'fotokoppeling', per sha256 van de brochurefoto) en overleeft een herimport.
--
-- redactie: wijzigingen van de productiestudio bovenop de brochure-inhoud. De brochure-inhoud zelf (import)
--   blijft ongewijzigd; bij elke export komt de redactie eroverheen. 'bron' bewaart de brochurewaarde op het
--   moment van de wijziging, zodat een latere herimport met een andere brochuretekst zichtbaar wordt in plaats
--   van de redactie stil te overschrijven. Een wijziging verdwijnt alleen door een bewuste handeling.
-- Terugdraaien: db/terugdraaien/017_brochure_leidend.sql.

ALTER TABLE bestand ADD COLUMN koppeling jsonb;
COMMENT ON COLUMN bestand.koppeling IS 'Brochurefoto: voorstel koppeling aan een origineel (uitsnede-tolerante vergelijking)';

CREATE TABLE redactie (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id  uuid NOT NULL REFERENCES project (id) ON DELETE CASCADE,
  kantoor_id  uuid NOT NULL REFERENCES kantoor (id),
  soort       text NOT NULL CHECK (soort IN ('tekst', 'foto', 'volgorde', 'onderdeel')),
  sleutel     text NOT NULL CHECK (length(sleutel) BETWEEN 1 AND 120),
  waarde      jsonb NOT NULL,
  bron        jsonb,
  door        uuid NOT NULL REFERENCES gebruiker (id),
  op          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, soort, sleutel)
);
COMMENT ON TABLE redactie IS 'Redactionele wijzigingen bovenop de brochure-inhoud; per hoofdstuk, foto, de volgorde of een extra onderdeel';
CREATE INDEX redactie_project ON redactie (project_id);
ALTER TABLE redactie ENABLE ROW LEVEL SECURITY;
ALTER TABLE redactie FORCE ROW LEVEL SECURITY;
CREATE POLICY redactie_lezen ON redactie FOR SELECT TO studio_app USING (app.is_platformbeheer() OR kantoor_id IN (SELECT app.mijn_kantoren()));
CREATE POLICY redactie_toevoegen ON redactie FOR INSERT TO studio_app WITH CHECK (app.is_platformbeheer() AND door = app.huidige_gebruiker());
CREATE POLICY redactie_wijzigen ON redactie FOR UPDATE TO studio_app USING (app.is_platformbeheer()) WITH CHECK (app.is_platformbeheer() AND door = app.huidige_gebruiker());
CREATE POLICY redactie_verwijderen ON redactie FOR DELETE TO studio_app USING (app.is_platformbeheer());
GRANT SELECT, INSERT, UPDATE, DELETE ON redactie TO studio_app;
CREATE TRIGGER redactie_kantoor BEFORE INSERT OR UPDATE ON redactie FOR EACH ROW EXECUTE FUNCTION app.kantoor_volgt_project();
