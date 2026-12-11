#!/usr/bin/env bash
# Koppelt een domeinnaam aan een woningwebsite uit de studio (host-nginx). Als root op de portaalserver:
#
#   bash /root/mp-server/website-koppelen.sh <domein> <slug>                  # met het Cloudflare-origincertificaat
#   bash /root/mp-server/website-koppelen.sh <domein> <slug> --zelfondertekend   # alleen voor een technische proef
#
# <slug> = de korte naam van het studioproject (de map /srv/makelaarsportaal-websites/<slug>).
# Vooraf: het origincertificaat van het domein plaatsen met website-origincertificaat.sh <domein>.
# Maakt (eenmalig) een wachtwoord voor de afgeschermde fase: /root/websites-toegang/<domein>.txt (chmod 600).
# De website blijft afgeschermd tot de studio haar openbaar maakt. Idempotent; ongedaan maken: website-ontkoppelen.sh.
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "als root uitvoeren"; exit 1; }
DOMEIN="${1:-}"; SLUG="${2:-}"; MODUS="${3:-}"
[[ "$DOMEIN" =~ ^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$ ]] || { echo "ongeldig domein: '$DOMEIN'"; exit 1; }
[[ "$SLUG" =~ ^[a-z0-9]([a-z0-9-]*[a-z0-9])?$ ]] || { echo "ongeldige slug: '$SLUG'"; exit 1; }
HIER="$(cd "$(dirname "$0")" && pwd)"
WEB=/srv/makelaarsportaal-websites
[ -d "$WEB/$SLUG" ] || { echo "$WEB/$SLUG bestaat niet: maak eerst een publicatieversie in de studio"; exit 1; }
[ -e "$WEB/$SLUG/actief" ] || echo "let op: nog geen actieve versie (publiceer in de studio); tot dan antwoordt de site met 404"

CERT=/etc/ssl/websites/$DOMEIN
if [ "$MODUS" = "--zelfondertekend" ]; then
  [ -f "$CERT/origin.pem" ] || { install -d -m 700 "$CERT"; openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 30 \
    -subj "/CN=$DOMEIN" -addext "subjectAltName=DNS:$DOMEIN,DNS:www.$DOMEIN" -keyout "$CERT/origin.key" -out "$CERT/origin.pem" 2>/dev/null
    chmod 600 "$CERT/origin.key"; echo "zelfondertekend proefcertificaat gemaakt (30 dagen)"; }
fi
[ -f "$CERT/origin.pem" ] && [ -f "$CERT/origin.key" ] || { echo "geen certificaat in $CERT: eerst website-origincertificaat.sh $DOMEIN"; exit 1; }

# Gedeelde delen (idempotent).
install -m 644 "$HIER/nginx-websites-gedeeld.conf" /etc/nginx/conf.d/makelaarsportaal-websites.conf
install -d /etc/nginx/snippets && install -m 644 "$HIER/nginx-website-koppen.conf" /etc/nginx/snippets/makelaarsportaal-website-koppen.conf

# Wachtwoord voor de afgeschermde fase (eenmalig; wordt niet getoond).
install -d -m 750 -g www-data /etc/nginx/websites; install -d -m 700 /root/websites-toegang
if [ ! -f "/etc/nginx/websites/$DOMEIN.htpasswd" ]; then
  WW=$(openssl rand -base64 18 | tr -d '/+=' | cut -c1-20)
  printf 'controle:%s\n' "$(openssl passwd -apr1 "$WW")" > "/etc/nginx/websites/$DOMEIN.htpasswd"
  chown root:www-data "/etc/nginx/websites/$DOMEIN.htpasswd"; chmod 640 "/etc/nginx/websites/$DOMEIN.htpasswd"
  umask 077; printf 'https://%s/\ngebruiker: controle\nwachtwoord: %s\n' "$DOMEIN" "$WW" > "/root/websites-toegang/$DOMEIN.txt"; unset WW
  echo "toegang voor de afgeschermde fase: /root/websites-toegang/$DOMEIN.txt"
fi

CONF=/etc/nginx/sites-available/website-$DOMEIN
sed -e "s/{{DOMEIN}}/$DOMEIN/g" -e "s/{{SLUG}}/$SLUG/g" "$HIER/nginx-website.conf.sjabloon" > "$CONF.nieuw"
[ -f "$CONF" ] && cp "$CONF" "$CONF.vorige"
mv "$CONF.nieuw" "$CONF"
ln -sf "$CONF" "/etc/nginx/sites-enabled/website-$DOMEIN"
if nginx -t 2>/tmp/nginx-t.$$; then systemctl reload nginx; rm -f /tmp/nginx-t.$$; echo "gekoppeld: $DOMEIN → $WEB/$SLUG/actief (afgeschermd tot de studio haar openbaar maakt)"
else cat /tmp/nginx-t.$$; rm -f /tmp/nginx-t.$$; rm -f "/etc/nginx/sites-enabled/website-$DOMEIN"; [ -f "$CONF.vorige" ] && mv "$CONF.vorige" "$CONF" && ln -sf "$CONF" "/etc/nginx/sites-enabled/website-$DOMEIN"
  nginx -t && systemctl reload nginx; echo "NIET gekoppeld: nginx-configuratie ongeldig (vorige toestand hersteld)"; exit 1; fi
