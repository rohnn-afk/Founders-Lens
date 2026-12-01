#!/usr/bin/env bash
set -euo pipefail
image=${1:-founders-lens-web:ci}
scan_config=$(mktemp -d)
trap 'rm -rf -- "$scan_config"; rm -f -- release/web-scan.json' EXIT
node scripts/security/prepare-web-secret-scan.mjs "$image" "$scan_config/web-secret-config.yaml"
docker run --rm -v "$PWD/release:/release" -v "$scan_config:/scan-config:ro" \
  aquasec/trivy:0.70.0@sha256:be1190afcb28352bfddc4ddeb71470835d16462af68d310f9f4bca710961a41e \
  image --input /release/web.tar --scanners vuln,secret --image-config-scanners secret \
  --secret-config /scan-config/web-secret-config.yaml \
  --list-all-pkgs --format json --output /release/web-scan.json
config=$(tar -xOf release/web.tar manifest.json | jq -er 'if length == 1 then .[0].Config else error("Expected one archived image") end')
config_digest="sha256:$(tar -xOf release/web.tar "$config" | sha256sum | cut -d ' ' -f 1)"
node scripts/security/check-image-scan.mjs release/web-scan.json release/web-summary.json "$image" "$config_digest" web
