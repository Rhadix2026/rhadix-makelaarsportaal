-- Publicatie van woningwebsites vanuit de studio.
--
-- publicatie: een publicatieversie van een GEACCEPTEERD concept. De generator bouwt opnieuw uit precies de
--   bevroren invoer van dat concept (woningmap met manifest en beelden); alleen wat bij publicatie hoort wijkt
--   af: het websiteadres (canonical), indexering, de omschrijving voor zoekmachines en de bevestigingsstatus
--   van de feiten. De gebouwde site wordt automatisch vergeleken met de goedgekeurde preview ('vergelijking').
--   Een versie is onveranderlijk; de bestanden staan per versie in de websitemap (STUDIO_WEBSITES), los van
--   de studio-opslag.
-- website: per project de versie die de webserver toont ('actief') en of de site openbaar is. Publiceren en
--   terugzetten = een andere versie actief maken. Elke wisseling staat ook in het besluitenlog.
-- verwerking.opdracht: de parameters van een verwerking (hier: welk concept en welke omschrijving).
-- Terugdraaien: db/terugdraaien/018_publicatie.sql.

ALTER TABLE verwerking DROP CONSTRAINT verwerking_soort_check;
ALTER TABLE verwerking ADD CONSTRAINT verwerking_soort_check
  CHECK (soort IN ('brochure-import', 'foto-indeling', 'kwaliteitscontrole', 'conceptgeneratie', 'publicatie'));
ALTER TABLE verwerking ADD COLUMN opdracht jsonb;
COMMENT ON COLUMN verwerking.opdracht IS 'Parameters van de verwerking (publicatie: concept en omschrijving)';

CREATE TABLE publicatie (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id        uuid NOT NULL REFERENCES project (id) ON DELETE CASCADE,
  kantoor_id        uuid NOT NULL REFERENCES kantoor (id),
  versie            int NOT NULL,
  concept_id        uuid NOT NULL REFERENCES concept (id),
  verwerking_id     uuid REFERENCES verwerking (id) ON DELETE SET NULL,
  domein            text,
  indexeren         boolean NOT NULL,
  publiceerbaar     boolean NOT NULL,
  redenen           jsonb NOT NULL DEFAULT '[]',
  map               text NOT NULL,
  omschrijving      text,
  build_vingerafdruk text NOT NULL,
  site_vingerafdruk text NOT NULL,
  generator_commit  text NOT NULL,
  vergelijking      jsonb NOT NULL,
  kwaliteit         jsonb,
  metingen          jsonb NOT NULL,
  controle_token    text NOT NULL UNIQUE CHECK (length(controle_token) >= 40),
  aangemaakt_door   uuid NOT NULL REFERENCES gebruiker (id),
  aangemaakt_op     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, versie)
);
COMMENT ON TABLE publicatie IS 'Publicatieversie van een geaccepteerd concept; onveranderlijk, bestanden in de websitemap';
CREATE INDEX publicatie_project ON publicatie (project_id);
ALTER TABLE publicatie ENABLE ROW LEVEL SECURITY;
ALTER TABLE publicatie FORCE ROW LEVEL SECURITY;
CREATE POLICY publicatie_lezen ON publicatie FOR SELECT TO studio_app USING (app.is_platformbeheer() OR kantoor_id IN (SELECT app.mijn_kantoren()));
CREATE POLICY publicatie_toevoegen ON publicatie FOR INSERT TO studio_app WITH CHECK (app.is_platformbeheer());
-- Geen UPDATE of DELETE: een publicatieversie wordt nooit gewijzigd of verwijderd.
GRANT SELECT, INSERT ON publicatie TO studio_app;
CREATE TRIGGER publicatie_kantoor BEFORE INSERT ON publicatie FOR EACH ROW EXECUTE FUNCTION app.kantoor_volgt_project();

CREATE TABLE website (
  project_id      uuid PRIMARY KEY REFERENCES project (id) ON DELETE CASCADE,
  kantoor_id      uuid NOT NULL REFERENCES kantoor (id),
  actief          uuid REFERENCES publicatie (id),
  actief_sinds    timestamptz,
  openbaar        boolean NOT NULL DEFAULT false,
  openbaar_sinds  timestamptz,
  gewijzigd_door  uuid NOT NULL REFERENCES gebruiker (id),
  gewijzigd_op    timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE website IS 'Per woning: de getoonde publicatieversie en of de website openbaar is (publiceren, terugzetten)';
ALTER TABLE website ENABLE ROW LEVEL SECURITY;
ALTER TABLE website FORCE ROW LEVEL SECURITY;
CREATE POLICY website_lezen ON website FOR SELECT TO studio_app USING (app.is_platformbeheer() OR kantoor_id IN (SELECT app.mijn_kantoren()));
CREATE POLICY website_toevoegen ON website FOR INSERT TO studio_app WITH CHECK (app.is_platformbeheer() AND gewijzigd_door = app.huidige_gebruiker());
CREATE POLICY website_wijzigen ON website FOR UPDATE TO studio_app USING (app.is_platformbeheer()) WITH CHECK (app.is_platformbeheer() AND gewijzigd_door = app.huidige_gebruiker());
GRANT SELECT, INSERT, UPDATE ON website TO studio_app;
CREATE TRIGGER website_kantoor BEFORE INSERT OR UPDATE ON website FOR EACH ROW EXECUTE FUNCTION app.kantoor_volgt_project();
-- De actieve versie hoort altijd bij dezelfde woning.
CREATE FUNCTION app.website_versie_van_project() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.actief IS NOT NULL AND NOT EXISTS (SELECT 1 FROM publicatie WHERE id = NEW.actief AND project_id = NEW.project_id) THEN
    RAISE EXCEPTION 'publicatieversie hoort niet bij deze woning' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER website_versie BEFORE INSERT OR UPDATE ON website FOR EACH ROW EXECUTE FUNCTION app.website_versie_van_project();
