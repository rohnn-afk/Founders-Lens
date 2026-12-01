#!/usr/bin/env bash
set -euo pipefail
[[ "$GITHUB_ACTIONS" == true && "$GITHUB_REF" == refs/heads/staging ]]
[[ "$GITHUB_EVENT_NAME" == push || "$GITHUB_EVENT_NAME" == workflow_dispatch ]]
[[ "$GITHUB_REPOSITORY" == rohnn-afk/Founders-Lens && "$GITHUB_SHA" =~ ^[0-9a-f]{40}$ ]]
export DOCKER_CONFIG
DOCKER_CONFIG=$(mktemp -d)
trap 'rm -rf -- "$DOCKER_CONFIG"' EXIT
printf '%s' "$GH_TOKEN" | docker login ghcr.io -u "$GITHUB_ACTOR" --password-stdin
docker load --input release/api.tar
[[ "$(docker image inspect --format '{{.Id}}' founders-lens-api:ci)" == "$(cat release/index-digest)" ]]
bash scripts/testing/smoke-api-image.sh founders-lens-api:ci "$GITHUB_SHA"
bash scripts/security/scan-api-image.sh
config_file=$(tar -xOf release/api.tar manifest.json | jq -er '.[0].Config')
config_digest="sha256:$(tar -xOf release/api.tar "$config_file" | sha256sum | cut -d ' ' -f 1)"

publish_image() {
local image="$1" local_tag="$2" config_digest="$3" tag digest ref platform
tag="$image:$GITHUB_SHA"
# A rerun can verify a previously published commit, but never replaces its tag.
if ! docker buildx imagetools inspect --raw "$tag" > "$DOCKER_CONFIG/remote-index.json" 2> "$DOCKER_CONFIG/registry-error.log"; then
  grep -Eqi 'not found|manifest unknown' "$DOCKER_CONFIG/registry-error.log"
  docker tag "$local_tag" "$tag"
  docker push "$tag" >&2
  docker buildx imagetools inspect --raw "$tag" > "$DOCKER_CONFIG/remote-index.json"
fi
digest=$(docker buildx imagetools inspect "$tag" --format '{{.Manifest.Digest}}')
[[ "$digest" =~ ^sha256:[0-9a-f]{64}$ ]]
ref="$image@$digest"
docker buildx imagetools inspect --raw "$ref" > "$DOCKER_CONFIG/remote-index.json"
platform="$digest"
if jq -e 'has("manifests")' "$DOCKER_CONFIG/remote-index.json" >/dev/null; then
  platform=$(jq -er '[.manifests[] | select(.platform.os == "linux" and .platform.architecture == "amd64")] | if length == 1 then .[0].digest else error("Unexpected registry platform") end' "$DOCKER_CONFIG/remote-index.json")
fi
[[ "$platform" =~ ^sha256:[0-9a-f]{64}$ ]]
[[ "$(docker buildx imagetools inspect --raw "$image@$platform" | jq -er .config.digest)" == "$config_digest" ]]
jq -n --arg source "$GITHUB_SHA" --arg tag "$tag" --arg ref "$ref" --arg platform "$platform" \
  '{sourceRevision:$source, tag:$tag, reference:$ref, linuxAmd64ManifestDigest:$platform}'
}
docker load --input release/web.tar
[[ "$(docker image inspect --format '{{.Id}}' founders-lens-web:ci)" == "$(cat release/web-index-digest)" ]]
bash scripts/security/scan-staging-web.sh >&2
web_config=$(tar -xOf release/web.tar manifest.json | jq -er 'if length == 1 then .[0].Config else error("Expected one archived image") end')
web_digest="sha256:$(tar -xOf release/web.tar "$web_config" | sha256sum | cut -d ' ' -f 1)"
publish_image ghcr.io/rohnn-afk/founders-lens-api founders-lens-api:ci "$config_digest" > release/api.json
publish_image ghcr.io/rohnn-afk/founders-lens-web founders-lens-web:ci "$web_digest" > release/web.json
jq -s '{sourceRevision:.[0].sourceRevision, contract:"workspace-read-v1", api:.[0], web:.[1]}' release/api.json release/web.json > release/manifest.json
