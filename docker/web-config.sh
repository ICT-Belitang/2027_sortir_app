#!/bin/sh
# Runs from /docker-entrypoint.d before nginx starts (ICT-17, ICT-18).
#  1. config.js: the runtime config the web app reads, so one image serves staging and
#     production. Only the Clerk *publishable* key goes here: it is public by design.
#  2. csp.conf: the Content-Security-Policy header nginx sends with the app. Clerk's
#     Frontend API host differs per Clerk instance; it is encoded in the publishable key.
# CONFIG_JS and CSP_CONF can be pointed elsewhere to try the script outside the image.
set -eu

config_js="${CONFIG_JS:-/usr/share/nginx/html/config.js}"
csp_conf="${CSP_CONF:-/etc/nginx/snippets/csp.conf}"
key="${CLERK_PUBLISHABLE_KEY:-}"
mkdir -p "$(dirname "$csp_conf")"

# Clerk's needs (clerk.com/docs, "Configure CSP headers"); 'self' covers our own files
# and /api. No 'unsafe-inline' for scripts: the app has no inline script.
csp() {
  fapi="$1"
  printf '%s' "default-src 'self'; " \
    "script-src 'self' $fapi https://challenges.cloudflare.com https://*.protect.clerk.com; " \
    "connect-src 'self' $fapi https://*.protect.clerk.com:* https://clerk-telemetry.com https://*.clerk-telemetry.com; " \
    "img-src 'self' https://img.clerk.com data:; " \
    "style-src 'self' 'unsafe-inline'; " \
    "worker-src 'self' blob:; " \
    "frame-src https://challenges.cloudflare.com https://*.protect.clerk.com; " \
    "font-src 'self' data:; " \
    "object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'"
}

if [ -z "$key" ]; then
  # Local compose without a runtime key: the bundle's key is unknown here, so allow any
  # HTTPS Clerk host. Servers always set the key (deploy/compose.yml requires it).
  echo "web-config: CLERK_PUBLISHABLE_KEY not set, using the key built into the bundle"
  printf 'add_header Content-Security-Policy "%s" always;\n' "$(csp https:)" >"$csp_conf"
  exit 0
fi

# Refuse anything that is not a publishable key, so nothing odd lands in a script.
if ! printf '%s' "$key" | grep -Eq '^pk_(test|live)_[A-Za-z0-9+/=$._-]+$'; then
  echo "web-config: CLERK_PUBLISHABLE_KEY is not a Clerk publishable key" >&2
  exit 1
fi

# pk_<env>_<base64 of "<frontend-api-host>$">
encoded="${key#pk_*_}"
while [ $((${#encoded} % 4)) -ne 0 ]; do encoded="$encoded="; done # padding may be left off
fapi=$(printf '%s' "$encoded" | base64 -d 2>/dev/null | tr -d '$\n') || fapi=""
if ! printf '%s' "$fapi" | grep -Eq '^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$'; then
  echo "web-config: cannot read the Clerk Frontend API host from the key" >&2
  exit 1
fi

printf 'window.__TURUS_CONFIG__ = { clerkPublishableKey: "%s" };\n' "$key" >"$config_js"
printf 'add_header Content-Security-Policy "%s" always;\n' "$(csp "https://$fapi")" >"$csp_conf"
echo "web-config: wrote config.js and csp.conf (${key%%_*}_$(printf '%s' "$key" | cut -d_ -f2), Clerk host $fapi)"
