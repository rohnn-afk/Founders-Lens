#!/usr/bin/env bash
# Opt-in. Requires a Linux Docker engine, Buildx, jq and an available loopback port.
set -euo pipefail
source "$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)/scripts/deployment/publish-staging-image.sh"

work=$(mktemp -d)
name="fl-release-test-$(basename "$work" | tr '[:upper:]' '[:lower:]' | tr -cd 'a-z0-9')"
registry_id=
refs=()
cleanup() {
  if [[ -n "$registry_id" ]]; then docker rm -fv "$registry_id" >/dev/null; fi
  if (( ${#refs[@]} )); then docker image rm "${refs[@]}" >/dev/null 2>&1 || true; fi
  rm -rf -- "$work"
}
trap cleanup EXIT
cd "$work"
mkdir release registry-errors
# The functions write only registry error diagnostics here; Docker keeps its normal local context.
release_scratch="$work/registry-errors"
GITHUB_SHA=1111111111111111111111111111111111111111
registry_id=$(docker run -d --name "$name" -p 127.0.0.1::5000 \
  registry:3@sha256:82f6ff4a7f982960c8aa51617fea3aabc485df6e55cce80d22deb1de36f1bc3c)
port=$(docker port "$registry_id" 5000/tcp | tr -d '\r')
for ((i=0; i<30; i++)); do
  if curl --fail --silent "http://$port/v2/" >/dev/null; then break; fi
  sleep 1
done
curl --fail --silent "http://$port/v2/" >/dev/null

reject() {
  local expected="$1"
  shift
  if ( "$@" ) > rejected.log 2>&1; then fail "Expected rejection: $expected"; fi
  grep -F "$expected" rejected.log || { cat rejected.log >&2; fail "Wrong rejection for $expected"; }
}

for service in api web; do
  repo="$port/$name-$service"
  local_tag="$name-$service:tested"
  refs+=("$local_tag" "$repo:$GITHUB_SHA")
  printf '%s\n' 'FROM scratch' 'COPY payload /payload' > Dockerfile
  printf '%s\n' "$service" > payload
  docker build --platform linux/amd64 --label "org.opencontainers.image.revision=$GITHUB_SHA" --tag "$local_tag" .
  docker save --output "release/$service.tar" "$local_tag"
  sha256sum "release/$service.tar" | cut -d ' ' -f 1 > "release/$service.tar.sha256"
  tested_config=$(archive_config "release/$service.tar")
  printf '%s engine ID %s, archive config %s\n' "$service" "$(docker image inspect --format '{{.Id}}' "$local_tag")" "$tested_config"
  docker image rm "$local_tag" >/dev/null
  cp "release/$service.tar" original.tar
  printf 'tampered' >> "release/$service.tar"
  reject "$service tested archive mismatch" load_tested_image "$service" "$local_tag"
  mv original.tar "release/$service.tar"
  loaded_config=$(load_tested_image "$service" "$local_tag")
  match_digest "$service lifecycle configuration" "$tested_config" "$loaded_config"
  publish_image "$service" "$loaded_config" "$repo" "$local_tag" > "$service.json"
  publish_image "$service" "$loaded_config" "$repo" "$local_tag" > repeated.json
  cmp "$service.json" repeated.json
  reject "$service registry configuration mismatch" publish_image "$service" "sha256:$(printf '%064d' 0)" "$repo" "$local_tag"
  match_digest "$service tag stayed immutable" "$(jq -r '.reference | split("@")[1]' "$service.json")" "$(tag_digest "$repo:$GITHUB_SHA")"
  docker image rm "$repo:$GITHUB_SHA" "$local_tag" >/dev/null
done

jq -s '{api:.[0], web:.[1]}' api.json web.json > original.json
for service in api web; do
  repo="$port/$name-$service"
  local_tag="$name-$service:verified"
  refs+=("$local_tag" "$(jq -r --arg service "$service" '.[$service].reference' original.json)"
    "$repo@$(jq -r --arg service "$service" '.[$service].linuxAmd64ManifestDigest' original.json)")
  for field in reference linuxAmd64ManifestDigest imageConfigDigest; do
    jq --arg service "$service" --arg field "$field" --arg bad "sha256:$(printf '%064d' 0)" '
      .[$service][$field] |= if $field == "reference" then (split("@")[0] + "@" + $bad) else $bad end
    ' original.json > release/manifest.json
    case "$field" in
      reference) check='registry index' ;;
      linuxAmd64ManifestDigest) check='linux/amd64 manifest' ;;
      imageConfigDigest) check='registry configuration' ;;
    esac
    reject "$service $check mismatch" verify_published_image "$service" "$repo" "$local_tag"
  done
  cp original.json release/manifest.json
  verify_published_image "$service" "$repo" "$local_tag"
  printf '%s published digest and pulled scan archive verified\n' "$service"
done
