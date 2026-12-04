#!/bin/sh
# Deploy one image tag (ICT-17).
#   ./deploy.sh sha-1a2b3c4     deploy that build of main
#   ./deploy.sh --rollback      go back to the tag that ran before the last deploy
#
# Steps: back up the database (the new api may migrate it), pull, restart, wait for
# health, check the public URL. If the new version does not come up healthy, the
# previous tag is started again. A migration is not undone by that: restore the
# backup taken here if the old version cannot run on the new schema (README).
set -eu
cd "$(dirname "$0")"

env_get() { sed -n "s/^$1=//p" .env | tail -n 1 | tr -d '\r'; }
env_set() {
  if grep -q "^$1=" .env; then sed -i "s|^$1=.*|$1=$2|" .env; else echo "$1=$2" >>.env; fi
}

[ -f .env ] || { echo "deploy: .env missing (cp .env.example .env)" >&2; exit 1; }

current=$(env_get IMAGE_TAG)
if [ "${1:-}" = "--rollback" ]; then
  tag=$(tail -n 1 .deploy-history 2>/dev/null | cut -d' ' -f2)
  [ -n "$tag" ] || { echo "deploy: no previous tag in .deploy-history" >&2; exit 1; }
else
  tag="${1:?usage: ./deploy.sh <image-tag> | --rollback}"
fi
case "$tag" in
  sha-[0-9a-f]* | v[0-9]*) ;;
  *) echo "deploy: unexpected tag '$tag' (want sha-<commit> or v<version>)" >&2; exit 1 ;;
esac

# Chained with &&: inside `if up ...` the shell ignores set -e.
up() {
  env_set IMAGE_TAG "$1" &&
    docker compose pull --quiet api web &&
    docker compose up --detach --remove-orphans --wait --wait-timeout 240
}

if [ -n "$current" ] && docker compose ps --status running --quiet db | grep -q .; then
  echo "deploy: backing up the database first"
  ./backup.sh
fi

echo "deploy: ${current:-<none>} -> $tag"
if up "$tag"; then
  domain=$(env_get SITE_DOMAIN)
  curl -fsS --retry 5 --retry-delay 3 --retry-all-errors "https://$domain/health/ready" >/dev/null
  [ -n "$current" ] && [ "$current" != "$tag" ] && echo "$(date -u +%FT%TZ) $current -> $tag" >>.deploy-history
  docker image prune --force >/dev/null
  echo "deploy: $tag is live on https://$domain"
else
  echo "deploy: $tag did not become healthy" >&2
  docker compose logs --no-color --tail 80 api web >&2 || true
  if [ -n "$current" ] && [ "$current" != "$tag" ]; then
    echo "deploy: starting $current again" >&2
    up "$current"
  fi
  exit 1
fi
