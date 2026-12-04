#!/bin/sh
# Runs from /docker-entrypoint.d before nginx starts (ICT-17).
# Writes the runtime config the web app reads, so one image serves staging and
# production. Only the Clerk *publishable* key goes here: it is public by design.
set -eu

target=/usr/share/nginx/html/config.js
key="${CLERK_PUBLISHABLE_KEY:-}"

if [ -z "$key" ]; then
  echo "web-config: CLERK_PUBLISHABLE_KEY not set, using the key built into the bundle"
  exit 0
fi

# Refuse anything that is not a publishable key, so nothing odd lands in a script.
if ! printf '%s' "$key" | grep -Eq '^pk_(test|live)_[A-Za-z0-9+/=$._-]+$'; then
  echo "web-config: CLERK_PUBLISHABLE_KEY is not a Clerk publishable key" >&2
  exit 1
fi

printf 'window.__TURUS_CONFIG__ = { clerkPublishableKey: "%s" };\n' "$key" > "$target"
echo "web-config: wrote config.js (${key%%_*}_$(printf '%s' "$key" | cut -d_ -f2)_...)"
