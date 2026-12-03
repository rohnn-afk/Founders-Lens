#!/usr/bin/env bash
set -euo pipefail

fail() { printf 'Staging image release: %s\n' "$*" >&2; exit 1; }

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
  local archive="$1" config hash
  config=$(tar -xOf "$archive" manifest.json |
    jq -er 'if length == 1 then .[0].Config else error("Expected one archived image") end') ||
    fail "$archive configuration entry could not be read"
  hash=$(tar -xOf "$archive" "$config" | sha256sum | cut -d ' ' -f 1) ||
    fail "$archive configuration bytes could not be read"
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
  local service="$1" config="$2" image="$3" local_tag="$4"
  local tag="$image:$GITHUB_SHA" index ref platform
  require_digest "$service tested configuration" "$config"
  # Only a missing tag permits a push. Every existing tag must match the tested archive.
  if ! docker buildx imagetools inspect --raw "$tag" >/dev/null 2>"$release_scratch/registry-error.log"; then
    grep -Fxq "ERROR: $tag: not found" "$release_scratch/registry-error.log" ||
      fail "$service registry tag lookup failed for $GITHUB_SHA; tag absence was not confirmed"
    docker tag "$local_tag" "$tag"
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
  local service="$1" image="$2" local_tag="$3"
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
  docker tag "$pinned" "$local_tag"
  docker save --output "release/$service.tar" "$local_tag"
  match_digest "$service scan archive configuration" "$config" "$(archive_config "release/$service.tar")"
}

load_tested_image() {
  local service="$1" local_tag="$2" archive="release/$1.tar"
  local config recorded observed
  read -r recorded < "$archive.sha256" || fail "$service tested archive checksum is unavailable"
  observed=$(sha256sum "$archive" | cut -d ' ' -f 1) || fail "$service tested archive could not be hashed"
  match_digest "$service tested archive" "sha256:$recorded" "sha256:$observed"
  config=$(archive_config "$archive") || return 1
  docker load --input "$archive" >&2 || fail "$service tested archive could not be loaded"
  # The local engine ID may represent a manifest or index. Compare config bytes instead.
  docker save --platform linux/amd64 --output "$release_scratch/loaded.tar" "$local_tag" ||
    fail "$service loaded linux/amd64 image could not be exported"
  match_digest "$service loaded image configuration" "$config" "$(archive_config "$release_scratch/loaded.tar")"
  rm -f -- "$release_scratch/loaded.tar"
  printf '%s\n' "$config"
}

if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then
  mode=${1:-publish}
  case "$mode" in publish|verify-published) ;; *) fail 'Expected publish or verify-published';; esac
  node scripts/deployment/verify-staging-publication.mjs check-tip
  export DOCKER_CONFIG
  DOCKER_CONFIG=$(mktemp -d)
  release_scratch=$DOCKER_CONFIG
  trap 'rm -rf -- "$DOCKER_CONFIG"' EXIT
  printf '%s' "$GH_TOKEN" | docker login ghcr.io -u "$GITHUB_ACTOR" --password-stdin
  api=ghcr.io/rohnn-afk/founders-lens-api
  web=ghcr.io/rohnn-afk/founders-lens-web
  if [[ "$mode" == verify-published ]]; then
    # Only the provenance verifier writes this manifest. Scan the exact pulled configurations before deploying.
    verify_published_image api "$api" founders-lens-api:ci
    verify_published_image web "$web" founders-lens-web:ci
    bash scripts/security/scan-api-image.sh
    bash scripts/security/scan-staging-web.sh
  else
    api_config=$(load_tested_image api founders-lens-api:ci)
    bash scripts/testing/smoke-api-image.sh founders-lens-api:ci "$GITHUB_SHA"
    bash scripts/security/scan-api-image.sh
    web_config=$(load_tested_image web founders-lens-web:ci)
    bash scripts/security/scan-staging-web.sh
    node scripts/deployment/verify-staging-publication.mjs check-tip
    publish_image api "$api_config" "$api" founders-lens-api:ci > release/api.json
    node scripts/deployment/verify-staging-publication.mjs check-tip
    publish_image web "$web_config" "$web" founders-lens-web:ci > release/web.json
    jq -s '{sourceRevision:.[0].sourceRevision, contract:"workspace-read-v1", api:.[0], web:.[1]}' \
      release/api.json release/web.json > release/manifest.json
  fi
fi
