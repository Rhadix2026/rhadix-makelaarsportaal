-- Terugdraaien van migratie 019 (project overzetten). Uitvoeren als eigenaar van de database, in één transactie:
--   psql -v ON_ERROR_STOP=1 -1 -f db/terugdraaien/019_project_overzetten.sql
-- Een al uitgevoerde overzetting blijft staan (het project blijft bij het nieuwe kantoor); alleen de functie en de
-- vastgezette vormgeving verdwijnen. Daarna volgt de huisstijl weer het kantoor.
DROP FUNCTION app.zet_project_over(uuid, uuid);
ALTER TABLE project DROP COLUMN vormgeving;
DELETE FROM schema_migratie WHERE naam = '019_project_overzetten.sql';
