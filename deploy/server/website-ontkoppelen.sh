#!/usr/bin/env bash
# Haalt de koppeling van een domein weg (de website is dan niet meer bereikbaar op deze server).
# De bestanden in de websitemap, het certificaat en het wachtwoord blijven staan. Als root:
#   bash /root/mp-server/website-ontkoppelen.sh <domein> [--alles]   # --alles: ook certificaat en wachtwoord weg
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "als root uitvoeren"; exit 1; }
DOMEIN="${1:-}"
[[ "$DOMEIN" =~ ^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$ ]] || { echo "ongeldig domein"; exit 1; }
rm -f "/etc/nginx/sites-enabled/website-$DOMEIN" "/etc/nginx/sites-available/website-$DOMEIN" "/etc/nginx/sites-available/website-$DOMEIN.vorige"
if [ "${2:-}" = "--alles" ]; then rm -rf "/etc/ssl/websites/$DOMEIN"; rm -f "/etc/nginx/websites/$DOMEIN.htpasswd" "/root/websites-toegang/$DOMEIN.txt"; fi
nginx -t && systemctl reload nginx && echo "ontkoppeld: $DOMEIN"
