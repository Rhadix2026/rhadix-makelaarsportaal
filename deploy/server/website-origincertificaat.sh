#!/usr/bin/env bash
# Plaatst het Cloudflare-origincertificaat van een woningwebsite (zone van die domeinnaam) op de server.
# Interactief, als root, door de beheerder zelf:
#
#   ssh -t root@<ip> 'bash /root/mp-server/website-origincertificaat.sh <domein>'
#
# Het certificaat is niet geheim (wordt zichtbaar geplakt); de privésleutel wordt verborgen
# geplakt (geen echo) en alleen naar /etc/ssl/websites/<domein>/origin.key geschreven (chmod 600).
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "als root uitvoeren"; exit 1; }
DOMEIN="${1:-}"; [[ "$DOMEIN" =~ ^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$ ]] || { echo "gebruik: $0 <domein>"; exit 1; }
D=/etc/ssl/websites/$DOMEIN; install -d -m 700 "$D"
lees_pem() { local regel uit=""; while IFS= read -r regel; do uit+="$regel"$'\n'; [[ "$regel" == "-----END "* ]] && break; done; printf '%s' "$uit"; }

echo "Plak het Origin Certificate (van -----BEGIN CERTIFICATE----- t/m -----END CERTIFICATE-----):"
CERT=$(lees_pem)
echo "Plak nu de Private key (verborgen; eindigt na de regel -----END PRIVATE KEY-----):"
stty -echo; trap 'stty echo' EXIT; KEY=$(lees_pem); stty echo; echo
printf '%s\n' "$CERT" | openssl x509 -noout 2>/dev/null || { echo "certificaat is niet geldig"; exit 1; }
printf '%s\n' "$KEY" | openssl pkey -noout 2>/dev/null || { echo "privésleutel is niet geldig"; exit 1; }
[ "$(printf '%s\n' "$CERT" | openssl x509 -noout -pubkey | sha256sum)" = "$(printf '%s\n' "$KEY" | openssl pkey -pubout | sha256sum)" ] \
  || { echo "certificaat en sleutel horen niet bij elkaar"; exit 1; }
umask 077
printf '%s\n' "$CERT" > "$D/origin.pem"; printf '%s\n' "$KEY" > "$D/origin.key"; unset KEY
chmod 644 "$D/origin.pem"; chmod 600 "$D/origin.key"
printf '%s\n' "$CERT" | openssl x509 -noout -subject -enddate -ext subjectAltName

printf '%s\n' "$CERT" | openssl x509 -noout -checkhost "$DOMEIN" | grep -q 'does match' || echo "LET OP: het certificaat dekt $DOMEIN niet"
if [ -e "/etc/nginx/sites-enabled/website-$DOMEIN" ]; then nginx -t && systemctl reload nginx && echo "geplaatst in $D en actief (website was al gekoppeld)"
else echo "geplaatst in $D; koppel nu met: bash $(dirname "$0")/website-koppelen.sh $DOMEIN <slug>"; fi
