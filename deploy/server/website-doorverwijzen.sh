#!/usr/bin/env bash
# Zet een oude domeinnaam van een woningwebsite om naar een permanente doorverwijzing (301) naar de nieuwe.
# Als root op de portaalserver, pas NADAT de nieuwe domeinnaam volledig werkt:
#
#   bash /root/mp-server/website-doorverwijzen.sh <oud-domein> <nieuw-domein>
#
# Bewaart de vorige vhost als <vhost>.voor-doorverwijzing; bij een fout in de configuratie gaat die terug.
# Terugdraaien (oude domein weer de website laten tonen): website-koppelen.sh <oud-domein> <slug>.
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "als root uitvoeren"; exit 1; }
OUD="${1:-}"; NIEUW="${2:-}"
RE='^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$'
[[ "$OUD" =~ $RE ]] && [[ "$NIEUW" =~ $RE ]] && [ "$OUD" != "$NIEUW" ] || { echo "gebruik: website-doorverwijzen.sh <oud-domein> <nieuw-domein>"; exit 1; }
HIER="$(cd "$(dirname "$0")" && pwd)"
CONF=/etc/nginx/sites-available/website-$OUD
[ -f "/etc/ssl/websites/$OUD/origin.pem" ] || { echo "geen certificaat voor $OUD"; exit 1; }
[ -f "/etc/nginx/sites-enabled/website-$NIEUW" ] || { echo "$NIEUW is nog niet gekoppeld: eerst website-koppelen.sh"; exit 1; }
[ -f "$CONF" ] && cp "$CONF" "$CONF.voor-doorverwijzing"
sed -e "s/{{OUD}}/$OUD/g" -e "s/{{NIEUW}}/$NIEUW/g" "$HIER/nginx-website-doorverwijzing.conf.sjabloon" > "$CONF.nieuw"
mv "$CONF.nieuw" "$CONF"; ln -sf "$CONF" "/etc/nginx/sites-enabled/website-$OUD"
if nginx -t 2>/tmp/nginx-t.$$; then systemctl reload nginx; rm -f /tmp/nginx-t.$$; echo "doorverwijzing actief: $OUD (en www) → https://$NIEUW"
else cat /tmp/nginx-t.$$; rm -f /tmp/nginx-t.$$; [ -f "$CONF.voor-doorverwijzing" ] && mv "$CONF.voor-doorverwijzing" "$CONF"; nginx -t && systemctl reload nginx; exit 1; fi
