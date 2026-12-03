#!/usr/bin/env bash
set -euo pipefail

fail() { printf 'Staging image release: %s\n' "$*" >&2; exit 1; }
mode=${1:-publish}
case "$mode" in publish|verify-published) ;; *) fail 'Expected publish or verify-published';; esac
node scripts/deployment/verify-staging-publication.mjs check-tip
export DOCKER_CONFIG
DOCKER_CONFIG=$(mktemp -d)
trap 'rm -rf -- "$DOCKER_CONFIG"' EXIT
printf '%s' "$GH_TOKEN" | docker login ghcr.io -u "$GITHUB_ACTOR" --password-stdin

require_digest() {
  [[ "$2" =~ ^sha256:[0-9a-f]{64}$ ]] || fail "$1 did not return a SHA-256 digest"
}

match_digest() {
  local check="$1" expected="$2" observed="$3"
  require_digest "$check expected" "$expected"
  require_digest "$check observed" "$observed"
  [[ "$observed" == "$expected" ]] ||
    fail "$check mismatch for $GITHUB_SHA (expected $expected, observed $observed)"
}

archive_config() {
  local service="$1" config hash
  config=$(tar -xOf "release/$service.tar" manifest.json |
    jq -er 'if length == 1 then .[0].Config else error("Expected one archived image") end') ||
    fail "$service archive configuration entry could not be read"
  hash=$(tar -xOf "release/$service.tar" "$config" | sha256sum | cut -d ' ' -f 1) ||
    fail "$service archive configuration bytes could not be read"
  printf 'sha256:%s\n' "$hash"
}

registry_raw() {
  docker buildx imagetools inspect --raw "$1" 2>/dev/null ||
    fail "Could not read registry manifest $1"
}

tag_digest() {
  docker buildx imagetools inspect "$1" --format '{{.Manifest.Digest}}' 2>/dev/null ||
    fail "Could not resolve registry tag $1"
}

platform_digest() {
  local ref="$1" index="$2" raw
  raw=$(registry_raw "$ref") || return 1
  jq -er --arg index "$index" '
    if has("manifests") then
      [.manifests[] | select(.platform.os == "linux" and .platform.architecture == "amd64")]
      | if length == 1 then .[0].digest else error("Unexpected registry platform") end
    else $index end' <<< "$raw" 2>/dev/null || fail "Could not resolve one linux/amd64 manifest for $ref"
}

registry_config() {
  local raw
  raw=$(registry_raw "$1") || return 1
  jq -er '.config.digest' <<< "$raw" 2>/dev/null || fail "Could not read registry image configuration for $1"
}

publish_image() {
  local service="$1" config="$2" image="ghcr.io/rohnn-afk/founders-lens-$1"
  local tag="$image:$GITHUB_SHA" index ref platform
  require_digest "$service tested configuration" "$config"
  # Only a missing tag permits a push. Every existing tag must match the tested archive.
  if ! docker buildx imagetools inspect --raw "$tag" >/dev/null 2>"$DOCKER_CONFIG/registry-error.log"; then
    grep -Fxq "ERROR: $tag: not found" "$DOCKER_CONFIG/registry-error.log" ||
      fail "$service registry tag lookup failed for $GITHUB_SHA; tag absence was not confirmed"
    node scripts/deployment/verify-staging-publication.mjs check-tip
    docker tag "founders-lens-$service:ci" "$tag"
    docker push "$tag" >&2
  fi
  index=$(tag_digest "$tag")
  require_digest "$service registry index" "$index"
  ref="$image@$index"
  platform=$(platform_digest "$ref" "$index")
  require_digest "$service linux/amd64 manifest" "$platform"
  match_digest "$service registry configuration" "$config" "$(registry_config "$image@$platform")"
  jq -n --arg source "$GITHUB_SHA" --arg tag "$tag" --arg ref "$ref" --arg platform "$platform" --arg config "$config" \
    '{sourceRevision:$source, tag:$tag, reference:$ref, linuxAmd64ManifestDigest:$platform, imageConfigDigest:$config}'
}

verify_published_image() {
  local service="$1" image="ghcr.io/rohnn-afk/founders-lens-$1" local_tag="founders-lens-$1:ci"
  local tag ref index platform config pinned
  tag=$(jq -er --arg service "$service" '.[$service].tag' release/manifest.json)
  ref=$(jq -er --arg service "$service" '.[$service].reference' release/manifest.json)
  index=${ref##*@}
  platform=$(jq -er --arg service "$service" '.[$service].linuxAmd64ManifestDigest' release/manifest.json)
  config=$(jq -er --arg service "$service" '.[$service].imageConfigDigest' release/manifest.json)
  pinned="$image@$platform"
  match_digest "$service registry index" "$index" "$(tag_digest "$tag")"
  match_digest "$service linux/amd64 manifest" "$platform" "$(platform_digest "$ref" "$index")"
  match_digest "$service registry configuration" "$config" "$(registry_config "$pinned")"
  docker pull --platform linux/amd64 "$pinned"
  [[ "$(docker image inspect --format '{{.Os}}/{{.Architecture}}' "$pinned")" == linux/amd64 ]] ||
    fail "$service pulled image platform is not linux/amd64"
  match_digest "$service pulled configuration" "$config" "$(docker image inspect --format '{{.Id}}' "$pinned")"
  docker tag "$pinned" "$local_tag"
  docker save --output "release/$service.tar" "$local_tag"
  match_digest "$service scan archive configuration" "$config" "$(archive_config "$service")"
}

load_tested_image() {
  local service="$1" digest_file="$2"
  docker load --input "release/$service.tar"
  match_digest "$service loaded configuration" "$(cat "$digest_file")" \
    "$(docker image inspect --format '{{.Id}}' "founders-lens-$service:ci")"
  match_digest "$service tested archive configuration" "$(cat "$digest_file")" "$(archive_config "$service")"
}

if [[ "$mode" == verify-published ]]; then
  # Only the provenance verifier writes this manifest. Scan the exact pulled configurations before deploying.
  verify_published_image api
  verify_published_image web
  bash scripts/security/scan-api-image.sh
  bash scripts/security/scan-staging-web.sh
else
  load_tested_image api release/index-digest
  bash scripts/testing/smoke-api-image.sh founders-lens-api:ci "$GITHUB_SHA"
  bash scripts/security/scan-api-image.sh
  load_tested_image web release/web-index-digest
  bash scripts/security/scan-staging-web.sh
  publish_image api "$(cat release/index-digest)" > release/api.json
  publish_image web "$(cat release/web-index-digest)" > release/web.json
  jq -s '{sourceRevision:.[0].sourceRevision, contract:"workspace-read-v1", api:.[0], web:.[1]}' \
    release/api.json release/web.json > release/manifest.json
fi
