# Publicatie van woningwebsites

Vanaf migratie 018. Een woningwebsite wordt gepubliceerd vanuit de studio, met de bestaande generator.
Er is geen aparte applicatie of repository per woning.

## Principe

1. **Een geaccepteerd concept is de goedgekeurde basis.**
   - Inhoud wijzigen gaat altijd via de redactie, daarna een nieuw concept en daarna een beoordeling.
   - De publicatiestap wijzigt geen tekst, foto, hoofdstuk of navigatie.
2. **Een publicatieversie** (`p1`, `p2`, …) bouwt de generator opnieuw uit precies de bevroren invoer van dat concept: de woningmap met het manifest en de beelden.
   - Alleen deze onderdelen wijken af:
     - het websiteadres (canonical, og:url, sitemap);
     - de indexering (robots-meta, robots.txt);
     - de omschrijving voor zoekmachines (meta description en og:description: standaard de eerste zinnen van de brochuretekst, letterlijk);
     - de bevestigingsstatus van de kenmerken.
   - Het resultaat wordt **automatisch vergeleken met de goedgekeurde preview**. Alle andere bestanden moeten bit-voor-bit gelijk zijn. Elk ander verschil maakt de versie niet publiceerbaar.
   - Een versie is onveranderlijk. De bestanden staan in de websitemap, los van de studio-opslag.
3. **Publiceren** maakt een versie actief: de webserver toont `…/<slug>/actief`.
   - **Terugzetten** maakt een eerdere versie weer actief.
   - De wissel is atomair: één symlink wordt vervangen, zonder herstart of downtime.
   - Elke wissel staat in het besluitenlog en de audit.
4. **Openbaar maken** gebeurt pas na uitdrukkelijk akkoord, met de knop "Website openbaar maken". Daarbij wordt vastgelegd op wiens akkoord.
   - Tot dan vraagt de webserver een wachtwoord en staat `X-Robots-Tag: noindex, nofollow` aan.
   - De studio zet daarvoor het bestand `…/<slug>/openbaar`.
   - Bij een openbare site kunnen alleen publiceerbare versies voor het vastgelegde domein actief worden.

**Publiceerbaar** betekent dat alle onderstaande voorwaarden gelden. De studio toont per versie wat er nog ontbreekt.
- definitief domein vastgelegd;
- publicatierechten bevestigd;
- alle kenmerken bevestigd (de generator weigert onbevestigde feiten op een te indexeren site);
- adres compleet;
- gelijk aan de preview;
- 0 blokkerende kwaliteitsmeldingen.

Zonder die voorwaarden ontstaat een **proefversie** (niet indexeren, tijdelijk adres). Die is bruikbaar voor de eindcontrole en de technische proef, zolang de website niet openbaar is.

## Beheer in de studio

Het scherm *Publicatie* staat op `#/projecten/<id>/publicatie` en is te bereiken via het conceptscherm. Wijzigen kan alleen platformbeheer; het eigen kantoor kan meekijken.

| Handeling | Waar |
|---|---|
| Teksten, foto's en hoofdstukken wijzigen | Redactie |
| Nieuwe preview | Concept: nieuwe conceptversie, daarna beoordelen en accepteren |
| Publicatieversie maken | Publicatie: "Publicatieversie maken" (±1–2 min) |
| Eindcontrole | Publicatie: "Eindcontrole ↗". Afgeschermd zoals de preview: inloggen, eigen kantoor of platform |
| Publiceren | Publicatie: "Publiceren" bij de versie |
| Terugzetten | Publicatie: "Terugzetten" bij een eerdere versie |
| Openbaar maken of weer afschermen | Publicatie: knop bij Status, met motivering |

Handmatige wijzigingen gaan niet verloren:
- De redactielaag (migratie 017) blijft bij elke nieuwe generatie bestaan.
- Een publicatieversie neemt het concept ongewijzigd over.
- Zijn de gegevens na het concept gewijzigd, dan weigert de publicatie. Eerst moet er een nieuw concept komen.

## Technische inrichting (makelaarsportaal-server, 2.31.128.220)

