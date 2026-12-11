-- Terugdraaien van migratie 018 (publicatie). Uitvoeren als eigenaar van de database, in één transactie:
--   psql -v ON_ERROR_STOP=1 -1 -f db/terugdraaien/018_publicatie.sql
-- Verwijdert de registratie van publicatieversies en de websitestatus. De bestanden in de websitemap,
-- de concepten, besluiten (ook 'publicatie …') en de rest van de studio blijven ongewijzigd. Een
-- openbare website blijft bereikbaar zolang de webserver de map toont (zie deploy/server/website-koppelen.sh).
-- Verwerkingen van de soort 'publicatie' worden verwijderd (anders past de oude controle niet).
DROP TABLE website;
DROP TABLE publicatie;
DROP FUNCTION app.website_versie_van_project();
DELETE FROM verwerking WHERE soort = 'publicatie';
ALTER TABLE verwerking DROP COLUMN opdracht;
ALTER TABLE verwerking DROP CONSTRAINT verwerking_soort_check;
ALTER TABLE verwerking ADD CONSTRAINT verwerking_soort_check
  CHECK (soort IN ('brochure-import', 'foto-indeling', 'kwaliteitscontrole', 'conceptgeneratie'));
DELETE FROM schema_migratie WHERE naam = '018_publicatie.sql';
