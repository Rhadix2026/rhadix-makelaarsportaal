# Verbeterpunten publicatieproces

Vastgelegd op 11-12-2026, na de oplevering van Erve Spölman. Dit is voor een volgende ontwikkelronde; nu niet uitvoeren.

**Aanleiding:** van goedgekeurd concept tot publicatieklare website kostte twee keer ongeveer twee uur. Doel: minder dan 15 minuten menselijke tijd, en alleen echte beslissingen.

| # | Knelpunt | Voorstel |
|---|---|---|
| 1 | Project onder het verkeerde (test)kantoor aangemaakt, waardoor verkeerde contactgegevens op de site kwamen | Bij de aanlevering de makelaar uit de brochure vergelijken met het gekozen kantoor. Bij een duidelijke afwijking blokkerend melden, met het voorstel *overzetten* (bestaat sinds migratie 019). |
| 2 | Kantoor in place hernoemd: alle testprojecten hangen nu onder Morskieft, en het portaalthema (gekoppeld aan de slug) viel weg | Kantoorthema koppelen op kantoor-id in plaats van op de slug. Testkantoor en echte kantoren gescheiden houden; het echte Morskieft-kantoor op een eigen Rhadix-organisatie. |
| 3 | Contactblok had twee generatorfouten die pas met echte kantoorgegevens zichtbaar werden: adres buiten de schaal, en een donker SVG-logo op een donker vlak (beide opgelost) | Visuele regressietest van het contactblok met verschillende kantoren (met en zonder adres, licht en donker logo, PNG en SVG). |
| 4 | Een wijziging van alleen de contactgegevens vraagt opnieuw een volledige conceptbeoordeling | Is de automatische vergelijking met het geaccepteerde concept alleen verschillend in het contactblok, dan volstaat één bevestiging "contactgegevens akkoord". |
| 5 | Kenmerken één voor één bevestigen; geen gebundeld overzicht | Scherm *Bevestigingen vóór publicatie*: publicatierechten, alle kenmerken en contactgegevens op één pagina, in één keer te bevestigen, met bron. |
| 6 | Na de bevestigingen moet de publicatieversie opnieuw worden gemaakt (±40 s) | "Openbaar maken" maakt zelf de laatste versie als de huidige niet publiceerbaar is, en vraagt dan in één stap om akkoord. |
| 7 | Cloudflare-origincertificaat is een handmatige stap (dashboard, plakken) | Cloudflare-API-token met beperkte rechten (zone DNS en certificaten), zodat DNS-records en het origincertificaat automatisch worden aangemaakt. Alternatief: Let's Encrypt via DNS-01. |
| 8 | Handelingen voor platformbeheer liepen via losse scripts in de container | Platformbeheer in de studio volledig via schermen. De schermen bestaan voor het grootste deel; scripts alleen voor noodgevallen. |
| 9 | Een websiteverschil tussen brochure en kantoor blijft als aandachtspunt terugkomen (morskieftmakelaar.nl tegenover detwentschemakelaar.nl) | Afwijking één keer als "bewust" kunnen markeren per kantoor. |
| 10 | De korte naam van het project bevat de oude kantoornaam (`rhadix-testmakelaars-…`) | Alleen intern, maar verwarrend. De websitemap koppelen aan het project-id of aan het domein. |
| 11 | Serverschijf 84 %: 68 GB oude images en 50 GB bouwcache | Automatisch opruimen na een geslaagde uitrol: de laatste 2 tags bewaren en de bouwcache beperken. |
| 12 | Dark mode: een donker logo (ook in de goedgekeurde preview) is op donkere achtergrond slecht leesbaar | Bij een donker logo in dark mode een lichte plaat tonen, of een lichte logovariant per kantoor vastleggen. |
| 13 | Het kantoorlogo kwam met rechten 0600 in de publicatieversie, waardoor nginx een 403 gaf (handmatig hersteld met chmod) | Bij het plaatsen van een publicatieversie alle bestanden leesbaar maken (0644/0755), en in de controle een bestand zonder leesrechten blokkerend melden. |
| 14 | In de afgeschermde fase cachete Cloudflare de beelden (public, immutable) en leverde ze daarna zonder wachtwoord uit; ook een 403 bleef een jaar in de cache | Opgelost in het vhost-sjabloon: afgeschermd `private, no-store`, en geen cachekop op foutmeldingen. Na het koppelen eenmalig de Cloudflare-cache legen. |
| 15 | Cloudflare *Email Obfuscation* herschrijft het mailadres in de pagina (werkt alleen met JavaScript; de site is niet meer bit-gelijk aan het concept) | In de DNS-instructie opnemen: Scrape Shield → Email Obfuscation uit. |