```
bezoeker ──https──▶ Cloudflare (proxy, TLS, cache) ──443──▶ host-nginx (origincertificaat van het domein)
                                                         └─ root /srv/makelaarsportaal-websites/<slug>/actief
studio (api/verwerker) ──schrijft──▶ /srv/makelaarsportaal-websites/<slug>/versies/pN, actief → versies/pN, openbaar
```

**Websitemap** `/srv/makelaarsportaal-websites` (eigenaar `portaal`, uid 1000)
- In de containers is die gekoppeld als `/srv/websites` (`MP_WEBSITES`, standaard deze map).
- De map valt onder de dagelijkse restic-back-up (`back-up.sh`).

**Gescheiden configuratie per website**
- `/etc/nginx/sites-available/website-<domein>`, gemaakt uit `deploy/server/nginx-website.conf.sjabloon`;
- `/etc/ssl/websites/<domein>/` met het origincertificaat;
- `/etc/nginx/websites/<domein>.htpasswd` met het wachtwoord voor de afgeschermde fase. Het leesbare wachtwoord staat alleen in `/root/websites-toegang/<domein>.txt` (600);
- eigen logbestanden: `/var/log/nginx/website-<domein>.*`.

**Gedeeld**
- `/etc/nginx/conf.d/makelaarsportaal-websites.conf`: de cache-map;
- `/etc/nginx/snippets/makelaarsportaal-website-koppen.conf`: de beveiligingskoppen.

**Caching**

| Bestand | Cache-Control | Toelichting |
|---|---|---|
| Pagina, robots, sitemap | `no-cache` | Altijd valideren met ETag, zodat een (her)publicatie direct zichtbaar is |
| Beelden met een versiekenmerk (`?v=<hash>`) | `max-age=31536000, immutable` | Een nieuw beeld krijgt een nieuw kenmerk |
| Bestanden zonder kenmerk | 1 dag | Lettertypes, og-beeld, favicon |

- Gzip voor css, svg, xml en js.
- De generator levert responsieve WebP/JPEG in 720, 1400 en 2400 px met `srcset`/`sizes`, `loading="lazy"` en `decoding="async"` (alle beelden behalve het openingsbeeld), plus een preload van het openingsbeeld.

**Beveiliging**
- **Content-Security-Policy:** alleen eigen herkomst. Inline stijl en script zijn toegestaan, want de generator levert één zelfstandige pagina. Verder `frame-ancestors 'none'` en `form-action 'self'`.
- **Overige koppen:** `nosniff`, `Referrer-Policy`, `Permissions-Policy`, `COOP`.
- **HSTS:** pas als de site openbaar is.
- **Bereikbaarheid:** alleen via Cloudflare, want de firewall laat 443 alleen voor de Cloudflare-reeksen door. Onbekende hostnamen weigert de server bij de TLS-handshake.
- **Inhoud:** statisch; geen formulieren, cookies of externe bronnen.

**Impact op de rest**
- Er draait geen extra container.
- De websites lezen alleen bestanden. Ze raken de studio, de database en de andere apps niet.
- Een herstart of terugrol van de studio laat de getoonde website ongemoeid.

## DNS-records zodra de domeinnaam bekend is

De server neemt alleen verkeer via Cloudflare aan, dus de domeinnaam moet in **Cloudflare** beheerd worden. Dat is dezelfde werkwijze als bij beusemkolkweg16.nl: de nameservers bij de registrar wijzen naar Cloudflare.

| Type | Naam | Inhoud | Proxy |
|---|---|---|---|
| A | `@` (het domein zelf) | `2.31.128.220` | **Proxied** (oranje wolk) |
| CNAME | `www` | `<domein>` | **Proxied** |

Geen AAAA-record: de server neemt op IPv6 geen 443 aan. Bezoekers krijgen via Cloudflare toch IPv6.

Aanbevolen als het domein geen e-mail verstuurt (voorkomt misbruik van het domein voor phishing):

| Type | Naam | Inhoud |
|---|---|---|
| TXT | `@` | `v=spf1 -all` |
| TXT | `_dmarc` | `v=DMARC1; p=reject;` |

**Cloudflare-instellingen voor de zone**
- **SSL/TLS:** modus **Full (strict)**.
- **Edge Certificates:**
  - Always Use HTTPS **aan**;
  - Minimum TLS **1.2**.
