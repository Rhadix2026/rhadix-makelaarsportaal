-- Terugdraaien van migratie 017 (brochure leidend). Uitvoeren als eigenaar van de database, in één transactie:
--   psql -v ON_ERROR_STOP=1 -1 -f db/terugdraaien/017_brochure_leidend.sql
-- Verwijdert de redactielaag en de koppelvoorstellen. Uploads, brochurebeelden, gegevens, besluiten
-- (ook 'fotokoppeling') en concepten blijven ongewijzigd; na opnieuw migreren en verwerken komen de
-- koppelvoorstellen terug, de redactie niet (maak vooraf een back-up als die bewaard moet blijven).
DROP TABLE redactie;
ALTER TABLE bestand DROP COLUMN koppeling;
DELETE FROM schema_migratie WHERE naam = '017_brochure_leidend.sql';
