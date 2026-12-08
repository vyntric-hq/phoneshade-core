#!/bin/sh
# Runs NanoMDM on the private network only. The Phone Shade API is the sole public entry
# point: it proxies /mdm after checking which phone is speaking, and it is the only caller
# of NanoMDM's command API (which sits behind NANOMDM_API_KEY as well).
set -eu
: "${DATABASE_URL:?}" "${NANOMDM_API_KEY:?}" "${NANOMDM_WEBHOOK_URL:?}" "${NANOMDM_WEBHOOK_HMAC_KEY:?}" "${MDM_DEVICE_CA_CERT_PEM:?}"

# The device CA certificate (public half only) that every phone's identity chains to.
case "$MDM_DEVICE_CA_CERT_PEM" in
  -----*) printf '%s\n' "$MDM_DEVICE_CA_CERT_PEM" > /tmp/device-ca.pem ;;
  *) printf '%s' "$MDM_DEVICE_CA_CERT_PEM" | base64 -d > /tmp/device-ca.pem ;;
esac

# lib/pq doesn't understand channel_binding; Neon accepts the connection without it.
DSN=$(printf '%s' "$DATABASE_URL" | sed -e 's/[?&]channel_binding=[^&]*//')

exec nanomdm \
  -listen ":${PORT:-9000}" \
  -ca /tmp/device-ca.pem \
  -storage pgsql -storage-dsn "$DSN" \
  -api "$NANOMDM_API_KEY" \
  -webhook-url "$NANOMDM_WEBHOOK_URL" \
  -webhook-hmac-key "$NANOMDM_WEBHOOK_HMAC_KEY"
