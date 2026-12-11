-- Een bestaand woningproject overzetten naar een ander makelaarskantoor (bijvoorbeeld: per abuis onder een
-- testkantoor aangemaakt). Alles blijft behouden: bestanden, gegevens, besluiten, concepten, redactie,
-- publicaties en de website. Alleen het kantoor (en daarmee wie het project ziet) verandert.
--
-- project.vormgeving: vastgezette vormgeving van de woningwebsite. Zonder dit veld volgt de huisstijl het kantoor
--   (merkkleur); bij het overzetten wordt de goedgekeurde vormgeving vastgezet, zodat een ander kantoor de
--   kleuren van een goedgekeurde site niet ongemerkt verandert. Contactgegevens en logo volgen wél het kantoor.
--   { vast: true, huisstijl: <huisstijl van de export> | null (= kleuren van het presentatieprofiel), bron, op, door }
-- app.zet_project_over(): één transactie over alle tabellen met project_id en kantoor_id. Nodig als eigenaar,
--   omdat concepten, publicaties en het besluitenlog voor de app-rol bewust niet te wijzigen zijn.
-- Terugdraaien: db/terugdraaien/019_project_overzetten.sql.

ALTER TABLE project ADD COLUMN vormgeving jsonb;
COMMENT ON COLUMN project.vormgeving IS 'Vastgezette vormgeving (huisstijl) van de woningwebsite; leeg = volgt het kantoor';

CREATE FUNCTION app.zet_project_over(p uuid, naar uuid) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE t text;
BEGIN
  IF NOT app.is_platformbeheer() THEN
    RAISE EXCEPTION 'overzetten naar een ander kantoor is voorbehouden aan platformbeheer' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM kantoor WHERE id = naar AND status = 'actief') THEN
    RAISE EXCEPTION 'onbekend of inactief kantoor' USING ERRCODE = '23503';
  END IF;
  UPDATE project SET kantoor_id = naar, gewijzigd_op = now() WHERE id = p;
  IF NOT FOUND THEN RAISE EXCEPTION 'onbekend project' USING ERRCODE = '23503'; END IF;
  -- Eerst het project, dan de rest: de controle 'kantoor volgt project' blijft zo overal kloppen.
  FOREACH t IN ARRAY ARRAY['aanlevering', 'activiteit', 'besluit', 'bestand', 'concept', 'gegeven', 'publicatie', 'redactie', 'verbeterpunt', 'verwerking', 'website'] LOOP
    EXECUTE format('UPDATE %I SET kantoor_id = $1 WHERE project_id = $2 AND kantoor_id IS DISTINCT FROM $1', t) USING naar, p;
  END LOOP;
END $$;
REVOKE ALL ON FUNCTION app.zet_project_over(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.zet_project_over(uuid, uuid) TO studio_app;