- **Origin Server:** Create Certificate voor `<domein>` en `*.<domein>`, RSA of ECC, 15 jaar. Plaats het met `website-origincertificaat.sh` (zie hieronder).

## Procedure tot definitieve publicatie

Na het beschikbaar komen van de domeinnaam zijn alleen deze stappen nog nodig.

1. **Domeinnaam koppelen**
   1. Domein in Cloudflare, met de records hierboven. Gebruiker; ±10 minuten plus de NS-wissel bij de registrar.
   2. Origincertificaat maken in Cloudflare en plaatsen:
      `ssh -t root@2.31.128.220 'bash /root/mp-server/website-origincertificaat.sh <domein>'`
   3. Koppelen:
      `ssh root@2.31.128.220 'bash /root/mp-server/website-koppelen.sh <domein> <slug>'`
   4. In de studio:
      - *Beoordeling → websiteadres* = `<domein>`;
      - publicatierechten bevestigen;
      - de kenmerken laten bevestigen;
      - *Publicatie → Publicatieversie maken*;
      - eindcontrole;
      - *Publiceren*.
2. **DNS configureren**: zie hierboven.
3. **HTTPS activeren**: Full (strict) en het origincertificaat. Controle met `curl -sI https://<domein>/` geeft `401` (afgeschermd) via Cloudflare.
4. **Definitieve bereikbaarheidscontrole**:
   - met het wachtwoord uit `/root/websites-toegang/<domein>.txt`;
   - pagina, navigatie, beelden, www → domein, http → https;
   - koppen en certificaat;
   - mobiel.
5. **Publicatie na akkoord**: *Publicatie → Website openbaar maken*, met de naam van wie akkoord gaf. Daarna:
   - `401` verdwijnt;
   - HSTS gaat aan;
   - `robots.txt` staat indexering toe met een sitemap.

**Terug** kan op twee manieren:
- *Website afschermen* in de studio (direct);
- *Terugzetten* naar een eerdere versie;
- uiterste noodgreep: `website-ontkoppelen.sh <domein>`.

## Project overzetten naar een ander makelaarskantoor

Vanaf migratie 019. Is een project onder het verkeerde kantoor aangemaakt (bijvoorbeeld een testkantoor), dan kan het worden overgezet zonder het opnieuw aan te maken.

**Waar:** projectpagina, kaart *Makelaarskantoor en contactgegevens* → *Overzetten*. Alleen platformbeheer; een reden is verplicht.

**Wat blijft behouden**
- aanlevering, teksten, foto's en gegevens;
- besluiten en redactie;
- concepten, publicatieversies en de website;
- de korte naam en daarmee de websitemap.

**Wat verandert**
- Alle rijen gaan mee naar het nieuwe kantoor, in één transactie (`app.zet_project_over`).
- Het oude kantoor verliest de toegang; het nieuwe krijgt die.

**Vormgeving**
- Ook zonder overzetten kan platformbeheer de goedgekeurde vormgeving vastzetten of weer laten volgen. Gebruik dit bijvoorbeeld als het kantoor later een eigen huisstijl krijgt (logo met merkkleur) terwijl een goedgekeurde site ongewijzigd moet blijven. Dat gaat via de projectpagina, of met `PUT /api/projecten/:id/vormgeving`.
- Standaard wordt de goedgekeurde vormgeving vastgezet (`project.vormgeving`, uit het nieuwste geaccepteerde concept). Een eigen merkkleur van het nieuwe kantoor verandert de goedgekeurde site dus niet.
- Wie de huisstijl van het kantoor wél wil volgen, zet het vinkje *Goedgekeurde vormgeving behouden* uit.

**Contactgegevens en logo**
- Die komen bij de volgende conceptgeneratie automatisch van het nieuwe kantoor; de kantoorregistratie is leidend.
- Zonder kantoorlogo wordt het logo uit de brochure gebruikt.
- De kaart toont de kantoorgegevens naast die uit de brochure (controlebron) en meldt afwijkingen.

**Daarna**
1. Snelle beoordeling (de vrijgave vervalt, omdat de kantoorgegevens meetellen).
2. Nieuw concept.
3. Beoordelen en accepteren.
4. Nieuwe publicatieversie.
